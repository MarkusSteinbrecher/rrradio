import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import { isRepeat, parseAirtime, parseNts, parseRadiocult, parseRefuge, parseRinse, upcoming, type DjShow } from './djsets';
import type { Env } from './env';

const ENV = { GOATCOUNTER_SITE: 'x.goatcounter.com', ALLOWED_ORIGIN: 'https://rrradio.org' } as unknown as Env;

// Shapes trimmed from live captures of 2026-12-01.
const NTS = {
  results: [
    {
      channel_name: '1',
      now: {
        broadcast_title: 'Circuits w/ Olly Chubb &amp; Alex Clough',
        start_timestamp: '2026-12-01T22:00:00Z',
        end_timestamp: '2026-12-02T00:00:00Z',
        embeds: {
          details: {
            genres: [{ value: 'Detroit House' }, { value: 'Chicago House' }, { value: 'Detroit Techno' }, { value: 'Acid' }],
            media: { background_medium: 'https://media.ntslive.co.uk/resize/400x400/a.jpeg' },
          },
        },
      },
      next: { broadcast_title: 'MIDNITE MADNESS', start_timestamp: '2026-12-02T00:00:00Z', end_timestamp: '2026-12-02T01:00:00Z' },
      next2: { broadcast_title: 'Morning Glory (R)', start_timestamp: '2026-12-02T01:00:00Z', end_timestamp: '2026-12-02T02:00:00Z' },
    },
    { channel_name: '2', now: { broadcast_title: '', start_timestamp: '2026-12-01T23:00:00Z', end_timestamp: '2026-12-02T00:00:00Z' } },
  ],
  links: [],
};

const RINSE = {
  episodes: [
    {
      title: 'Loxy - 02/12/2026 - 19:00',
      episodeDate: '2026-12-02T00:00:00+00:00',
      episodeTime: '2026-12-01T19:00:00+00:00',
      episodeLength: 120,
      isRebroadcast: false,
      parentShow: [{ title: 'Loxy', genreTag: [{ title: 'Drum & Bass' }, { title: 'Jungle' }] }],
      channel: [{ slug: 'kool', defaultTimezoneOffset: 'Europe/London' }],
    },
    {
      title: 'Soirée - 02/12/2026 - 20:00',
      episodeDate: '2026-12-02T00:00:00+00:00',
      episodeTime: '2026-12-01T20:00:00+00:00',
      episodeLength: 60,
      isRebroadcast: false,
      parentShow: [],
      channel: [{ slug: 'france', defaultTimezoneOffset: 'Europe/Paris' }],
    },
    {
      title: 'Beavs - 02/12/2026 - 07:00',
      episodeDate: '2026-12-02T00:00:00+00:00',
      episodeTime: '2026-12-01T07:00:00+00:00',
      episodeLength: 120,
      isRebroadcast: true,
      parentShow: [{ title: 'Beavs' }],
      channel: [{ slug: 'swu' }],
    },
    {
      title: 'Nonstop - 02/12/2026 - 09:00',
      episodeDate: '2026-12-02T00:00:00+00:00',
      episodeTime: '2026-12-01T09:00:00+00:00',
      episodeLength: 120,
      isRebroadcast: false,
      parentShow: [{ title: 'Nonstop' }],
      channel: [{ slug: 'kool' }],
    },
  ],
};

const REFUGE = {
  liveNow: { title: 'Beijing and Beyond (r) - COSMOS' },
  schedule: [
    {
      title: 'The Breakfast Show — Stella Zekri',
      date: '2026-12-02T09:00:00.000Z',
      dateEnd: '2026-12-02T11:00:00.000Z',
      coverImage: { url: 'https://images.ctfassets.net/x/y/IMG.jpeg' },
    },
    { title: 'Beijing and Beyond (r) - COSMOS', date: '2026-12-02T07:00:00.000Z', dateEnd: '2026-12-02T09:00:00.000Z' },
  ],
  nextUp: [{ title: 'The Breakfast Show — Stella Zekri', date: '2026-12-02T09:00:00.000Z', dateEnd: '2026-12-02T11:00:00.000Z' }],
};

const AIRTIME = {
  station: { timezone: 'Europe/Brussels' },
  shows: {
    current: { name: 'Staff Picks (Restream)', starts: '2026-12-01 22:00:00', ends: '2026-12-02 06:00:00' },
    next: [
      { name: 'Outsiders', genre: '', image_path: '', starts: '2026-12-02 09:00:00', ends: '2026-12-02 11:00:00' },
      { name: 'Broken', starts: 'soon', ends: 'later' },
    ],
  },
};

