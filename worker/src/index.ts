/**
 * rrradio-stats Worker
 *
 * Proxies the GoatCounter API so the rrradio admin dashboard can fetch
 * aggregated stats without exposing the API token to the browser. The
 * dashboard authenticates with a separate ADMIN_TOKEN.
 *
 * Endpoints (all GET, all require Bearer ADMIN_TOKEN):
 *   /api/totals        — pageview / event / unique-visitor totals
 *   /api/top-stations  — most-played stations (filter: "play: ")
 *   /api/errors        — stations that errored, with reason in title
 *   /api/reports       — user-submitted broken-station reports
 *   /api/tabs          — tab usage (filter: "tab/")
 *   /api/genres        — genre filter selections (filter: "genre/")
 *   /api/favorites     — most-favorited stations (filter: "favorite: ")
 *
 * Public endpoints:
 *   POST /api/public/play          — anonymous native-app play ping,
 *                                    forwarded as a `play: <name>` GC
 *                                    event (see src/plays.ts)
 *   POST /api/public/report-broken — anonymous structured station report;
 *                                    stored in D1, returns a receipt id
 *   GET  /api/public/report-status — per-receipt report status polling
 *                                    (?ids=a,b,c — see src/reports.ts)
 *   GET  /api/public/dashboard     — totals + top stations + locations
 *                                    (+ the countries of the iOS plays)
 *                                    in one cache window, so the public
 *                                    stats sheet always shows a
 *                                    consistent snapshot (?days=N).
 *
 * Station contact (see src/contact.ts):
 *   POST /api/public/station-contact — message from station staff
 *   GET  /api/station-contacts       — rows for the maintainer (admin)
 *   POST /api/admin/station-contacts — mark rows handled (admin)
 *
 * Report triage (Bearer ADMIN_TOKEN, see src/reports.ts):
 *   GET  /api/broken-reports        — recent report rows from D1
 *   POST /api/admin/resolve-reports — mark reports resolved (called by
 *                                     the issue-close GitHub Action)
 *
 * Catalog quality loop (Bearer ADMIN_TOKEN, see src/probe.ts, ADR 002):
 *   GET  /api/admin/probe?url=…     — probe a stream URL from the edge;
 *                                     second opinion before an unpublish
 *
 * Range: ?days=N (1–90, default 7). Response cached 5 min in the
 * Cloudflare edge cache to be a polite GC API consumer.
 */

import type { Env } from './env';
import { jsonResponse, noStoreJsonResponse } from './respond';
import { appStoreTotals, syncAppStoreDownloads } from './appstore';
import { handleAdminProbe } from './probe';
import { handlePlay } from './plays';
import { handleRac1 } from './rac1';
import { handleSportschau } from './sportschau';
import { nativePathIds, platformSplit } from './platforms';
import {
  STATION_COUNTRY_LIMIT,
  STATION_PLAYS_TTL_S,
  listenerCountries,
  playedStations,
  type CountryCount,
} from './station-plays';
import {
  edgeCountry,
  handleAdminReportsList,
  handleReportBroken,
  handleReportStatus,
  handleResolveReports,
  handleTriageReports,
  purgeExpiredReports,
} from './reports';
import {
  handleAdminContactsList,
  handleContactsHandled,
  handleStationContact,
  purgeExpiredContacts,
} from './contact';

/** UTC hour of the hourly cron tick that also purges old reports. */
const REPORT_PURGE_UTC_HOUR = 3;

export type { Env } from './env';

/** Public endpoints ask to be cached for 5 min. Short enough that the
 *  numbers visibly track what GoatCounter's own dashboard shows; long
 *  enough that we stay polite to GC's 4 req/s rate limit even under
 *  bursty traffic. A Worker's own response is NOT put in Cloudflare's
 *  cache by this header alone; the dashboard does it itself (see
 *  dashboardCache), the other endpoints are read rarely. */
const PUBLIC_CACHE_TTL_S = 300;
/** How long the last complete dashboard read stands in when GoatCounter
 *  cannot be read in full. */
const DASHBOARD_LAST_GOOD_TTL_S = 24 * 60 * 60;

