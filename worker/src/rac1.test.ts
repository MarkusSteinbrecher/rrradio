import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import { RAC1_SCHEDULE_PAGE, parseHours, parseRac1, zonedMs } from './rac1';
import type { Env } from './env';

const ENV = { GOATCOUNTER_SITE: 'x.goatcounter.com', ALLOWED_ORIGIN: 'https://rrradio.org' } as unknown as Env;

/** One programme as the schedule page marks it up (trimmed from a live
 *  capture of rac1.cat/graella, 2026-12-01). */
function article(hours: string, title: string, signature?: string): string {
  return `<li class="o-list__item o-list__item--parrilla">
    <article class="c-article c-article--parrilla ">
      <div class="c-article__hour">${hours} </div>
      <div class="c-article__txt">
        <h3 class="c-article__title"><a href="https://www.rac1.cat/x" data-ajax-href="https://api.audioteca.rac1.cat/v2/x">${title}</a></h3>
        ${signature ? `<div class="c-article__info"><div class="c-article__signature">${signature}</div></div>` : ''}
      </div>
    </article></li>`;
}
const panel = (day: string, ...articles: string[]) => `<div class="o-tabs__panel " role="tab-panel" id="${day}" >${articles.join('')}</div>`;

// Tuesday 1 December 2026, 22:00 in Madrid.
const NOW = Date.parse('2026-12-01T21:00:00Z');
const PAGE = [
  panel(
    'TUESDAY',
    article('15 - 20', 'Versió RAC1', 'amb Toni Clapés'),
    article('18.45 - 21.00', 'La Lliga es juga a RAC1'),
    article('20:30 - 0:30', 'El Barça juga a RAC1', 'Barça-At. Madrid'),
  ),
  panel('FRIDAY', article('20:30 - 23', 'L&rsquo;Espanyol juga a RAC1', 'Alabès - Espanyol')),
  panel('MONDAY', article('20.30 - 22.00', 'L’Espanyol juga a RAC+1'), article('22 - 23', 'L’Espanyol juga a RAC1', 'Espanyol-Getafe')),
].join('');

afterEach(() => vi.unstubAllGlobals());

describe('helpers', () => {
  it('reads the page\'s hour formats', () => {
    expect(parseHours('18.45 - 21.00')).toEqual({ from: 18 * 60 + 45, to: 21 * 60 });
    expect(parseHours('20:30 - 0:30')).toEqual({ from: 20 * 60 + 30, to: 30 });
    expect(parseHours('22 - 23 ')).toEqual({ from: 22 * 60, to: 23 * 60 });
    expect(parseHours('tot el dia')).toBeNull();
  });

  it('reads Madrid wall-clock time', () => {
    expect(zonedMs(2026, 12, 1, 20, 30, 'Europe/Madrid')).toBe(Date.parse('2026-12-01T19:30:00Z'));
    expect(zonedMs(2026, 7, 1, 20, 30, 'Europe/Madrid')).toBe(Date.parse('2026-07-01T18:30:00Z'));
  });
});

describe('parseRac1', () => {
  it('keeps the games, with fixture, station and the date of their panel', () => {
    expect(parseRac1(PAGE, NOW)).toEqual([
      { station: 'rac1', title: 'Barça – At. Madrid', subtitle: 'El Barça juga a RAC1', start: '2026-12-01T19:30:00.000Z', end: '2026-12-01T23:30:00.000Z' },
      { station: 'rac1', title: 'Alabès – Espanyol', subtitle: 'L’Espanyol juga a RAC1', start: '2026-12-04T19:30:00.000Z', end: '2026-12-04T22:00:00.000Z' },
      { station: 'rac1plus', title: 'L’Espanyol juga a RAC+1', subtitle: undefined, start: '2026-12-07T19:30:00.000Z', end: '2026-12-07T21:00:00.000Z' },
      { station: 'rac1', title: 'Espanyol – Getafe', subtitle: 'L’Espanyol juga a RAC1', start: '2026-12-07T21:00:00.000Z', end: '2026-12-07T22:00:00.000Z' },
    ]);
  });

  it('gives nothing for a page of another shape', () => {
    expect(parseRac1('<html><body>Manteniment</body></html>', NOW)).toEqual([]);
  });
});

describe('GET /api/public/rac1', () => {
  const call = () => worker.fetch(new Request('https://stats.rrradio.org/api/public/rac1'), ENV);
  // The handler reads the clock: without a fixed one, a SUNDAY game is
  // already over on a Sunday evening and the answer is empty.
  beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('reads the schedule page and answers with the games', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response(panel('SUNDAY', article('16:15 - 18:30', 'El Barça juga a RAC1', 'Betis-Barça')), { status: 200 });
    }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(seen).toEqual([RAC1_SCHEDULE_PAGE]);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const body = (await res.json()) as { events: Array<{ title: string }> };
    expect(body.events.map((e) => e.title)).toEqual(['Betis – Barça']);
  });

  it('answers with an empty, uncached list when the page fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ events: [] });
  });
});