const RADIOCULT = {
  schedules: [
    { title: 'Bodañ w/ sinny (R)', start: '2026-12-01T23:00:00.000Z', end: '2026-12-02T00:00:00.000Z' },
    { title: 'New Voices: Elinam.Yaa', start: '2026-12-01T22:00:00.000Z', end: '2026-12-02T00:00:00.000Z' },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('isRepeat', () => {
  it('spots repeats and filler, not ordinary titles', () => {
    for (const t of ['Staff Picks (Restream)', 'Bodañ w/ sinny (R)', 'ARCHIVE: Night Shift', 'Replay', 'Nonstop', 'Electronic Playlist', 'Repeats']) {
      expect(isRepeat(t), t).toBe(true);
    }
    for (const t of ['Circuits w/ Olly Chubb', 'Tendencies LIVE', 'The Breakfast Show — Stella Zekri', 'R&B Hour']) {
      expect(isRepeat(t), t).toBe(false);
    }
  });
});

describe('parsers', () => {
  it('reads NTS: every slot of every channel, genres capped, entities decoded', () => {
    expect(parseNts(NTS)).toEqual([
      {
        source: 'nts',
        channel: '1',
        title: 'Circuits w/ Olly Chubb & Alex Clough',
        genres: ['Detroit House', 'Chicago House', 'Detroit Techno'],
        image: 'https://media.ntslive.co.uk/resize/400x400/a.jpeg',
        start: '2026-12-01T22:00:00.000Z',
        end: '2026-12-02T00:00:00.000Z',
      },
      { source: 'nts', channel: '1', title: 'MIDNITE MADNESS', start: '2026-12-02T00:00:00.000Z', end: '2026-12-02T01:00:00.000Z' },
    ]);
  });

  it("reads Rinse: the day from one field, the clock from another, in the channel's zone", () => {
    expect(parseRinse(RINSE)).toEqual([
      {
        source: 'rinse',
        channel: 'kool',
        title: 'Loxy',
        genres: ['Drum & Bass', 'Jungle'],
        start: '2026-12-02T19:00:00.000Z',
        end: '2026-12-02T21:00:00.000Z',
      },
      { source: 'rinse', channel: 'france', title: 'Soirée', start: '2026-12-02T19:00:00.000Z', end: '2026-12-02T20:00:00.000Z' },
    ]);
  });

  it('reads Refuge once per show, with a sized cover', () => {
    expect(parseRefuge(REFUGE)).toEqual([
      {
        source: 'refuge',
        channel: '1',
        title: 'The Breakfast Show — Stella Zekri',
        image: 'https://images.ctfassets.net/x/y/IMG.jpeg?w=400&h=400&fit=fill',
        start: '2026-12-02T09:00:00.000Z',
        end: '2026-12-02T11:00:00.000Z',
      },
    ]);
  });

  it("reads Airtime Pro in the station's own time zone", () => {
    expect(parseAirtime(AIRTIME, 'kioskradiobxl')).toEqual([
      { source: 'airtime', channel: 'kioskradiobxl', title: 'Outsiders', start: '2026-12-02T08:00:00.000Z', end: '2026-12-02T10:00:00.000Z' },
    ]);
  });

  it('reads Radiocult', () => {
    expect(parseRadiocult(RADIOCULT, 'worldwide-fm').map((s) => s.title)).toEqual(['New Voices: Elinam.Yaa']);
  });

  it('gives nothing for another shape', () => {
    for (const parse of [parseNts, parseRinse, parseRefuge]) expect(parse(null)).toEqual([]);
    expect(parseAirtime({ shows: 'x' }, 'a')).toEqual([]);
    expect(parseRadiocult('nope', 'a')).toEqual([]);
  });
});

describe('upcoming', () => {
  const s = (channel: string, start: string, end: string): DjShow => ({ source: 'nts', channel, title: 'x', start, end });

  it('keeps what is on or starts within twelve hours, in order, once', () => {
    const now = Date.parse('2026-12-01T23:00:00Z');
    const list = [
      s('1', '2026-12-02T08:00:00.000Z', '2026-12-02T09:00:00.000Z'),
      s('1', '2026-12-01T22:00:00.000Z', '2026-12-02T00:00:00.000Z'),
      s('1', '2026-12-01T22:00:00.000Z', '2026-12-02T00:00:00.000Z'),
      s('1', '2026-12-01T20:00:00.000Z', '2026-12-01T22:00:00.000Z'),
      s('2', '2026-12-02T12:00:00.000Z', '2026-12-02T13:00:00.000Z'),
    ];
    expect(upcoming(list, now).map((x) => x.start)).toEqual(['2026-12-01T22:00:00.000Z', '2026-12-02T08:00:00.000Z']);
  });
});

describe('GET /api/public/dj-sets', () => {
  const call = () => worker.fetch(new Request('https://stats.rrradio.org/api/public/dj-sets'), ENV);

  it('answers with what the sources give, even when most fail', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-01T23:00:00Z'), toFake: ['Date'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('nts.live')) return new Response(JSON.stringify(NTS), { status: 200 });
        if (url.includes('radiocult')) return new Response('nope', { status: 500 });
        return new Response('<html>', { status: 200 });
      }),
    );
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const body = (await res.json()) as { shows: DjShow[] };
    expect(body.shows.map((x) => x.title)).toEqual(['Circuits w/ Olly Chubb & Alex Clough', 'MIDNITE MADNESS']);
  });

  it('answers with an empty, uncached list when every source fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ shows: [] });
  });
});