// The dashboard's two cache entries, per window: the current read (5
// min) and the last complete one (a day). One dashboard read is eight
// or more GoatCounter calls against a limit of 4 per second, so two
// people opening the sheet at once used to push each other into 429s
// and get zeros or half the plays, served as if they were complete.
interface EdgeCache {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, res: Response): Promise<void>;
}
function dashboardCache(): EdgeCache | null {
  const store = (globalThis as { caches?: { default?: EdgeCache } }).caches;
  return store?.default ?? null;
}
function dashboardCacheKey(origin: string, days: number, kind: 'fresh' | 'last-good'): Request {
  return new Request(`${origin}/__cache/dashboard/${kind}?days=${days}`);
}
async function cacheGet(key: Request): Promise<Response | null> {
  try {
    return (await dashboardCache()?.match(key)) ?? null;
  } catch {
    return null;
  }
}
async function cachePut(key: Request, body: string, ttlSeconds: number): Promise<void> {
  try {
    await dashboardCache()?.put(
      key,
      new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${ttlSeconds}`,
        },
      }),
    );
  } catch (err) {
    console.warn('[dashboard-cache]', err instanceof Error ? err.message : String(err));
  }
}

interface GcHit {
  // GoatCounter's id for the path; paging excludes the ids already seen.
  // Also the filter for the iOS listener locations (`include_paths`).
  path_id?: number;
  path: string;
  title?: string;
  event?: boolean;
  count: number;
  count_unique?: number;
  // Per-day breakdown when /stats/hits is called with daily=true. Each
  // entry is one calendar day in the requested range; missing days are
  // omitted by GC. Ordering is oldest → newest.
  stats?: Array<{ day: string; daily: number; daily_unique?: number }>;
}

interface GcStatsHits {
  hits: GcHit[];
  total: number;
  more?: boolean;
}

interface GcTotals {
  // GoatCounter's /stats/total returns `total` (visits/pageviews) and
  // `total_events`. It does NOT return a unique-visitor field on this
  // account, so we don't read one. The dashboard derives a third
  // metric (stations played) from the hits buffer instead.
  total?: number;
  total_events?: number;
}

interface GcStat {
  id: string;
  name: string;
  count: number;
  count_unique?: number;
  ref_scheme?: string | null;
}
interface GcStatGroup {
  stats: GcStat[];
  total: number;
  more?: boolean;
}

interface ListResponse {
  items: Array<{
    label: string;
    count: number;
    unique?: number;
    title: string;
    // Per-day counts aligned to the response's `days` array — same
    // length, zeros for days with no events. Pulled through from
    // GoatCounter's daily=true /stats/hits response.
    series?: number[];
  }>;
  total: number;
  range_days: number;
  // ISO YYYY-MM-DD for every day in the requested window, oldest →
  // newest. Lets the dashboard label its sparkline x-axis without each
  // item carrying its own day-string array.
  days?: string[];
}

function corsHeaders(origin: string, allowed: string): Record<string, string> {
  // Echo the requesting origin only when it matches the allow-listed one,
  // otherwise the configured allowed origin. Same shape either way.
  const out = origin === allowed ? origin : allowed;
  return {
    'Access-Control-Allow-Origin': out,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// 8s per upstream call. GoatCounter is normally <1s; anything slower is
// almost certainly stuck and we'd rather fail this card than hold the
// whole dashboard while siblings finish.
const GC_FETCH_TIMEOUT_MS = 8_000;
// One retry on transient GC errors (5xx, 429, network hiccup). Backoff
// is short on purpose — the dashboard waits inline and there's already
// a 300ms gap between sibling calls.
const GC_RETRY_BACKOFF_MS = 400;
/** GoatCounter allows 4 requests a second and answers 429 past that,
 *  with the seconds until the window resets in `X-Rate-Limit-Reset`.
 *  Wait that long, within these bounds. */
const GC_RATE_LIMIT_WAIT_MAX_MS = 1500;

function retryDelayMs(res: Response): number {
  if (res.status !== 429) return GC_RETRY_BACKOFF_MS;
  const reset = Number(res.headers.get('X-Rate-Limit-Reset'));
  const wait = Number.isFinite(reset) && reset > 0 ? reset * 1000 : 1000;
  return Math.min(GC_RATE_LIMIT_WAIT_MAX_MS, Math.max(GC_RETRY_BACKOFF_MS, wait));
}

async function gcFetch<T>(path: string, env: Env): Promise<T> {
  const url = `https://${env.GOATCOUNTER_SITE}/api/v0${path}`;
  const headers = {
    Authorization: `Bearer ${env.GOATCOUNTER_TOKEN}`,
    Accept: 'application/json',
  };

  const attempt = async (): Promise<Response> => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), GC_FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, { headers, signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  let res: Response;
  try {
    res = await attempt();
    // Retry once on 5xx (GoatCounter occasionally hiccups under load)
    // and on 429 (its rate limit; without this a second viewer of the
    // dashboard emptied the first one's cards).
    if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
      await sleep(retryDelayMs(res));
      res = await attempt();
    }
  } catch (err) {
    // Network error or our own timeout. Retry once before giving up.
    await sleep(GC_RETRY_BACKOFF_MS);
    res = await attempt();
  }

  if (!res.ok) {
    // Surface the upstream body (truncated) so the dashboard / wrangler-tail
    // shows what GoatCounter actually said, instead of an opaque 502.
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 240);
    } catch {
      /* ignore */
    }
    throw new Error(`gc ${path}: ${res.status} ${res.statusText} ${detail}`);
  }
  return (await res.json()) as T;
}

// The stats window is the trailing `daysBack` days INCLUDING today, the
// same way GoatCounter's own dashboard defaults. We used to snap end
// to yesterday-EOD-UTC for cache stability, but that produced a window
// that never matched what GC's UI showed, which made every check
// against GC look "off". The 5-minute edge cache is short enough that
// intra-day movement isn't a problem.
//
// Only `start` is sent. GoatCounter's hourly tables keep the hours up to
// and including `end`, and a bare date is midnight, so `end=<today>` cut
// the window off after today's first hour: today's plays were missing
// from every view until the next day (#856). With no `end`, GoatCounter
// uses the end of today.
function rangeStart(daysBack: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - (daysBack - 1));
  return d.toISOString().slice(0, 10);
}


function clampDays(raw: string | null): number {
  const n = Number(raw) || 7;
  return Math.min(90, Math.max(1, Math.round(n)));
}

// GoatCounter returns at most 100 paths per /stats/hits call, whatever
// `limit` asks for, ordered by count. It sets `more` when paths are left
// and takes the ids already returned as `exclude_paths` for the next
// page (handlers/api.go in arp242/goatcounter).
const GC_HITS_PAGE_SIZE = 100;
/** Upper bound on pages per read: 1000 paths, far above what one
 *  window holds today, and a stop for a response that never ends. */
const GC_HITS_MAX_PAGES = 10;
/** Longest `exclude_paths` value (URL-encoded) a page request may carry.
 *  The ids already read travel in the query string, and GoatCounter's
 *  front end answers 520 once the URL passes about 8 KB: in production
 *  600 ids (7.0 KB) went through and 700 ids (8.2 KB) never did. So the
 *  read ends here, at about 700 paths, busiest first. That is a fixed
 *  limit of this way of reading, not a failed read. */
