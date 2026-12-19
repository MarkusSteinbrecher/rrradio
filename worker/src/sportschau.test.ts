import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import {
  SPORTSCHAU_LIVE_PAGE,
  channelOf,
  decodeEntities,
  mergeEvents,
  parseLiveResults,
  parsePlayerEvents,
  splitTitle,
} from './sportschau';
import type { Env } from './env';

const ENV = { GOATCOUNTER_SITE: 'x.goatcounter.com', ALLOWED_ORIGIN: 'https://rrradio.org' } as unknown as Env;

/** One ARD player config as the overview pages embed it (trimmed from a
 *  live capture of the DFB-Pokal audio overview, 2026-12-01). */
function player(channel: string, title: string, start: string): string {
  const config = {
    pc: { web: { baseUrl: '/resources/assets/js/vendor/ardplayer/' } },
    mc: {
      streams: [
        {
          media: [
            { url: `https://sportschau-radio.ard-mcdn.de/sportschau/radio/${channel}/hls/master.m3u8` },
            { url: `https://wdr-sportschau-${channel}.icecastssl.wdr.de/wdr/sportschau/${channel}/mp3/high?file=.mp3&aggregator=web` },
          ],
          kind: 'main',
          isAudioOnly: true,
        },
      ],
      isGeoBlocked: true,
      live: { dvrWindowSeconds: 7200, availFromDateTime: start },
      meta: { title, seriesTitle: 'Sportschau DFB-Pokal Live', broadcastedOnDateTime: start.replace('Z', '+0000') },
    },
  };
  const escaped = JSON.stringify(config).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<div class="v-instance" data-v="${escaped}"></div>`;
}

const OVERVIEW =
  '<html><body>' +
  '<div class="v-instance" data-v="{&quot;pc&quot;:{},&quot;mc&quot;:{&quot;meta&quot;:{&quot;title&quot;:&quot;A video&quot;}}}"></div>' +
  player('liga1spiel1', 'Live hören: VfB Stuttgart gegen Dynamo Dresden - DFB-Pokal', '2026-12-01T16:45:00Z') +
  player('liga1konferenz', 'Live hören: Die Konferenz - Achtelfinale | Fußball DFB-Pokal', '2026-12-01T16:45:00Z') +
  player('liga1spiel1', 'Live hören: Bayer Leverkusen gegen RB Leipzig - DFB-Pokal', '2026-12-02T16:45:00Z') +
  '<div data-v="{not json /wdr/sportschau/liga1spiel2/"></div>' +
  '</body></html>';

/** Trimmed from a live capture of sportschau.de/live-und-ergebnisse. */
const LIVE =
  '<ul>' +
  '<li class="hs-head hs-head--activity activity-head" data-sport_id="1" data-competition_id="33" data-activity_id="4358" data-audiolivestream="https://wdr-sportschau-liga1konferenz.icecastssl.wdr.de/wdr/sportschau/liga1konferenz/mp3/high?file=.mp3" data-audiolivestream_end="2026-12-01T20:10:00Z" data-audiolivestream_hls="https://sportschau-radio.ard-mcdn.de/sportschau/radio/liga1konferenz/hls/master.m3u8" data-audiolivestream_start="2026-12-01T16:45:00Z" data-audiolivestream_title="DFB-Pokal, Achtelfinale: Konferenz" data-audiolivestream_tracking="x"></li>' +
  '<li data-match_id="12102621" data-datetime="2026-12-01T17:00:00Z" data-audiolivestream="https://wdr-sportschau-liga1spiel1.icecastssl.wdr.de/wdr/sportschau/liga1spiel1/mp3/high?file=.mp3&amp;aggregator=web" data-audiolivestream_end="2026-12-01T20:10:00Z" data-audiolivestream_start="2026-12-01T16:45:00Z" class="first odd live match match-1"><div class="team-name team-name-home">VfB Stuttgart</div><div class="team-shortname team-shortname-home">Stuttgart</div><div class="team-name team-name-away">Dynamo Dresden</div></li>' +
  '<li data-match_id="12102636" data-audiolivestream="https://wdr-sportschau-liga1spiel2.icecastssl.wdr.de/wdr/sportschau/liga1spiel2/mp3/high?file=.mp3" data-audiolivestream_end="2026-12-01T20:10:00Z" data-audiolivestream_start="2026-12-01T16:45:00Z" class="even"><div class="team-name team-name-home">Holstein Kiel</div><div class="team-name team-name-away">1. FC K&ouml;ln &amp; Co</div></li>' +
  '<li data-match_id="1" data-audiolivestream="https://example.org/other.mp3" data-audiolivestream_end="2026-12-01T20:10:00Z" data-audiolivestream_start="2026-12-01T16:45:00Z"></li>' +
  '<li data-match_id="2" data-datetime="2026-12-01T19:45:00Z"><div class="team-name team-name-home">No</div><div class="team-name team-name-away">Stream</div></li>' +
  '</ul>';

const NOW = Date.parse('2026-12-01T17:30:00Z');

describe('sportschau helpers', () => {
  it('reads the channel off either stream address', () => {
    expect(channelOf('https://wdr-sportschau-liga2spiel9.icecastssl.wdr.de/wdr/sportschau/liga2spiel9/mp3/high')).toBe('liga2spiel9');
    expect(channelOf('https://x/wdr/sportschau/LIGA1KONFERENZ/mp3/high')).toBe('liga1konferenz');
    expect(channelOf('https://wdr-1live-live.icecastssl.wdr.de/wdr/1live/live/mp3/128/stream.mp3')).toBeNull();
  });

  it('decodes named and numeric entities and leaves unknown ones', () => {
    expect(decodeEntities('&quot;a&quot; &amp; &#228;&#xF6; &bogus;')).toBe('"a" & äö &bogus;');
  });

  it('splits a player title into game and competition', () => {
    expect(splitTitle('Live hören: VfB Stuttgart gegen Dynamo Dresden - DFB-Pokal')).toEqual({
      title: 'VfB Stuttgart gegen Dynamo Dresden',
      subtitle: 'DFB-Pokal',
    });
    expect(splitTitle('Live hören: Die Konferenz - Achtelfinale | Fußball DFB-Pokal')).toEqual({
      title: 'Die Konferenz',
      subtitle: 'Achtelfinale · DFB-Pokal',
    });
    expect(splitTitle('Audiostream Netcast')).toEqual({ title: 'Audiostream Netcast' });
  });
});

describe('parsePlayerEvents', () => {
  it('keeps the audio channels and skips other players and broken configs', () => {
    const events = parsePlayerEvents(OVERVIEW);
    expect(events.map((e) => [e.channel, e.title, e.start])).toEqual([
      ['liga1spiel1', 'VfB Stuttgart gegen Dynamo Dresden', '2026-12-01T16:45:00.000Z'],
      ['liga1konferenz', 'Die Konferenz', '2026-12-01T16:45:00.000Z'],
      ['liga1spiel1', 'Bayer Leverkusen gegen RB Leipzig', '2026-12-02T16:45:00.000Z'],
    ]);
    expect(events[0].end).toBe('2026-12-01T20:10:00.000Z');
    expect(events[0].subtitle).toBe('DFB-Pokal');
  });

  it('answers with nothing for a page of another shape', () => {
    expect(parsePlayerEvents('<html><body>Wartungsarbeiten</body></html>')).toEqual([]);
  });
});

describe('parseLiveResults', () => {
  it('takes a row title, or builds one from the two team names', () => {
    expect(parseLiveResults(LIVE)).toEqual([
      { channel: 'liga1konferenz', title: 'DFB-Pokal, Achtelfinale: Konferenz', start: '2026-12-01T16:45:00.000Z', end: '2026-12-01T20:10:00.000Z' },
      { channel: 'liga1spiel1', title: 'VfB Stuttgart gegen Dynamo Dresden', start: '2026-12-01T16:45:00.000Z', end: '2026-12-01T20:10:00.000Z' },
      { channel: 'liga1spiel2', title: 'Holstein Kiel gegen 1. FC K&ouml;ln & Co', start: '2026-12-01T16:45:00.000Z', end: '2026-12-01T20:10:00.000Z' },
    ]);
  });
});

describe('mergeEvents', () => {
  it('joins both sources, keeps the overview title and the live end time', () => {
    const overview = parsePlayerEvents(OVERVIEW);
    overview[0].end = '2026-12-01T23:00:00.000Z';
    const merged = mergeEvents(overview, parseLiveResults(LIVE), NOW);
    expect(merged.map((e) => `${e.channel} ${e.title} ${e.end}`)).toEqual([
      'liga1konferenz Die Konferenz 2026-12-01T20:10:00.000Z',
      'liga1spiel1 VfB Stuttgart gegen Dynamo Dresden 2026-12-01T20:10:00.000Z',
      'liga1spiel2 Holstein Kiel gegen 1. FC K&ouml;ln & Co 2026-12-01T20:10:00.000Z',
      'liga1spiel1 Bayer Leverkusen gegen RB Leipzig 2026-12-02T20:10:00.000Z',
    ]);
  });

  it('drops finished and far-off events and never overlaps a channel', () => {
    const e = (start: string, end: string, title: string) => ({ channel: 'liga1spiel1', title, start, end });
    const merged = mergeEvents(
      [
        e('2026-12-01T10:00:00.000Z', '2026-12-01T13:25:00.000Z', 'over'),
        e('2026-12-01T16:45:00.000Z', '2026-12-01T20:10:00.000Z', 'early'),
        e('2026-12-01T19:30:00.000Z', '2026-12-01T22:55:00.000Z', 'late'),
        e('2027-06-01T10:00:00.000Z', '2027-06-01T13:25:00.000Z', 'next season'),
      ],
      [],
      NOW,
    );
    expect(merged.map((x) => [x.title, x.end])).toEqual([
      ['early', '2026-12-01T19:30:00.000Z'],
      ['late', '2026-12-01T22:55:00.000Z'],
    ]);
  });
});

describe('GET /api/public/sportschau', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function call(): Promise<Response> {
    return worker.fetch(new Request('https://worker.test/api/public/sportschau'), ENV);
  }

  it('reads the four pages and answers with the merged events', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      if (url === SPORTSCHAU_LIVE_PAGE) return new Response(LIVE);
      if (url.includes('/dfbpokal/')) return new Response(OVERVIEW);
      if (url.includes('/bundesliga2/')) return new Response('gone', { status: 404 });
      throw new Error('network down');
    }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const body = (await res.json()) as { events: Array<{ channel: string; title: string }> };
    expect(seen).toHaveLength(4);
    expect(seen.every((u) => u.startsWith('https://www.sportschau.de/'))).toBe(true);
    expect(body.events).toHaveLength(4);
    expect(body.events[0]).toEqual({
      channel: 'liga1konferenz',
      title: 'Die Konferenz',
      subtitle: 'Achtelfinale · DFB-Pokal',
      start: '2026-12-01T16:45:00.000Z',
      end: '2026-12-01T20:10:00.000Z',
    });
  });

  it('sends a cached answer under its own five-minute lifetime', async () => {
    const stored = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: async (k: Request) => {
          const r = stored.get(k.url);
          // The edge hands cached responses back with the zone's lifetime.
          return r ? new Response(await r.clone().text(), { headers: { 'Cache-Control': 'public, max-age=14400' } }) : undefined;
        },
        put: async (k: Request, r: Response) => void stored.set(k.url, r),
      },
    });
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const upstream = vi.fn(async (input: RequestInfo | URL) => new Response(String(input) === SPORTSCHAU_LIVE_PAGE ? LIVE : OVERVIEW));
    vi.stubGlobal('fetch', upstream);
    const first = await call();
    const second = await call();
    expect(upstream).toHaveBeenCalledTimes(4);
    expect(second.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(second.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await second.json()).toEqual(await first.json());
  });

  it('answers with an empty, uncached list when every page fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ events: [] });
  });
});
