/**
 * Worker integration tests. The Worker is a single default export with
 * `fetch(req, env)` — we call it directly with stub Request and Env
 * objects instead of running it under wrangler. Upstream fetches
 * (GoatCounter, BBC, broadcaster proxies) are intercepted via a
 * `globalThis.fetch` stub so tests are hermetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import type { Env } from './index';
import { FakeD1 } from './test-d1';

// Rebuilt per test (beforeEach) so every test gets an empty D1.
let db: FakeD1;
let ENV: Env;

interface UpstreamCall {
  url: string;
  /** Headers passed to fetch(). Read directly from init — wrapping in
   *  `new Request()` strips forbidden headers (Origin, Referer) that
   *  the Cloudflare Worker runtime allows but Node's Fetch impl does
   *  not. */
  headers: Record<string, string>;
  method: string;
  /** Request body when it was passed as a string. */
  body?: string;
}
type FetchStub = (call: UpstreamCall) => Promise<Response>;

function flattenHeaders(h: HeadersInit | undefined): Record<string, string> {
  if (!h) return {};
  if (h instanceof Headers) return Object.fromEntries(h.entries());
  if (Array.isArray(h)) return Object.fromEntries(h);
  return { ...(h as Record<string, string>) };
}

function stubFetch(handler: FetchStub): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const headers =
        input instanceof Request
          ? Object.fromEntries(input.headers.entries())
          : flattenHeaders(init?.headers);
      const method = (input instanceof Request ? input.method : init?.method) ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      return handler({ url, headers, method, body });
    }),
  );
}