const GC_EXCLUDE_MAX_CHARS = 7400;
/** Pause between pages, to stay under GoatCounter's 4 requests/second
 *  next to the other calls a dashboard read makes. */
const GC_HITS_PAGE_PAUSE_MS = 250;

// Every path of the window, read page by page and filtered client-side
// across all topByPrefix calls. GoatCounter's /stats/hits doesn't
// accept a `filter` query param (we got 400 trying), and its results
// are already aggregated per-path with counts ordered desc.
//
// Reading only the first page dropped every path below the top 100: a
// station with one play showed today and was gone from the 7- and
// 30-day views, which is why iOS plays seemed not to arrive
// (rrradio-ios#226).
//
// A page that fails after the first keeps what was read so far: the
// most-played paths are better than an empty card. `onPartial` tells
// the caller the list is cut short by a failure, so it is not passed
// off (or cached) as the whole window. `onCapped` tells it the read
// stopped at its fixed limit with paths left: the least-played paths
// of the window are missing, every time, and trying again won't help.
//
// `daily=true` so each hit also carries a per-day breakdown — the
// public dashboard renders sparklines per station/country from it.
// GC's `daily` param is documented as deprecated in favor of
// `group=day`, but the two are equivalent and the deprecated form is
// what's wired up here.
/** GC `/stats/locations` rows as the dashboard sends them: one per
 *  country, busiest first. */
function locationItemsOf(data: GcStatGroup): Array<{ code: string; name: string; count: number }> {
  return (data.stats ?? [])
    .map((s) => ({
      code: (s.id ?? '').toUpperCase(),
      name: s.name ?? (s.id ?? '').toUpperCase(),
      count: s.count,
    }))
    .filter((i) => i.code)
    .sort((a, b) => b.count - a.count);
}

async function fetchHitsRange(
  start: string,
  env: Env,
  opts: { daily?: boolean; onPartial?: () => void; onCapped?: () => void } = {},
): Promise<GcHit[]> {
  const hits: GcHit[] = [];
  const seen = new Set<number>();
  let more = false;
  for (let page = 0; page < GC_HITS_MAX_PAGES; page++) {
    const params = new URLSearchParams({
      start,
      limit: String(GC_HITS_PAGE_SIZE),
      daily: opts.daily === false ? 'false' : 'true',
    });
    if (seen.size > 0) {
      const exclude = [...seen].join(',');
      // Past this the request cannot be delivered; stop instead of
      // sending a call that is known to fail.
      if (encodeURIComponent(exclude).length > GC_EXCLUDE_MAX_CHARS) break;
      params.set('exclude_paths', exclude);
    }
    let data: GcStatsHits;
    try {
      data = await gcFetch<GcStatsHits>(`/stats/hits?${params}`, env);
    } catch (err) {
      if (page === 0) throw err;
      console.warn('[gc-hits] page', page + 1, err instanceof Error ? err.message.slice(0, 200) : String(err));
      opts.onPartial?.();
      return hits;
    }
    // Without ids there is nothing to exclude, so no next page.
    let pageable = true;
    let fresh = 0;
    for (const hit of data.hits ?? []) {
      if (typeof hit.path_id !== 'number') {
        pageable = false;
      } else if (seen.has(hit.path_id)) {
        continue;
      } else {
        seen.add(hit.path_id);
      }
      hits.push(hit);
      fresh++;
    }
    more = Boolean(data.more) && pageable && fresh > 0;
    if (!more) break;
    await sleep(GC_HITS_PAGE_PAUSE_MS);
  }
  // Left the loop with paths still to read: the page or URL limit.
  if (more) opts.onCapped?.();
  return hits;
}

async function fetchAllHits(daysBack: number, env: Env): Promise<GcHit[]> {
  return fetchHitsRange(rangeStart(daysBack), env);
}

