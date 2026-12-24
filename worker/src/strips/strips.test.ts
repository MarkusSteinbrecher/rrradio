import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';
import type { Env } from '../env';
import { channelGames, liveSportStrip } from './liveSport';
import { SPORTS, sportKeywords, type SportGame } from './sports';
import type { StripsResponse } from './types';

const ENV = { GOATCOUNTER_SITE: 'x.goatcounter.com', ALLOWED_ORIGIN: 'https://rrradio.org' } as unknown as Env;
const NOW = Date.parse('2026-12-01T17:00:00Z');
const game = (title: string, from: string, to: string, extra: Partial<SportGame> = {}): SportGame => ({
  title, sport: 'football', stationId: 'a', from: Date.parse(from), to: Date.parse(to), ...extra,
});
const EARLY = game('A – B', '2026-12-01T16:00:00Z', '2026-12-01T18:00:00Z', { subtitle: 'Serie A' });
const LATE = game('C – D', '2026-12-02T16:00:00Z', '2026-12-02T18:00:00Z');
const OVER = game('E – F', '2026-12-01T10:00:00Z', '2026-12-01T12:00:00Z');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('channelGames', () => {
  it('keeps events with a known station and sound times', () => {
    const at = { start: '2026-12-01T16:00:00Z', end: '2026-12-01T18:00:00Z' };
    expect(
      channelGames(
        [
          { key: 'one', title: ' A gegen B ', subtitle: 'DFB-Pokal', ...at },
          { key: 'unknown', title: 'C gegen D', ...at },
          { key: 'one', title: ' ', ...at },
          { key: 'one', title: 'E', start: 'soon', end: 'later' },
          { key: 'one', title: 'F', start: at.end, end: at.start },
        ],
        { one: 'station-1' },
      ).map((g) => [g.stationId, g.title, g.subtitle]),
    ).toEqual([['station-1', 'A gegen B', 'DFB-Pokal']]);
  });
});

describe('liveSportStrip', () => {
  it('merges the sources in time order without finished games', async () => {
    const strip = await liveSportStrip(undefined, NOW, { x: async () => [LATE, OVER], y: async () => [EARLY] });
    expect(strip.cards.map((c) => c.id)).toEqual(['y:a:2026-12-01T16:00:00.000Z', 'x:a:2026-12-02T16:00:00.000Z']);
    expect(strip.cards[0]).toMatchObject({ type: 'event', stationId: 'a', title: 'A – B', detail: 'Serie A', icon: 'football', symbol: 'soccerball' });
    expect(strip.title.de).toBe('Live-Sport');
  });

  it('keeps the earlier games of a source that fails or answers with nothing', async () => {
    const before = await liveSportStrip(undefined, NOW, { x: async () => [LATE], y: async () => [EARLY] });
    const after = await liveSportStrip(before, Date.parse('2026-12-01T19:00:00Z'), {
      x: async () => { throw new Error('down'); },
      y: async () => [],
    });
    // EARLY is over by then.
    expect(after.cards.map((c) => c.id)).toEqual(['x:a:2026-12-02T16:00:00.000Z']);
  });

  it('gives up on a source that hangs', async () => {
    vi.useFakeTimers();
    const pending = liveSportStrip(undefined, NOW, { x: () => new Promise(() => undefined), y: async () => [LATE] });
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await pending).cards).toHaveLength(1);
  });
});

describe('sport names', () => {
  it('finds a sport under every language and its extra words', () => {
    expect(sportKeywords('football')).toMatch(/Fußball.*Calcio.*soccer/);
    for (const { label, symbol } of Object.values(SPORTS)) expect(label.en && symbol).toBeTruthy();
  });
});

describe('GET /api/public/strips', () => {
  const raiDay = (hour: string) => ({ events: [{ name: 'SERIE A - ANTICIPO (FROSINONE - INTER)', date: '01/12/2026', hour, duration: '01:52:00' }] });
  const stubSchedules = (state: { hour: string; calls: number }) =>
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      state.calls += 1;
      return String(input).includes('raiplaysound') ? Response.json(raiDay(state.hour)) : new Response('', { status: 503 });
    });
  const stubCache = () => {
    const kept = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: async (r: Request) => kept.get(r.url)?.clone(),
        put: async (r: Request, res: Response) => void kept.set(r.url, res),
      },
    });
  };
  const get = async (ctx?: ExecutionContext) => {
    const res = await worker.fetch(new Request('https://stats.rrradio.org/api/public/strips'), ENV, ctx);
    return { res, data: (await res.json()) as StripsResponse };
  };

  it('answers with the strips although most schedules are down', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    stubSchedules({ hour: '20:00', calls: 0 });
    const { res, data } = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy();
    expect(data.version).toBe(1);
    expect(data.strips[0].cards[0]).toMatchObject({ stationId: 'builtin-rai-radio-1', title: 'Frosinone – Inter', start: '2026-12-01T19:00:00.000Z' });
  });

  it('sends the kept answer at once and reads a new one behind it after five minutes', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    stubCache();
    const state = { hour: '20:00', calls: 0 };
    stubSchedules(state);
    await get();
    const calls = state.calls;
    state.hour = '21:00';
    await get();
    expect(state.calls).toBe(calls);

    vi.setSystemTime(NOW + 301_000);
    const behind: Array<Promise<unknown>> = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void behind.push(p) } as unknown as ExecutionContext;
    const old = await get(ctx);
    expect(old.res.headers.get('X-Built-At')).toBeNull();
    expect(old.data.strips[0].cards[0]).toMatchObject({ start: '2026-12-01T19:00:00.000Z' });
    await Promise.all(behind);
    expect((await get()).data.strips[0].cards[0]).toMatchObject({ start: '2026-12-01T20:00:00.000Z' });
  });

  it('answers empty, and does not keep it, when nothing is on', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
    const { res, data } = await get();
    expect(data).toEqual({ version: 1, strips: [] });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