function gcHits(
  items: Array<{
    path: string;
    path_id?: number;
    count: number;
    title?: string;
    event?: boolean;
    stats?: Array<{ day: string; daily: number }>;
  }>,
) {
  return new Response(JSON.stringify({ hits: items, total: items.length }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`https://worker.test${path}`, init), ENV);
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

beforeEach(() => {
  db = new FakeD1();
  ENV = {
    GOATCOUNTER_SITE: 'test.goatcounter.com',
    GOATCOUNTER_TOKEN: 'gc-token',
    ADMIN_TOKEN: 'admin-token',
    ALLOWED_ORIGIN: 'https://rrradio.org',
    DB: db.asD1(),
  };
  // Default: fail any upstream fetch unless the test explicitly stubs.
  stubFetch(async (c) => {
    throw new Error(`Unstubbed upstream fetch: ${c.url}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CORS', () => {
  it('OPTIONS returns 204 with CORS headers', async () => {
    const res = await call('/api/totals', {
      method: 'OPTIONS',
      headers: { Origin: 'https://rrradio.org' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://rrradio.org');
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET');
  });

  it('echoes the allowed origin when origin matches', async () => {
    const res = await call('/api/totals', {
      method: 'OPTIONS',
      headers: { Origin: 'https://rrradio.org' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://rrradio.org');
  });

  it('falls back to the configured allowed origin when origin differs', async () => {
    const res = await call('/api/totals', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://rrradio.org');
  });

  it('public endpoints respond with Access-Control-Allow-Origin: *', async () => {
    stubFetch(async () => gcHits([{ path: 'play: Test FM', count: 5 }]));
    const res = await call('/api/public/top-stations');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('rejects POST with 405', async () => {
    const res = await call('/api/totals', { method: 'POST' });
    expect(res.status).toBe(405);
  });

  it('serves a Disallow-all robots.txt without requiring admin auth', async () => {
    const res = await call('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/plain');
    expect(await res.text()).toBe('User-agent: *\nDisallow: /\n');
  });

  it('allows public broken-station report preflight for POST', async () => {
    const res = await call('/api/public/report-broken', {
      method: 'OPTIONS',
      headers: { Origin: 'https://rrradio.org' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
  });
});

describe('admin auth', () => {
  it('returns 401 when Authorization header is missing', async () => {
    const res = await call('/api/totals');
    expect(res.status).toBe(401);
    const body = await json(res);
    expect(body.error).toBe('unauthorized');
  });

  it('returns 401 when bearer token is wrong', async () => {
    const res = await call('/api/totals', {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(res.status).toBe(401);
  });

  it('returns 401 when ADMIN_TOKEN is unset on the env', async () => {
    const res = await worker.fetch(
      new Request('https://worker.test/api/totals', {
        headers: { Authorization: 'Bearer admin-token' },
      }),
      { ...ENV, ADMIN_TOKEN: '' },
    );
    expect(res.status).toBe(401);
  });

  it('passes auth with the correct bearer token', async () => {
    stubFetch(async () =>
      new Response(JSON.stringify({ total: 100, total_events: 50 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const res = await call('/api/totals', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.total).toBe(100);
    expect(body.range_days).toBe(7);
  });
});

describe('public endpoints', () => {
  it('GET /api/public/top-stations returns shaped payload (no auth)', async () => {
    stubFetch(async () =>
      gcHits([
        { path: 'play: Alpha FM', count: 10 },
        { path: 'play: Beta FM', count: 5 },
        { path: 'tab/browse', count: 3 }, // ignored — wrong prefix
      ]),
    );
    const res = await call('/api/public/top-stations?limit=5');
    expect(res.status).toBe(200);
    const body = await json<{
      items: Array<{ name: string; count: number; series: number[] }>;
      total: number;
      range_days: number;
      days: string[];
    }>(res);
    // `days` is built from `new Date()` so we can't assert the literal
    // values; just shape + counts + zeroed series (no per-day stats in
    // the stub, so every day is zero).
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({ name: 'Alpha FM', count: 10 });
    expect(body.items[1]).toMatchObject({ name: 'Beta FM', count: 5 });
    expect(body.items[0].series).toBeInstanceOf(Array);
    expect(body.items[0].series.length).toBe(body.days.length);
    expect(body.items[0].series.every((v: number) => v === 0)).toBe(true);
    expect(body.total).toBe(15);
    expect(body.range_days).toBe(7);
    // The window includes today (matches GoatCounter's own dashboard).
    // A `days=7` request gives 7 day strings ending today UTC.
    expect(body.days).toHaveLength(7);
  });

  it('GET /api/public/top-stations zero-fills the series and maps stats by day', async () => {
    // Synthesize a daily breakdown for one of two hits. GC omits days
    // with zero events; the worker should fill those slots with 0 and
    // align by date so the series length matches `days`.
    const today = new Date();
    const day = (offset: number): string => {
      const d = new Date(today);
      d.setUTCDate(d.getUTCDate() - offset);
      return d.toISOString().slice(0, 10);
    };
    stubFetch(async () =>
      gcHits([
        {
          path: 'play: Alpha FM',
          count: 12,
          stats: [
            { day: day(0), daily: 5 }, // today — last slot in the window
            { day: day(3), daily: 7 }, // 3 days ago
            { day: day(99), daily: 99 }, // way out of window — dropped
          ],
        },
        { path: 'play: Beta FM', count: 0 }, // no stats at all
      ]),
    );
    const res = await call('/api/public/top-stations?days=7&limit=5');
    const body = await json<{
      items: Array<{ name: string; count: number; series: number[] }>;
      days: string[];
    }>(res);
    // Last slot is today.
    expect(body.days[body.days.length - 1]).toBe(day(0));
    expect(body.days[body.days.length - 1 - 3]).toBe(day(3));
    expect(body.items[0].name).toBe('Alpha FM');
    // today and (today-3) should be the only non-zero slots; the
    // far-out-of-window stat is dropped.
    const nonZero = body.items[0].series
      .map((v, i) => ({ v, i }))
      .filter((e) => e.v > 0);
    expect(nonZero).toEqual([
      { i: body.days.length - 1 - 3, v: 7 },
      { i: body.days.length - 1, v: 5 },
    ]);
    // Hit with no stats → fully zero-filled series matching `days`.
    expect(body.items[1].series.length).toBe(body.days.length);
    expect(body.items[1].series.every((v) => v === 0)).toBe(true);
  });

  it('clamps days to [1,90]', async () => {
    stubFetch(async () => gcHits([]));
    const res = await call('/api/public/top-stations?days=999');
    const body = await json(res);
    expect(body.range_days).toBe(90);
  });

  it('GET /api/public/totals proxies GC totals', async () => {
    stubFetch(async () =>
      new Response(JSON.stringify({ total: 1234, total_events: 567 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const res = await call('/api/public/totals?days=30');
    expect(res.status).toBe(200);
    const body = await json<{ total: number; range_days: number }>(res);
    expect(body.total).toBe(1234);
    expect(body.range_days).toBe(30);
  });

  it('GET /api/public/locations passes through GC locations for the window', async () => {
    // One GC call over the whole window, raw pass-through. Mirrors what
    // GoatCounter's own location view shows.
    let observedStart: string | undefined;
    let observedEnd: string | undefined;
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/locations')) {
        throw new Error(`unexpected upstream: ${u.pathname}`);
      }
      observedStart = u.searchParams.get('start') ?? undefined;
      observedEnd = u.searchParams.get('end') ?? undefined;
      return new Response(
        JSON.stringify({
          stats: [
            { id: 'DE', name: 'Germany', count: 130 },
            { id: 'CH', name: 'Switzerland', count: 28 },
            { id: 'FR', name: 'France', count: 7 },
          ],
          total: 165,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const res = await call('/api/public/locations?days=7');
    expect(res.status).toBe(200);
    const body = await json<{
      items: Array<{ code: string; name: string; count: number }>;
      total: number;
      range_days: number;
    }>(res);
    expect(body.range_days).toBe(7);
    // Items ordered by count desc, raw GC pass-through.
    expect(body.items.map((i) => i.code)).toEqual(['DE', 'CH', 'FR']);
    expect(body.items[0].count).toBe(130);
    expect(body.total).toBe(165);
    // Single window query (not per-day), open-ended so it runs to the
    // end of today (#856).
    expect(observedStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(observedEnd).toBeUndefined();
  });

  it('POST /api/public/report-broken records a structured GoatCounter event', async () => {
    const calls: UpstreamCall[] = [];
    stubFetch(async (call) => {
      calls.push(call);
      return new Response(null, { status: 204 });
    });

    const res = await call('/api/public/report-broken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://rrradio.org' },
      body: JSON.stringify({
        stationId: 'fm4',
        stationName: 'FM4',
        streamUrl: 'https://example.com/live.mp3?token=private',
        platform: 'web',
        appVersion: 'abc123',
        reason: 'MediaError: network',
        source: 'manual',
      }),
    });

    expect(res.status).toBe(202);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin).toBe('https://test.goatcounter.com');
    expect(url.pathname).toBe('/api/v0/count');
    expect(calls[0].method).toBe('POST');
    const hit = (JSON.parse(calls[0].body ?? '{}') as { hits: Array<Record<string, unknown>> }).hits[0];
    expect(hit.path).toBe('report-broken: FM4');
    expect(hit.event).toBe(true);
    expect(hit.title).toContain('station=fm4');
    expect(hit.title).toContain('host=example.com');
    expect(hit.title).toContain('category=unspecified');
    expect(hit.title).not.toContain('token=private');
    // The D1 row is the primary record; its id is the receipt token.
    const body = await json<{ ok: boolean; reportId: string }>(res);
    expect(body.ok).toBe(true);
    expect(db.reports.get(body.reportId)?.station_id).toBe('fm4');
  });

  it('POST /api/public/report-broken rejects missing station id', async () => {
    const res = await call('/api/public/report-broken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stationName: 'No ID' }),
    });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.error).toBe('stationId required');
  });

  it('returns 404 for unknown public paths', async () => {
    const res = await call('/api/public/nope');
    expect(res.status).toBe(404);
  });

  it('GET /api/public/region surfaces the CF-IPCountry country code', async () => {
    const res = await worker.fetch(
      new Request('https://worker.test/api/public/region', {
        headers: { 'CF-IPCountry': 'de' },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const body = await json<{ country: string | null }>(res);
    expect(body.country).toBe('DE');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('GET /api/public/region returns null for unknown / Tor / missing geo', async () => {
    for (const header of [undefined, 'XX', 'T1', '']) {
      const headers: Record<string, string> = {};
      if (header !== undefined) headers['CF-IPCountry'] = header;
      const res = await worker.fetch(
        new Request('https://worker.test/api/public/region', { headers }),
        ENV,
      );
      const body = await json<{ country: string | null }>(res);
      expect(body.country).toBeNull();
    }
  });
});

describe('proxy allowlist', () => {
  it('rejects URL not on allowlist with 403', async () => {
    const res = await call(
      `/api/public/proxy?url=${encodeURIComponent('https://evil.example/data')}`,
    );
    expect(res.status).toBe(403);
    const body = await json(res);
    expect(body.error).toBe('host not allowed');
  });

  it('rejects missing url= param with 403', async () => {
    const res = await call('/api/public/proxy');
    expect(res.status).toBe(403);
  });

  it('forwards an allowlisted URL (Antenne)', async () => {
    let observedUrl: string | undefined;
    stubFetch(async (c) => {
      observedUrl = c.url;
      return new Response(JSON.stringify({ data: [{ track: 'x' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const res = await call(
      `/api/public/proxy?url=${encodeURIComponent('https://www.antenne.de/api/metadata/now')}`,
    );
    expect(res.status).toBe(200);
    const body = await json<{ data: Array<{ track: string }> }>(res);
    expect(body.data[0].track).toBe('x');
    expect(observedUrl).toBe('https://www.antenne.de/api/metadata/now');
  });

  it('forwards an allowlisted Radio Bremen URL', async () => {
    stubFetch(async () =>
      new Response('{"epg":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const url =
      'https://www.bremenzwei.de/foo~ajax_ajaxType-epg.json';
    const res = await call(`/api/public/proxy?url=${encodeURIComponent(url)}`);
    expect(res.status).toBe(200);
  });

  it('forwards an Energy CH playouts URL and nothing else on energy.ch', async () => {
    stubFetch(async () =>
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const ok = await call(
      `/api/public/proxy?url=${encodeURIComponent('https://energy.ch/api/channels/bern/playouts')}`,
    );
    expect(ok.status).toBe(200);
    const bad = await call(
      `/api/public/proxy?url=${encodeURIComponent('https://energy.ch/api/channels/bern/playouts/../../x')}`,
    );
    expect(bad.status).toBe(403);
  });

  it('rejects partial-match attempts (host but wrong path)', async () => {
    // hr1.de host with a path that is not under the allowed pattern.
    // Pattern requires the host root (`/`), which always matches; the
    // *Bremen Radio* and *SR* patterns are stricter — verify those.
    const url = 'https://www.sr.de/sr/epg/somethingElse';
    const res = await call(`/api/public/proxy?url=${encodeURIComponent(url)}`);
    expect(res.status).toBe(403);
  });

  it('returns 502 when upstream fails', async () => {
    stubFetch(async () => new Response('upstream down', { status: 500 }));
    const res = await call(
      `/api/public/proxy?url=${encodeURIComponent('https://www.antenne.de/api/metadata/now')}`,
    );
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.error).toBe('upstream');
    expect(body.status).toBe(500);
  });
});

describe('live sport guides through the proxy', () => {
  it('lets the NRK Sport and Rai Radio 1 guides through, and nothing else on those hosts', async () => {
    stubFetch(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const via = (target: string) => call(`/api/public/proxy?url=${encodeURIComponent(target)}`);
    expect((await via('https://psapi.nrk.no/epg/sport?date=2026-12-05')).status).toBe(200);
    expect((await via('https://www.raiplaysound.it/palinsesto/app/rai-radio-1/05-12-2026.json')).status).toBe(200);
    expect((await via('https://psapi.nrk.no/playback/manifest/channel/sport')).status).toBe(403);
    expect((await via('https://www.raiplaysound.it/palinsesto/app/rai-radio-2/05-12-2026.json')).status).toBe(403);
  });
});

describe('BBC proxy routing', () => {
  it('matches /api/public/bbc/schedule/<service> and spoofs origin', async () => {
    let observedUrl: string | undefined;
    let observedOrigin: string | undefined;
    stubFetch(async (c) => {
      observedUrl = c.url;
      observedOrigin = c.headers.Origin;
      return new Response('{"data":[]}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const res = await call('/api/public/bbc/schedule/bbc_world_service');
    expect(res.status).toBe(200);
    expect(observedUrl).toBe(
      'https://rms.api.bbc.co.uk/v2/experience/inline/schedules/bbc_world_service',
    );
    expect(observedOrigin).toBe('https://www.bbc.co.uk');
  });

  it('passes a schedule date on, and refuses one on play', async () => {
    let observedUrl: string | undefined;
    stubFetch(async (c) => {
      observedUrl = c.url;
      return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const res = await call('/api/public/bbc/schedule/bbc_radio_scotland_fm/2026-12-05');
    expect(res.status).toBe(200);
    expect(observedUrl).toBe('https://rms.api.bbc.co.uk/v2/experience/inline/schedules/bbc_radio_scotland_fm/2026-12-05');
    expect((await call('/api/public/bbc/play/bbc_radio_scotland_fm/2026-12-05')).status).toBe(404);
    expect((await call('/api/public/bbc/schedule/bbc_radio_scotland_fm/tomorrow')).status).toBe(404);
  });

  it('matches /api/public/bbc/play/<service>', async () => {
    let observedUrl: string | undefined;
    stubFetch(async (c) => {
      observedUrl = c.url;
      return new Response('{"data":{}}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const res = await call('/api/public/bbc/play/bbc_radio_one');
    expect(res.status).toBe(200);
    expect(observedUrl).toContain('/v2/experience/inline/play/bbc_radio_one');
  });

  it('rejects unknown BBC sub-path with 404', async () => {
    const res = await call('/api/public/bbc/something_else/bbc_radio_one');
    expect(res.status).toBe(404);
  });

  it('rejects service slugs with disallowed characters', async () => {
    // The regex requires [a-z0-9_]+ so uppercase / dots / slashes fall through.
    const res = await call('/api/public/bbc/play/Bad-Slug.Foo');
    expect(res.status).toBe(404);
  });

  it('returns 502 when BBC upstream fails', async () => {
    stubFetch(async () => new Response('forbidden', { status: 403 }));
    const res = await call('/api/public/bbc/play/bbc_radio_one');
    expect(res.status).toBe(502);
  });
});

describe('GoatCounter error handling', () => {
  it('returns 502 with upstream detail when GC upstream errors', async () => {
    stubFetch(async () =>
      new Response('rate limited', { status: 429, statusText: 'Too Many Requests' }),
    );
    const res = await call('/api/totals', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.error).toBe('fetch failed');
    expect(body.message).toContain('429');
  });

  it('returns 502 when GC fetch throws (network error)', async () => {
    stubFetch(async () => {
      throw new Error('connection refused');
    });
    const res = await call('/api/totals', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.message).toContain('connection refused');
  });
});

describe('admin endpoints', () => {
  const auth = { Authorization: 'Bearer admin-token' };
  type ListBody = { items: Array<{ label: string; title?: string; count: number }> };

  it('/api/top-stations filters hits by play: prefix', async () => {
    stubFetch(async () =>
      gcHits([
        { path: 'play: Alpha', count: 10 },
        { path: 'tab/browse', count: 5 },
        { path: 'play: Beta', count: 3 },
      ]),
    );
    const res = await call('/api/top-stations', { headers: auth });
    expect(res.status).toBe(200);
    const body = await json<ListBody>(res);
    expect(body.items.map((i) => i.label)).toEqual(['Alpha', 'Beta']);
  });

  it('/api/errors filters hits by error: prefix', async () => {
    stubFetch(async () =>
      gcHits([
        { path: 'error: Alpha', count: 2, title: 'NetworkError' },
        { path: 'play: Alpha', count: 50 }, // not an error
      ]),
    );
    const res = await call('/api/errors', { headers: auth });
    const body = await json<ListBody>(res);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].label).toBe('Alpha');
    expect(body.items[0].title).toBe('NetworkError');
  });

  it('/api/tabs filters hits by tab/ prefix', async () => {
    stubFetch(async () =>
      gcHits([
        { path: 'tab/browse', count: 30 },
        { path: 'tab/fav', count: 10 },
        { path: 'play: x', count: 5 },
      ]),
    );
    const res = await call('/api/tabs', { headers: auth });
    const body = await json<ListBody>(res);
    expect(body.items.map((i) => i.label)).toEqual(['browse', 'fav']);
  });

  it('returns 404 for unknown admin paths', async () => {
    const res = await call('/api/nope', { headers: auth });
    expect(res.status).toBe(404);
  });
});

describe('cache headers', () => {
  it('successful admin response includes 5min cache header', async () => {
    stubFetch(async () => gcHits([]));
    const res = await call('/api/top-stations', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(res.headers.get('Cache-Control')).toContain('max-age=300');
  });

  it('public top-stations uses the 5-min edge cache', async () => {
    stubFetch(async () => gcHits([{ path: 'play: x', count: 1 }]));
    const res = await call('/api/public/top-stations');
    expect(res.headers.get('Cache-Control')).toContain('max-age=300');
  });
});

describe('unified public dashboard', () => {
  // /api/public/dashboard mirrors what GoatCounter's dashboard shows
  // for the same window, plus rrradio-specific extras (top `play:`
  // events). One Worker call, one cache key.

  /** `include_paths` of every filtered /stats/locations call. */
  let locationFilters: string[] = [];

  function setupDashboardStub(): void {
    locationFilters = [];
    const today = new Date();
    const day = (offset: number): string => {
      const d = new Date(today);
      d.setUTCDate(d.getUTCDate() - offset);
      return d.toISOString().slice(0, 10);
    };
    stubFetch(async ({ url }) => {
      const u = new URL(url);

      if (u.pathname.endsWith('/stats/hits')) {
        return gcHits([
          { path: 'play: Alpha FM', count: 25, stats: [{ day: day(0), daily: 25 }] },
          { path: 'play: Beta FM', count: 10 },
          { path: 'play: Gamma FM', count: 3 },
          { path: 'tab/browse', count: 99 }, // ignored — wrong prefix
          // iOS copy of four of Alpha FM's plays: not a station of its own.
          { path: 'play-ios: Alpha FM', path_id: 77, count: 4, stats: [{ day: day(0), daily: 4 }] },
        ]);
      }
      if (u.pathname.endsWith('/stats/total')) {
        return new Response(
          JSON.stringify({ total: 500, total_events: 200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.pathname.endsWith('/stats/locations') && u.searchParams.has('include_paths')) {
        // The same call narrowed to the iOS play paths.
        locationFilters.push(u.searchParams.get('include_paths') ?? '');
        return new Response(
          JSON.stringify({
            stats: [
              // Plays from before the country was recorded: left out.
              { id: '(unknown)', name: '(unknown)', count: 13 },
              { id: 'AT', name: 'Austria', count: 3 },
              { id: 'ch', name: 'Switzerland', count: 1 },
            ],
            total: 17,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.pathname.endsWith('/stats/locations')) {
        // One call over the whole window — no per-day fan-out.
        return new Response(
          JSON.stringify({
            stats: [
              { id: 'CH', name: 'Switzerland', count: 7 },
              { id: 'DE', name: 'Germany', count: 12 },
            ],
            total: 19,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected upstream: ${u.pathname}`);
    });
  }

  it('GET /api/public/dashboard returns the three sections from one snapshot', async () => {
    setupDashboardStub();
    const res = await call('/api/public/dashboard?days=7');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('max-age=300');
    const body = await json<{
      range_days: number;
      days: string[];
      totals: { total: number; total_events: number };
      top_stations: {
        items: Array<{ name: string; count: number; series: number[] }>;
        total: number;
        distinct_stations: number;
      };
      locations: {
        items: Array<{ code: string; name: string; count: number }>;
        total: number;
      };
      locations_ios: {
        items: Array<{ code: string; name: string; count: number }>;
        total: number;
      } | null;
      platforms: {
        totals: { all: number; ios: number };
        distinct: { all: number; ios: number; web: number };
        plays_per_day: { all: number[]; ios: number[] };
        stations: Array<{ name: string; count: number; ios: number }>;
      };
      generated_at: string;
    }>(res);

    expect(body.range_days).toBe(7);
    expect(body.days).toHaveLength(7);
    expect(body.totals).toEqual({ total: 500, total_events: 200 });

    // Top stations come from windowed hits, filtered by `play: `.
    expect(body.top_stations.items.map((i) => i.name)).toEqual([
      'Alpha FM',
      'Beta FM',
      'Gamma FM',
    ]);
    expect(body.top_stations.total).toBe(38);
    expect(body.top_stations.distinct_stations).toBe(3);
    // Series aligned to `days`: Alpha FM has a single non-zero entry at
    // the last slot (today).
    const series = body.top_stations.items[0].series;
    expect(series).toHaveLength(7);
    expect(series[series.length - 1]).toBe(25);

    // The web / iOS split of the same plays.
    expect(body.platforms.totals).toEqual({ all: 38, ios: 4 });
    expect(body.platforms.distinct).toEqual({ all: 3, ios: 1, web: 3 });
    expect(body.platforms.plays_per_day.ios[6]).toBe(4);
    expect(body.platforms.stations[0]).toMatchObject({ name: 'Alpha FM', count: 25, ios: 4 });

    // Locations are a raw pass-through of the single GC call — counts,
    // no per-day series.
    expect(body.locations.items.map((i) => i.code)).toEqual(['DE', 'CH']);
    expect(body.locations.items[0]).toEqual({ code: 'DE', name: 'Germany', count: 12 });
    expect(body.locations.items[1]).toEqual({ code: 'CH', name: 'Switzerland', count: 7 });
    expect(body.locations.total).toBe(19);

    // Countries of the iOS plays: the locations call again, narrowed to
    // the `play-ios:` path ids found in the hits. The "(unknown)" row
    // GC returns is not passed on, and the total counts known rows only.
    expect(locationFilters).toEqual(['77']);
    expect(body.locations_ios).toEqual({
      items: [
        { code: 'AT', name: 'Austria', count: 3 },
        { code: 'CH', name: 'Switzerland', count: 1 },
      ],
      total: 4,
    });

    // generated_at is an ISO timestamp.
    expect(body.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('GET /api/public/dashboard tolerates a single failing upstream', async () => {
    // /stats/locations throws; the rest succeeds. Result should still
    // render with empty locations rather than a 502.
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/stats/hits')) {
        return gcHits([{ path: 'play: Alpha FM', count: 1 }]);
      }
      if (u.pathname.endsWith('/stats/total')) {
        return new Response(JSON.stringify({ total: 1, total_events: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.pathname.endsWith('/stats/locations')) {
        throw new Error('GC down');
      }
      throw new Error(`unexpected upstream: ${u.pathname}`);
    });
    const res = await call('/api/public/dashboard?days=7');
    expect(res.status).toBe(200);
    const body = await json<{
      locations: { items: unknown[]; total: number };
      locations_ios: unknown;
      top_stations: { items: unknown[] };
    }>(res);
    expect(body.locations.items).toEqual([]);
    expect(body.locations.total).toBe(0);
    // No iOS plays in the window: no filtered call, and no list.
    expect(body.locations_ios).toBeNull();
    expect(body.top_stations.items.length).toBeGreaterThan(0);
  });

  it('GET /api/public/dashboard keeps the rest when the iOS locations call fails', async () => {
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/stats/hits')) {
        return gcHits([
          { path: 'play: Alpha FM', count: 2 },
          { path: 'play-ios: Alpha FM', path_id: 5, count: 1 },
        ]);
      }
      if (u.pathname.endsWith('/stats/total')) {
        return new Response(JSON.stringify({ total: 2, total_events: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.pathname.endsWith('/stats/locations')) {
        if (u.searchParams.has('include_paths')) throw new Error('GC rejects the filter');
        return new Response(
          JSON.stringify({ stats: [{ id: 'DE', name: 'Germany', count: 2 }], total: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected upstream: ${u.pathname}`);
    });
    const res = await call('/api/public/dashboard?days=7');
    expect(res.status).toBe(200);
    const body = await json<{ locations: { total: number }; locations_ios: unknown }>(res);
    expect(body.locations.total).toBe(2);
    expect(body.locations_ios).toBeNull();
  });

  it('GET /api/public/dashboard uses Access-Control-Allow-Origin: *', async () => {
    setupDashboardStub();
    const res = await call('/api/public/dashboard');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});

describe('stats window (#856)', () => {
  // GoatCounter keeps the hours up to and including `end`, and reads a
  // bare date as midnight. Sending today's date as `end` therefore cut
  // off everything after today's first hour. No `end` means "until the
  // end of today".
  it('asks GoatCounter for a window that runs to the end of today', async () => {
    const upstream: URL[] = [];
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      upstream.push(u);
      if (u.pathname.endsWith('/stats/hits')) return gcHits([{ path: 'play: Alpha FM', count: 1 }]);
      return new Response(JSON.stringify({ stats: [], total: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    for (const path of ['/api/public/dashboard?days=1', '/api/public/top-stations?days=7', '/api/public/locations?days=7']) {
      expect((await call(path)).status).toBe(200);
    }
    const stats = upstream.filter((u) => u.pathname.includes('/api/v0/stats/'));
    expect(stats.length).toBeGreaterThanOrEqual(5);
    const today = new Date().toISOString().slice(0, 10);
    for (const u of stats) {
      expect(u.searchParams.has('end'), `${u.pathname} must not send end`).toBe(false);
      expect(u.searchParams.get('start')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // days=1 starts today, so the window is the whole of today.
    expect(stats[0].searchParams.get('start')).toBe(today);
  });
});

describe('stats hits paging (rrradio-ios#226)', () => {
  // GoatCounter returns at most 100 paths per call. A station with one
  // play sits below the top 100 of a longer window, so reading only the
  // first page dropped it.
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const firstPage = Array.from({ length: 100 }, (_, i) => ({
    path_id: i + 1,
    path: `play: Station ${i + 1}`,
    count: 500 - i,
    event: true,
  }));
  const secondPage = [
    { path_id: 201, path: 'play: SRF 1', count: 1, event: true },
    { path_id: 202, path: 'play-ios: SRF 1', count: 1, event: true },
  ];
  type Station = { name: string; count: number; ios: number };

  it('reads the pages after the first and excludes the paths already read', async () => {
    const hitCalls: URL[] = [];
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/hits')) return json({ stats: [], total: 0 });
      hitCalls.push(u);
      return u.searchParams.has('exclude_paths')
        ? json({ hits: secondPage, total: 2, more: false })
        : json({ hits: firstPage, total: 100, more: true });
    });
    const res = await call('/api/public/dashboard?days=7');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { platforms: { totals: { ios: number }; stations: Station[] } };

    expect(hitCalls).toHaveLength(2);
    expect(hitCalls[0].searchParams.get('limit')).toBe('100');
    expect(hitCalls[1].searchParams.get('exclude_paths')).toBe(firstPage.map((h) => h.path_id).join(','));
    expect(body.platforms.totals.ios).toBe(1);
    expect(body.platforms.stations.find((s) => s.name === 'SRF 1')).toMatchObject({ count: 1, ios: 1 });
  });

  it('keeps the first page when a later page fails', async () => {
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/hits')) return json({ stats: [], total: 0 });
      return u.searchParams.has('exclude_paths')
        ? json({ error: 'rate limited' }, 429)
        : json({ hits: firstPage, total: 100, more: true });
    });
    const res = await call('/api/public/top-stations?days=7');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ name: string }> };
    expect(body.items[0].name).toBe('Station 1');
  });

  it('stops after one call when the hits carry no path id', async () => {
    let hitCalls = 0;
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/hits')) return json({ stats: [], total: 0 });
      hitCalls++;
      return json({ hits: [{ path: 'play: Alpha FM', count: 3 }], total: 1, more: true });
    });
    expect((await call('/api/public/top-stations?days=7')).status).toBe(200);
    expect(hitCalls).toBe(1);
  });

  it('stops when a page brings nothing new', async () => {
    let hitCalls = 0;
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/hits')) return json({ stats: [], total: 0 });
      hitCalls++;
      return json({ hits: firstPage, total: 100, more: true });
    });
    expect((await call('/api/public/top-stations?days=7')).status).toBe(200);
    expect(hitCalls).toBe(2);
  });
});

describe('dashboard: incomplete reads and the cache', () => {
  const ok = (body: unknown): Response =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  /** In-memory stand-in for `caches.default`. */
  function stubCache(): Map<string, string> {
    const store = new Map<string, string>();
    vi.stubGlobal('caches', {
      default: {
        async match(key: Request) {
          const body = store.get(key.url);
          return body === undefined ? undefined : new Response(body, { status: 200 });
        },
        async put(key: Request, res: Response) {
          store.set(key.url, await res.text());
        },
      },
    });
    return store;
  }

  /** A healthy GoatCounter, counting its calls; `fail` names the
   *  endpoints that answer 500 for now. */
  function gc(state: { calls: number; fail: Set<string>; plays: number }): void {
    stubFetch(async ({ url }) => {
      state.calls++;
      const u = new URL(url);
      const name = u.pathname.split('/').pop() ?? '';
      if (state.fail.has(name)) return new Response('down', { status: 500 });
      if (name === 'hits') return ok({ hits: [{ path_id: 1, path: 'play: Alpha FM', count: state.plays, event: true }], total: state.plays, more: false });
      if (name === 'total') return ok({ total: 9, total_events: 9 });
      return ok({ stats: [{ id: 'ch', name: 'Switzerland', count: 3 }], total: 3 });
    });
  }
  type Body = { partial?: string[]; totals: { total: number }; platforms: { totals: { all: number } } };

  it('names the failed parts and is not cacheable when there is no earlier read', async () => {
    const state = { calls: 0, fail: new Set(['total']), plays: 5 };
    gc(state);
    const res = await call('/api/public/dashboard?days=7');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as Body;
    expect(body.partial).toEqual(['visits']);
    expect(body.platforms.totals.all).toBe(5);
  });

  it('a complete read carries no partial flag', async () => {
    gc({ calls: 0, fail: new Set(), plays: 5 });
    const body = (await (await call('/api/public/dashboard?days=7')).json()) as Body;
    expect(body.partial).toBeUndefined();
  });

  it('answers from the cache without calling GoatCounter again', async () => {
    stubCache();
    const state = { calls: 0, fail: new Set<string>(), plays: 5 };
    gc(state);
    await call('/api/public/dashboard?days=7');
    const after = state.calls;
    state.plays = 99;
    const body = (await (await call('/api/public/dashboard?days=7')).json()) as Body;
    expect(state.calls).toBe(after);
    expect(body.platforms.totals.all).toBe(5);
  });

  it('keeps a separate cache entry per window', async () => {
    stubCache();
    const state = { calls: 0, fail: new Set<string>(), plays: 5 };
    gc(state);
    await call('/api/public/dashboard?days=7');
    const after = state.calls;
    await call('/api/public/dashboard?days=30');
    expect(state.calls).toBeGreaterThan(after);
  });

  it('serves the last complete read when GoatCounter cannot be read in full', async () => {
    const store = stubCache();
    const state = { calls: 0, fail: new Set<string>(), plays: 5 };
    gc(state);
    await call('/api/public/dashboard?days=7');
    // The five-minute entry runs out; the last complete read stays.
    for (const key of [...store.keys()]) if (key.includes('/fresh')) store.delete(key);
    state.fail = new Set(['hits', 'total']);
    state.plays = 0;
    const res = await call('/api/public/dashboard?days=7');
    const body = (await res.json()) as Body;
    expect(body.partial).toBeUndefined();
    expect(body.platforms.totals.all).toBe(5);
    expect(body.totals.total).toBe(9);
    expect(res.headers.get('X-Stats-Stale')).toBe('plays,visits');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // An incomplete read is never stored as the current one.
    expect([...store.keys()].some((k) => k.includes('/fresh'))).toBe(false);
  });

  it('flags plays when a later page of hits fails', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ path_id: i + 1, path: `play: S ${i}`, count: 2, event: true }));
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/hits')) return ok({ stats: [], total: 0 });
      return u.searchParams.has('exclude_paths')
        ? new Response('down', { status: 500 })
        : ok({ hits: firstPage, total: 200, more: true });
    });
    const body = (await (await call('/api/public/dashboard?days=7')).json()) as Body;
    expect(body.partial).toEqual(['plays']);
    expect(body.platforms.totals.all).toBe(200);
  });

  it('stops at the URL limit without a failed call, and says the plays are capped', async () => {
    // Nine-digit ids, like production: 100 ids are about 1.3 KB encoded.
    const pageOf = (n: number) =>
      Array.from({ length: 100 }, (_, i) => ({ path_id: 130000000 + n * 100 + i, path: `play: S ${n}-${i}`, count: 1, event: true }));
    let hitCalls = 0;
    let longest = 0;
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      if (!u.pathname.endsWith('/stats/hits')) return ok({ stats: [], total: 0 });
      longest = Math.max(longest, encodeURIComponent(u.searchParams.get('exclude_paths') ?? '').length);
      return ok({ hits: pageOf(hitCalls++), total: 100, more: true });
    });
    const res = await call('/api/public/dashboard?days=7');
    const body = (await res.json()) as Body & { plays_capped?: boolean };
    expect(longest).toBeLessThanOrEqual(7400);
    // Every call made was answered: no page was sent past the limit.
    expect(body.platforms.totals.all).toBe(hitCalls * 100);
    expect(hitCalls).toBeGreaterThanOrEqual(5);
    expect(hitCalls).toBeLessThan(10);
    expect(body.plays_capped).toBe(true);
    // A capped read is the normal case for a busy window: complete as far as it goes.
    expect(body.partial).toBeUndefined();
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
  });

  it('a read that reaches the end is not capped', async () => {
    gc({ calls: 0, fail: new Set(), plays: 5 });
    const body = (await (await call('/api/public/dashboard?days=7')).json()) as Body & { plays_capped?: boolean };
    expect(body.plays_capped).toBeUndefined();
  });

  it('retries once when GoatCounter answers 429', async () => {
    let limited = 0;
    stubFetch(async ({ url }) => {
      const u = new URL(url);
      const name = u.pathname.split('/').pop() ?? '';
      if (name === 'total' && limited++ === 0) {
        return new Response('rate limited', { status: 429, headers: { 'X-Rate-Limit-Reset': '1' } });
      }
      if (name === 'hits') return ok({ hits: [{ path_id: 1, path: 'play: Alpha FM', count: 5, event: true }], total: 5, more: false });
      if (name === 'total') return ok({ total: 9, total_events: 9 });
      return ok({ stats: [], total: 0 });
    });
    const body = (await (await call('/api/public/dashboard?days=7')).json()) as Body;
    expect(limited).toBe(2);
    expect(body.partial).toBeUndefined();
    expect(body.totals.total).toBe(9);
  });
});

describe('GET /api/public/station-plays', () => {
  it('lists every played station and adds listener countries from path-filtered calls', async () => {
    const locationCalls: string[] = [];
    stubFetch(async (c) => {
      const u = new URL(c.url);
      if (u.pathname.endsWith('/stats/hits')) {
        return gcHits([
          { path: 'play: Alpha FM', path_id: 11, count: 10 },
          { path: 'play-ios: Alpha FM', path_id: 12, count: 4 }, // the iOS copy is not a second station
          { path: 'play: Beta FM', path_id: 13, count: 5 },
          { path: 'tab/browse', path_id: 14, count: 3 },
        ]);
      }
      if (u.pathname.endsWith('/stats/locations')) {
        const paths = u.searchParams.get('include_paths');
        locationCalls.push(paths ?? 'site');
        const stats =
          paths === '11'
            ? [{ id: 'de', name: 'Germany', count: 6 }, { id: 'ch', name: 'Switzerland', count: 2 }, { id: '', name: '(unknown)', count: 9 }]
            : paths === '13'
              ? [{ id: 'us', name: 'United States', count: 5 }]
              : [{ id: 'de', name: 'Germany', count: 40 }, { id: 'us', name: 'United States', count: 30 }];
        return new Response(JSON.stringify({ stats, total: 0 }), { status: 200 });
      }
      throw new Error(`unexpected ${c.url}`);
    });
    const res = await call('/api/public/station-plays?days=30');
    expect(res.status).toBe(200);
    const body = await json<{
      total: number;
      range_days: number;
      stations: Array<{ name: string; count: number; countries?: Array<{ code: string; count: number }> }>;
      locations: Array<{ code: string; count: number }>;
    }>(res);
    expect(body.range_days).toBe(30);
    expect(body.total).toBe(15);
    expect(body.stations).toEqual([
      // Switzerland (2 listeners) is under the per-station minimum; "(unknown)" has no code.
      { name: 'Alpha FM', count: 10, countries: [{ code: 'DE', count: 6 }] },
      { name: 'Beta FM', count: 5, countries: [{ code: 'US', count: 5 }] },
    ]);
    expect(body.locations).toEqual([{ code: 'DE', count: 40 }, { code: 'US', count: 30 }]);
    expect(locationCalls).toEqual(['11', '13', 'site']);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
  });

  it('keeps the play counts when a country call fails, and does not cache that answer', async () => {
    stubFetch(async (c) => {
      const u = new URL(c.url);
      if (u.pathname.endsWith('/stats/hits')) return gcHits([{ path: 'play: Alpha FM', path_id: 11, count: 10 }]);
      return new Response('nope', { status: 400 });
    });
    const res = await call('/api/public/station-plays');
    const body = await json<{ stations: unknown[]; locations: unknown; partial?: boolean }>(res);
    expect(body.stations).toEqual([{ name: 'Alpha FM', count: 10 }]);
    expect(body.locations).toBeNull();
    expect(body.partial).toBe(true);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