// Canonical [oldest..today] list of YYYY-MM-DD day strings for a
// `daysBack`-window, matching the window fetchAllHits passes to GC. The
// last entry is today (UTC); the first is `daysBack - 1` days earlier.
// Used as the per-item series index so every item's series array has
// the same length and lines up with the same days, even when GC omits
// days where the item had zero events.
function rangeDays(daysBack: number): string[] {
  const days: string[] = [];
  const today = new Date();
  for (let i = daysBack - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function pickByPrefix(
  hits: GcHit[],
  prefix: string,
  limit: number,
  daysBack: number,
): ListResponse {
  const days = rangeDays(daysBack);
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const matched = hits
    .filter((h) => h.path.startsWith(prefix))
    .map((h) => {
      // Zero-fill so the series is always the same length as `days`.
      // GC omits days with zero events; the dashboard wants an even
      // grid for the sparkline.
      const series = new Array<number>(days.length).fill(0);
      for (const s of h.stats ?? []) {
        const idx = dayIndex.get(s.day);
        if (idx !== undefined) series[idx] = s.daily;
      }
      return {
        label: h.path.slice(prefix.length).trim(),
        count: h.count,
        unique: h.count_unique,
        title: h.title ?? '',
        series,
      };
    });
  matched.sort((a, b) => b.count - a.count);
  const total = matched.reduce((s, i) => s + i.count, 0);
  return { items: matched.slice(0, limit), total, range_days: daysBack, days };
}

async function totals(daysBack: number, env: Env): Promise<GcTotals & { range_days: number }> {
  const start = rangeStart(daysBack);
  const data = await gcFetch<GcTotals>(`/stats/total?start=${start}`, env);
  return { ...data, range_days: daysBack };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run an upstream-fetching task and fall back to a default value if it
 *  throws. Used by /api/everything to keep one bad GC call from
 *  blanking the whole dashboard. The error is logged so wrangler-tail
 *  still surfaces what failed. */
async function tolerate<T>(task: () => Promise<T>, fallback: T, onFail?: () => void): Promise<T> {
  try {
    return await task();
  } catch (err) {
    console.error('[gc-tolerate]', err instanceof Error ? err.message : String(err));
    onFail?.();
    return fallback;
  }
}

function emptyList(days: number): ListResponse {
  return { items: [], total: 0, range_days: days };
}

/** Generic /stats/<group> reader. Used for browsers, systems, sizes,
 *  locations (country), toprefs, etc. */
async function fetchStatGroup(
  group: string,
  daysBack: number,
  limit: number,
  env: Env,
): Promise<ListResponse> {
  const params = new URLSearchParams({
    start: rangeStart(daysBack),
    limit: String(limit),
  });
  const data = await gcFetch<GcStatGroup>(`/stats/${group}?${params}`, env);
  const items = (data.stats ?? []).map((s) => ({
    label: s.name || s.id || '—',
    count: s.count,
    unique: s.count_unique,
    title: s.id && s.id !== s.name ? s.id : '',
  }));
  items.sort((a, b) => b.count - a.count);
  return { items, total: data.total ?? 0, range_days: daysBack };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const origin = req.headers.get('Origin') ?? '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGIN);
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') {
      const headers = url.pathname.startsWith('/api/public/')
        ? { ...cors, 'Access-Control-Allow-Origin': '*' }
        : cors;
      return new Response(null, { status: 204, headers });
    }

    // stats.rrradio.org is an API Worker, not a crawlable site. Serving a
    // clean Disallow-all robots.txt before the admin auth gate clears Search
    // Console's 401 crawl errors on the stats subdomain (rrradio-ios#167).
    if (req.method === 'GET' && url.pathname === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }
    const days = clampDays(url.searchParams.get('days'));

    // Public, unauthenticated endpoints. Allowed origin is wide-open
    // (echoes any origin) since the data is non-sensitive aggregate
    // play counts already exposed via the visitor counter pattern.
    if (url.pathname.startsWith('/api/public/')) {
      const publicCors = { ...cors, 'Access-Control-Allow-Origin': '*' };
      try {
        if (url.pathname === '/api/public/play') {
          if (req.method !== 'POST') {
            return noStoreJsonResponse({ error: 'method not allowed' }, 405, publicCors);
          }
          return await handlePlay(req, env, publicCors);
        }

        if (url.pathname === '/api/public/report-broken') {
          if (req.method !== 'POST') {
            return noStoreJsonResponse({ error: 'method not allowed' }, 405, publicCors);
          }
          return await handleReportBroken(req, env, publicCors);
        }

        if (url.pathname === '/api/public/station-contact') {
          if (req.method !== 'POST') {
            return noStoreJsonResponse({ error: 'method not allowed' }, 405, publicCors);
          }
          return await handleStationContact(req, env, publicCors);
        }

        if (req.method !== 'GET') {
          return jsonResponse({ error: 'method not allowed' }, 405, publicCors);
        }

        if (url.pathname === '/api/public/report-status') {
          return await handleReportStatus(url, env, publicCors);
        }

        if (url.pathname === '/api/public/top-stations') {
          const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 5));
          const list = pickByPrefix(await fetchAllHits(days, env), 'play: ', limit, days);
          // Strip the inner `title` field — not needed publicly and
          // keeps the payload tight. `total` is the sum across ALL
          // matched `play:` events in the window (not just the top
          // `limit` items), so the dashboard can show an honest
          // total-plays headline even when more than `limit` distinct
          // stations were played. `series` is the per-day plays array,
          // aligned to the response's `days` list — the dashboard rolls
          // these up per country for the sparkline column.
          const items = list.items.map((i) => ({
            name: i.label,
            count: i.count,
            series: i.series,
          }));
          return new Response(
            JSON.stringify({ items, total: list.total, range_days: days, days: list.days }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${PUBLIC_CACHE_TTL_S}`,
                ...publicCors,
              },
            },
          );
        }

        // Plays per station for the station dashboard: every `play:`
        // path of the window, and listener countries for the busiest few
        // (station-plays.ts). The country calls run one after another
        // with a pause, under GoatCounter's 4 requests/second. A station
        // whose country call fails just carries no countries.
        if (url.pathname === '/api/public/station-plays') {
          const playsHeaders = { 'Content-Type': 'application/json; charset=utf-8', ...publicCors };
          const cacheKey = new Request(`${url.origin}/__cache/station-plays?days=${days}`);
          const cached = await cacheGet(cacheKey);
          if (cached) {
            return new Response(await cached.text(), {
              status: 200,
              headers: { ...playsHeaders, 'Cache-Control': `public, max-age=${STATION_PLAYS_TTL_S}` },
            });
          }
          const start = rangeStart(days);
          let capped = false;
          let partial = false;
          const hits = await fetchHitsRange(start, env, {
            daily: false,
            onCapped: () => { capped = true; },
            onPartial: () => { partial = true; },
          });
          const played = playedStations(hits);
          const stations: Array<{ name: string; count: number; countries?: CountryCount[] }> = [];
          for (const [i, s] of played.entries()) {
            const row: { name: string; count: number; countries?: CountryCount[] } = { name: s.name, count: s.count };
            if (i < STATION_COUNTRY_LIMIT && typeof s.path_id === 'number') {
              await sleep(GC_HITS_PAGE_PAUSE_MS);
              const data = await tolerate<GcStatGroup | null>(
                () =>
                  gcFetch<GcStatGroup>(
                    `/stats/locations?${new URLSearchParams({ start, limit: '20', include_paths: String(s.path_id) })}`,
                    env,
                  ),
                null,
                () => { partial = true; },
              );
              if (data) row.countries = listenerCountries(locationItemsOf(data));
            }
            stations.push(row);
          }
          await sleep(GC_HITS_PAGE_PAUSE_MS);
          const siteLocations = await tolerate<GcStatGroup | null>(
            () => gcFetch<GcStatGroup>(`/stats/locations?${new URLSearchParams({ start, limit: '50' })}`, env),
            null,
            () => { partial = true; },
          );
          const body = JSON.stringify({
            generated_at: new Date().toISOString(),
            range_days: days,
            total: played.reduce((n, s) => n + s.count, 0),
            stations,
            locations: siteLocations
              ? locationItemsOf(siteLocations)
                  .filter((l) => /^[A-Z]{2}$/.test(l.code))
                  .map((l) => ({ code: l.code, count: l.count }))
              : null,
            ...(capped ? { capped: true } : {}),
            ...(partial ? { partial: true } : {}),
          });
          // An incomplete read is answered but not kept.
          if (!partial) await cachePut(cacheKey, body, STATION_PLAYS_TTL_S);
          return new Response(body, {
            status: 200,
            headers: {
              ...playsHeaders,
              'Cache-Control': partial ? 'no-store' : `public, max-age=${STATION_PLAYS_TTL_S}`,
            },
          });
        }

        // Public region — visitor's country code from Cloudflare's
        // CF-IPCountry header. Used by the apps to decide whether to
        // dim a geo-restricted station's row ("Switzerland only" badge,
        // etc.). Country code only — no city, no IP, no coordinates —
        // so this is intentionally less identifying than the
        // /api/public/locations stats endpoint we already ship.
        //
        // Not edge-cached (Vary on the country header would shard the
        // cache and the response is tiny anyway). The frontend caches
        // the value in localStorage for a session.
        if (url.pathname === '/api/public/region') {
          // CF returns "XX" for unrecognized and "T1" for Tor exits;
          // surface both as "unknown" rather than a fake country code
          // so the frontend doesn't try to badge with garbage.
          const known = edgeCountry(req);
          return noStoreJsonResponse(
            { country: known },
            200,
            publicCors,
          );
        }

        // Public totals — same shape as /api/totals (admin) but with no
        // PII to redact in the first place. GoatCounter `/stats/total`
        // returns aggregate visit + event counts only. Used by the
        // public stats sheet so it matches the admin dashboard's headline
        // numbers (which default to 7-day windows).
        if (url.pathname === '/api/public/totals') {
          const t = await totals(days, env);
          return new Response(JSON.stringify(t), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=${PUBLIC_CACHE_TTL_S}`,
              ...publicCors,
            },
          });
        }

        // Public visitor locations — visitor-country counts from
        // GoatCounter /stats/locations for the window. One GC call, raw
        // pass-through. Country granularity only; no city/region. No
        // PII. Mirrors what GC's own location view shows.
        //   items: { code, name, count }
        if (url.pathname === '/api/public/locations') {
          const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 30));
          const start = rangeStart(days);
          const data = await gcFetch<GcStatGroup>(
            `/stats/locations?${new URLSearchParams({ start, limit: String(limit) })}`,
            env,
          );
          const items = (data.stats ?? [])
            .map((s) => ({
              code: (s.id ?? '').toUpperCase(),
              name: s.name ?? (s.id ?? '').toUpperCase(),
              count: s.count,
            }))
            .filter((i) => i.code);
          items.sort((a, b) => b.count - a.count);
          const total = items.reduce((s, i) => s + i.count, 0);
          return new Response(
            JSON.stringify({ items, total, range_days: days }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${PUBLIC_CACHE_TTL_S}`,
                ...publicCors,
              },
            },
          );
        }

        // Unified dashboard endpoint. Mirrors what GoatCounter's own
        // dashboard shows for the same window, plus rrradio-specific
        // extras (top `play:` events). One Worker call, one cache key,
        // so every device opening the sheet sees the same snapshot.
        //
        // - listening window (top stations, totals, locations) uses
        //   the request's `?days=N` like the standalone endpoints.
        if (url.pathname === '/api/public/dashboard') {
          const dashboardHeaders = {
            'Content-Type': 'application/json; charset=utf-8',
            ...publicCors,
          };
          // A read from the last five minutes answers without touching
          // GoatCounter at all.
          const freshKey = dashboardCacheKey(url.origin, days, 'fresh');
          const lastGoodKey = dashboardCacheKey(url.origin, days, 'last-good');
          const cached = await cacheGet(freshKey);
          if (cached) {
            return new Response(await cached.text(), {
              status: 200,
              headers: { ...dashboardHeaders, 'Cache-Control': `public, max-age=${PUBLIC_CACHE_TTL_S}` },
            });
          }

          const start = rangeStart(days);
          const trendDays = rangeDays(days);

          // Which parts of this read failed. A read with a failed part is
          // never cached and, when an earlier complete read exists, never
          // shown: its zeros and half-counts look like real numbers.
          const failed: string[] = [];
          const miss = (part: string) => () => {
            if (!failed.includes(part)) failed.push(part);
          };
          // The plays read stopped at its fixed limit (fetchHitsRange).
          let playsCapped = false;

          // Three concurrent GC calls. Each tolerate() makes one slow or
          // flaky upstream degrade just its card instead of blanking the
          // whole sheet.
          const [hits, tot, locationsData] = await Promise.all([
            tolerate(
              () =>
                fetchHitsRange(start, env, {
                  onPartial: miss('plays'),
                  onCapped: () => {
                    playsCapped = true;
                  },
                }),
              [] as GcHit[],
              miss('plays'),
            ),
            tolerate(
              () => gcFetch<GcTotals>(`/stats/total?start=${start}`, env),
              {} as GcTotals,
              miss('visits'),
            ),
            tolerate(
              () =>
                gcFetch<GcStatGroup>(
                  `/stats/locations?${new URLSearchParams({ start, limit: '50' })}`,
                  env,
                ),
              { stats: [], total: 0 } as GcStatGroup,
              miss('locations'),
            ),
          ]);

          // Top stations from windowed hits.
          const stationsList = pickByPrefix(hits, 'play: ', 25, days);
          const stationItems = stationsList.items.map((i) => ({
            name: i.label,
            count: i.count,
            series: i.series,
          }));
          // Honest "distinct stations played" — the worker has the full
          // matched-prefix list (capped at 500) before slicing to the
          // top 25, so we surface the true cardinality rather than the
          // display cap.
          const distinctStations = hits.filter((h) => h.path.startsWith('play: ')).length;
          // Web / iOS split of the same play events (platforms.ts). The
          // sheet's All / Web / iOS selector reads this; `top_stations`
          // stays as it was for older clients.
          const platforms = platformSplit(hits, trendDays);

          // Listener locations: pass through what GC returned for the
          // window. One country per stat, count = visits, no daily
          // series (GC's /stats/locations doesn't break out per-day and
          // the dashboard no longer asks for it).
          const locationItems = locationItemsOf(locationsData);
          const locationsTotal = locationItems.reduce((s, i) => s + i.count, 0);

          // Countries of the iOS plays alone: the same GC call, narrowed
          // to the `play-ios:` paths. The ids come from the hits above,
          // so this call follows them. Null when there are no iOS plays
          // in the window or the call failed; never an unfiltered list
          // (an empty `include_paths` would mean every path).
          const iosPathIds = nativePathIds(hits, 'ios');
          const iosLocationsData =
            iosPathIds.length === 0
              ? null
              : await tolerate<GcStatGroup | null>(
                  () =>
                    gcFetch<GcStatGroup>(
                      `/stats/locations?${new URLSearchParams({
                        start,
                        limit: '50',
                        include_paths: iosPathIds.join(','),
                      })}`,
                      env,
                    ),
                  null,
                  miss('locations_ios'),
                );
          // Rows without a two-letter country are left out: plays recorded
          // before the Worker sent the country (before 2026-11-29) come
          // back from GC as "(unknown)" and can't be corrected there.
          const iosLocationItems = iosLocationsData
            ? locationItemsOf(iosLocationsData).filter((i) => /^[A-Z]{2}$/.test(i.code))
            : null;

          // iOS downloads, all time: a D1 read of what the scheduled run
          // stored. Null until it has stored a day, or when the read
          // fails; it never makes the rest of the sheet incomplete.
          const appStore = await tolerate(() => appStoreTotals(env), null);

          const payload = {
            generated_at: new Date().toISOString(),
            range_days: days,
            days: trendDays,
            totals: {
              total: tot.total ?? 0,
              total_events: tot.total_events ?? 0,
            },
            top_stations: {
              items: stationItems,
              total: stationsList.total,
              distinct_stations: distinctStations,
            },
            locations: {
              items: locationItems,
              total: locationsTotal,
            },
            locations_ios: iosLocationItems && {
              items: iosLocationItems,
              total: iosLocationItems.reduce((s, i) => s + i.count, 0),
            },
            platforms,
            app_store: appStore,
            // True when the window holds more paths than one read can
            // fetch: the least-played stations are then missing from
            // the plays, and the totals are a little low.
            ...(playsCapped ? { plays_capped: true } : {}),
          };

          if (failed.length === 0) {
            const body = JSON.stringify(payload);
            await cachePut(freshKey, body, PUBLIC_CACHE_TTL_S);
            await cachePut(lastGoodKey, body, DASHBOARD_LAST_GOOD_TTL_S);
            return new Response(body, {
              status: 200,
              headers: { ...dashboardHeaders, 'Cache-Control': `public, max-age=${PUBLIC_CACHE_TTL_S}` },
            });
          }

          // Incomplete. The last complete read is the honest answer: its
          // `generated_at` says how old it is. Neither answer is cached,
          // so the next request tries GoatCounter again.
          console.warn('[dashboard] incomplete read:', failed.join(','));
          const lastGood = await cacheGet(lastGoodKey);
          if (lastGood) {
            return new Response(await lastGood.text(), {
              status: 200,
              headers: { ...dashboardHeaders, 'Cache-Control': 'no-store', 'X-Stats-Stale': failed.join(',') },
            });
          }
          // Nothing to fall back on: send what was read and name what is
          // missing, so the sheet can say so instead of showing zeros.
          return new Response(JSON.stringify({ ...payload, partial: failed }), {
            status: 200,
            headers: { ...dashboardHeaders, 'Cache-Control': 'no-store' },
          });
        }

        // Generic proxy with host allowlist. For broadcaster APIs that
        // return useful JSON but lack CORS (HR + BR + future ARD
        // family members). The allowlist prevents this from becoming
        // an open proxy. Caller passes the full URL as ?url=<encoded>.
        if (url.pathname === '/api/public/proxy') {
          const target = url.searchParams.get('url');
          const ALLOW = [
            /^https:\/\/www\.hr[1-4]\.de\//i,
            /^https:\/\/www\.br\.de\//i,
            /^https:\/\/api\.radioswiss(?:pop|jazz|classic)\.ch\/api\/v1\/[a-z]+\/[a-z]{2}\/playlist_(?:small|large)$/i,
            /^https:\/\/www\.antenne\.de\/api\/metadata\/now$/i,
            /^https:\/\/www\.rockantenne\.de\/api\/metadata\/now$/i,
            /^https:\/\/www\.bremen(?:eins|zwei|vier|next)\.de\/.+~ajax_ajaxType-epg\.json$/i,
            /^https:\/\/www\.sr\.de\/sr\/epg\/nowPlaying\.jsp\?welle=[a-z0-9]+$/i,
            /^https:\/\/energy\.ch\/api\/channels\/[a-z0-9-]+\/playouts$/i,
            // Live sport guides (src/nrkSport.ts, src/raiSport.ts). Both allow
            // cross-origin reads; they go through here so that opening Browse
            // does not put the listener's address in front of a broadcaster
            // they have not chosen to play.
            /^https:\/\/psapi\.nrk\.no\/epg\/sport\?date=\d{4}-\d{2}-\d{2}$/i,
            /^https:\/\/www\.raiplaysound\.it\/palinsesto\/app\/rai-radio-1\/\d{2}-\d{2}-\d{4}\.json$/i,
          ];
          if (!target || !ALLOW.some((re) => re.test(target))) {
            return jsonResponse({ error: 'host not allowed' }, 403, publicCors);
          }
          const r = await fetch(target, {
            headers: {
              'User-Agent': 'rrradio-stats/1.0 (+https://rrradio.org)',
              Accept: 'application/json',
            },
          });
          if (!r.ok) return jsonResponse({ error: 'upstream', status: r.status }, 502, publicCors);
          const body = await r.text();
          return new Response(body, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=60`,
              ...publicCors,
            },
          });
        }

        // Sportschau event channels: which game is on which channel.
        if (url.pathname === '/api/public/sportschau') {
          return await handleSportschau(req, publicCors);
        }

        // RAC1 (Catalonia): the Barça and Espanyol commentaries of the week.
        if (url.pathname === '/api/public/rac1') {
          return await handleRac1(req, publicCors);
        }

        // BBC proxy. rms.api.bbc.co.uk gates by Origin: a non-bbc.co.uk
        // origin gets 403 even though the preflight allows it. Proxy
        // here with the right origin so the browser can read the data.
        // Service slug is the path tail (e.g. "bbc_world_service").
        const bbcMatch = url.pathname.match(
          /^\/api\/public\/bbc\/(schedule|play)\/([a-z0-9_]+)(?:\/(\d{4}-\d{2}-\d{2}))?$/,
        );
        if (bbcMatch && !(bbcMatch[1] === 'play' && bbcMatch[3])) {
          const [, kind, service, date] = bbcMatch;
          // A schedule may name its day (live sport looks a few days
          // ahead); without one the BBC answers with today's.
          const upstream =
            kind === 'schedule'
              ? `https://rms.api.bbc.co.uk/v2/experience/inline/schedules/${service}${date ? `/${date}` : ''}`
              : `https://rms.api.bbc.co.uk/v2/experience/inline/play/${service}`;
          const upstreamRes = await fetch(upstream, {
            headers: {
              Origin: 'https://www.bbc.co.uk',
              Referer: 'https://www.bbc.co.uk/sounds/',
              'User-Agent': 'rrradio-stats/1.0 (+https://rrradio.org)',
              Accept: 'application/json',
            },
          });
          if (!upstreamRes.ok) {
            return jsonResponse(
              { error: 'upstream', status: upstreamRes.status },
              502,
              publicCors,
            );
          }
          const body = await upstreamRes.text();
          // Schedule changes hourly at most; a 5-minute edge cache is
          // a good polite default for both kinds.
          return new Response(body, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=${kind === 'schedule' ? 600 : 60}`,
              ...publicCors,
            },
          });
        }

        return jsonResponse({ error: 'not found' }, 404, publicCors);
      } catch (err) {
        return jsonResponse(
          { error: 'fetch failed', message: err instanceof Error ? err.message : String(err) },
          502,
          publicCors,
        );
      }
    }

    // POST admin routes. Token-guarded like the GET routes; the callers
    // are the triage/issue-close GitHub Actions (or a human with curl),
    // not the browser dashboard, so they sit outside the GET-only gate.
    const adminPost: Record<
      string,
      (req: Request, env: Env, headers: Record<string, string>) => Promise<Response>
    > = {
      '/api/admin/resolve-reports': handleResolveReports,
      '/api/admin/triage-reports': handleTriageReports,
      '/api/admin/station-contacts': handleContactsHandled,
    };
    const adminPostHandler = adminPost[url.pathname];
    if (adminPostHandler) {
      if (req.method !== 'POST') {
        return noStoreJsonResponse({ error: 'method not allowed' }, 405, cors);
      }
      const bearer = req.headers.get('Authorization');
      if (!env.ADMIN_TOKEN || bearer !== `Bearer ${env.ADMIN_TOKEN}`) {
        return noStoreJsonResponse({ error: 'unauthorized' }, 401, cors);
      }
      try {
        return await adminPostHandler(req, env, cors);
      } catch (err) {
        return noStoreJsonResponse(
          { error: 'fetch failed', message: err instanceof Error ? err.message : String(err) },
          502,
          cors,
        );
      }
    }

    if (req.method !== 'GET') {
      return jsonResponse({ error: 'method not allowed' }, 405, cors);
    }

    const auth = req.headers.get('Authorization');
    if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}`) {
      return jsonResponse({ error: 'unauthorized' }, 401, cors);
    }

    // Edge second opinion for the catalog quality loop (ADR 002): probe a
    // stream URL from Cloudflare's network. Live, never cached, never
    // throws — the answer itself carries the verdict (see src/probe.ts).
    if (url.pathname === '/api/admin/probe') {
      return handleAdminProbe(url, (body, status) => noStoreJsonResponse(body, status, cors));
    }

    // Report triage reads come from D1, not GoatCounter, and want live
    // state — handled outside the cached GC switch below.
    // Messages from station staff: D1, live, never cached.
    if (url.pathname === '/api/station-contacts') {
      try {
        return await handleAdminContactsList(url, env, cors);
      } catch (err) {
        return noStoreJsonResponse(
          { error: 'fetch failed', message: err instanceof Error ? err.message : String(err) },
          502,
          cors,
        );
      }
    }

    if (url.pathname === '/api/broken-reports') {
      try {
        return await handleAdminReportsList(url, env, cors);
      } catch (err) {
        return noStoreJsonResponse(
          { error: 'fetch failed', message: err instanceof Error ? err.message : String(err) },
          502,
          cors,
        );
      }
    }

    try {
      let data: unknown;
      switch (url.pathname) {
        case '/api/totals':
          data = await totals(days, env);
          break;
        case '/api/top-stations':
          data = pickByPrefix(await fetchAllHits(days, env), 'play: ', 20, days);
          break;
        case '/api/errors':
          data = pickByPrefix(await fetchAllHits(days, env), 'error: ', 20, days);
          break;
        case '/api/reports':
          data = pickByPrefix(await fetchAllHits(days, env), 'report-broken: ', 20, days);
          break;
        case '/api/tabs':
          data = pickByPrefix(await fetchAllHits(days, env), 'tab/', 10, days);
          break;
        case '/api/genres':
          data = pickByPrefix(await fetchAllHits(days, env), 'genre/', 10, days);
          break;
        case '/api/favorites':
          data = pickByPrefix(await fetchAllHits(days, env), 'favorite: ', 20, days);
          break;
        case '/api/locations':
          data = await fetchStatGroup('locations', days, 20, env);
          break;
        case '/api/browsers':
          data = await fetchStatGroup('browsers', days, 10, env);
          break;
        case '/api/systems':
          data = await fetchStatGroup('systems', days, 10, env);
          break;
        case '/api/debug': {
          // Returns the raw GoatCounter /stats/total response so we can
          // see exactly which field names this account/version exposes.
          const start = rangeStart(days);
          const raw = await gcFetch<unknown>(`/stats/total?start=${start}`, env);
          data = { range_days: days, raw_totals: raw };
          break;
        }
        case '/api/everything': {
          // Fetch all dashboard data in one Worker request, sequentially
          // with ~300ms gaps to stay under GoatCounter's 4 req/s limit.
          // The single fetchAllHits call backs all five prefix-filtered
          // sections (stations, favorites, errors, tabs, genres).
          //
          // Each upstream call is wrapped in tolerate() so one slow or
          // flaky GC response degrades just its card instead of blanking
          // the whole dashboard. The per-card error string surfaces to
          // the frontend in the empty list, where it can be rendered
          // alongside the working cards.
          const hits = await tolerate(() => fetchAllHits(days, env), [] as GcHit[]);
          await sleep(300);
          const tot = await tolerate(
            () => totals(days, env),
            { range_days: days, total_pageviews: 0, total_unique_visitors: 0 } as GcTotals & {
              range_days: number;
            },
          );
          await sleep(300);
          const locations = await tolerate(
            () => fetchStatGroup('locations', days, 20, env),
            emptyList(days),
          );
          await sleep(300);
          const browsers = await tolerate(
            () => fetchStatGroup('browsers', days, 10, env),
            emptyList(days),
          );
          await sleep(300);
          const systems = await tolerate(
            () => fetchStatGroup('systems', days, 10, env),
            emptyList(days),
          );
          // Compute event total from the hits buffer — /stats/total
          // doesn't break this out reliably across GC versions.
          const eventCount = hits
            .filter((h) => h.event === true)
            .reduce((s, h) => s + h.count, 0);
          data = {
            range_days: days,
            totals: {
              ...tot,
              total_events: eventCount,
            },
            stations: pickByPrefix(hits, 'play: ', 20, days),
            favorites: pickByPrefix(hits, 'favorite: ', 20, days),
            errors: pickByPrefix(hits, 'error: ', 20, days),
            reports: pickByPrefix(hits, 'report-broken: ', 20, days),
            tabs: pickByPrefix(hits, 'tab/', 10, days),
            genres: pickByPrefix(hits, 'genre/', 10, days),
            locations,
            browsers,
            systems,
          };
          break;
        }
        default:
          return jsonResponse({ error: 'not found' }, 404, cors);
      }
      return jsonResponse(data, 200, cors);
    } catch (err) {
      return jsonResponse(
        { error: 'fetch failed', message: err instanceof Error ? err.message : String(err) },
        502,
        cors,
      );
    }
  },

  /** Cron (wrangler.toml [triggers], hourly): store the App Store
   *  download counts that are missing; once a day, delete report rows
   *  past their retention. */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (new Date(controller.scheduledTime).getUTCHours() === REPORT_PURGE_UTC_HOUR) {
      ctx.waitUntil(
        purgeExpiredReports(env)
          .then((r) => {
            if (r.resolved + r.old > 0) console.log('[report-retention]', JSON.stringify(r));
          })
          .catch((err) => console.error('[report-retention]', err instanceof Error ? err.message : String(err))),
      );
      ctx.waitUntil(
        purgeExpiredContacts(env)
          .then((r) => {
            if (r.handled + r.old > 0) console.log('[contact-retention]', JSON.stringify(r));
          })
          .catch((err) => console.error('[contact-retention]', err instanceof Error ? err.message : String(err))),
      );
    }
    ctx.waitUntil(
      syncAppStoreDownloads(env)
        .then((r) => {
          if (r && r.stored + r.skipped > 0) console.log('[app-store]', JSON.stringify(r));
        })
        .catch((err) => console.error('[app-store]', err instanceof Error ? err.message : String(err))),
    );
  },
};
