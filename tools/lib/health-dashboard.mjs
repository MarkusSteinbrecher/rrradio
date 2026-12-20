/**
 * Builds `dashboard.json` — the compact, public read of the catalog quality
 * loop that the /catalog-health page renders (docs/station-health.md,
 * "Public dashboard").
 *
 * Why a separate artifact: the health record is 17 MB and keyed for churn
 * control, the catalog another 17 MB. A browser page needs one row per
 * published station with the handful of facts a reader cares about — name,
 * country, tier, whether the stream plays, how now-playing arrives, the
 * logo state, the homepage state, and how long a failure has lasted. Rows
 * are arrays under a `cols` header so 31k of them stay small on the wire
 * (no favicon URLs — they alone were 1.8 MB; the logo column carries the
 * verdict, the station page carries the image).
 *
 * Pure: takes already-parsed inputs, returns the artifact object. The CLI
 * in tools/build-health-dashboard.mjs does the file I/O.
 */

import { pendingCandidates } from './logo-fill-queue.mjs';

export const DASHBOARD_VERSION = 1;

/** Column order of every row in `rows`. Append-only once shipped — the
 *  page reads by name via this header, so reordering is safe, but removing
 *  a column breaks older pages still cached by a browser. */
export const COLS = Object.freeze([
  'id',
  'name',
  'cc',
  'tier',
  'status',
  'stream',
  'streamDetail',
  'streamSince',
  'streakDays',
  'streakClass',
  'checked',
  'np',
  'logo',
  'logoDetail',
  'home',
  'plays',
  'program',
]);

const CURATED_STATUS = new Set(['working', 'icy-only']);

/** Radio Browser names arrive with leading tabs and doubled spaces; a
 *  sorted public table can't have that. */
export function cleanName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Probe tier. The plan is authoritative (it also knows about highlights);
 * without a plan the status/featured rule from plan-probe is reproduced.
 * @param {{id: string, status?: string, featured?: boolean}} station
 * @param {Record<string, string> | undefined} planTiers
 * @returns {'curated' | 'long-tail'}
 */
export function tierOf(station, planTiers) {
  const planned = planTiers?.[station.id];
  if (planned === 'curated' || planned === 'long-tail') return planned;
  return CURATED_STATUS.has(station.status ?? '') || station.featured === true
    ? 'curated'
    : 'long-tail';
}

/**
 * How now-playing metadata reaches the player, folded from the three
 * metadata facets into one public-facing word.
 *   api    — a broadcaster fetcher / metadata endpoint answers
 *   icy    — the stream carries inline ICY titles
 *   silent — ICY is advertised but no title arrived
 *   hls    — HLS stream, titles come via the manifest
 *   none   — no metadata source at all
 *   ''     — not observed yet
 * @param {Record<string, {v: string}>} facets
 */
export function nowPlayingKind(facets) {
  if (facets.fetcher?.v === 'ok' || facets.metadata?.v === 'ok') return 'api';
  const icy = facets.icy?.v;
  if (icy === 'ok') return 'icy';
  if (icy === 'warn') return 'silent';
  if (icy === 'na') return 'hls';
  if (icy === 'bad') return 'none';
  return '';
}

/**
 * One dashboard row (array in COLS order) for a published station.
 * @param {object} station catalog entry from stations.json
 * @param {Record<string, {v: string, since?: string, d?: string}>} facets
 * @param {{o: string, c: string | null, n: number, last: string} | undefined} streak stream streak
 * @param {'curated' | 'long-tail'} tier
 * @param {number} [plays] plays in the stats window (0 when none or unknown)
 */
export function buildRow(station, facets, streak, tier, plays = 0) {
  const stream = facets.stream;
  const failing = streak?.o === 'bad';
  return [
    station.id,
    cleanName(station.name) || station.id,
    (station.country ?? '').toUpperCase(),
    tier,
    station.status ?? '',
    stream?.v ?? '',
    stream?.d ?? '',
    stream?.since ?? '',
    failing ? streak.n : 0,
    failing ? (streak.c ?? '') : '',
    streak?.last ?? '',
    nowPlayingKind(facets),
    facets.logo?.v ?? '',
    facets.logo?.d ?? '',
    facets.homepage?.v ?? '',
    plays,
    facets.program?.v ?? '',
  ];
}

/**
 * Metrics history, one point per UTC day (the last derive of the day wins —
 * a manual dispatch on top of the cron would otherwise show as two points),
 * trimmed to `days` and to the fields the page plots.
 * @param {object[]} history metrics-history rows, oldest first
 * @param {number} days
 */
export function compactHistory(history, days = 90) {
  const byDay = new Map();
  for (const m of history) {
    if (!m || typeof m.at !== 'string') continue;
    byDay.set(m.at.slice(0, 10), m);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(-days)
    .map(([day, m]) => ({
      day,
      published: m.published ?? null,
      availability: m.availability ?? null,
      freshness: m.freshness ?? null,
      ok: m.stream?.ok ?? null,
      warn: m.stream?.warn ?? null,
      bad: m.stream?.bad ?? null,
      hard: m.stream?.hard ?? null,
      soft: m.stream?.soft ?? null,
      hotBad: m.hotSet?.bad ?? null,
      logoOk: m.logo?.ok ?? null,
      logoWarn: m.logo?.warn ?? null,
      logoBad: m.logo?.bad ?? null,
      hotSize: m.hotSet?.size ?? null,
      hotLogoOk: m.hotSet?.logoOk ?? null,
    }));
}

const ACTION_KEYS = Object.freeze({
  unpublish: 'retired',
  republish: 'recovered',
  'swap-url': 'urlSwapped',
  'clear-logo': 'logoCleared',
  'upgrade-logo': 'logoUpgraded',
  'fill-logo': 'logoFilled',
  // A weak logo swapped for a better one counts with the fills.
  'replace-logo': 'logoFilled',
});

/**
 * What the catalog-actions loop did, one point per day: automatic actions
 * by kind, proposals routed to human review, and whether the circuit
 * breaker held the run. Reads the audit files on health-data/actions/.
 * @param {object[]} files parsed actions/<day>.json, any order
 * @param {number} days
 */
export function summariseActions(files, days = 30) {
  const byDay = new Map();
  for (const f of files) {
    if (!f || typeof f.day !== 'string') continue;
    const point = { day: f.day, retired: 0, recovered: 0, urlSwapped: 0, logoCleared: 0, logoUpgraded: 0, logoFilled: 0, review: 0, held: Boolean(f.circuitBreaker) };
    for (const a of Array.isArray(f.actions) ? f.actions : []) {
      if (!a?.auto) point.review += 1;
      else if (ACTION_KEYS[a.action]) point[ACTION_KEYS[a.action]] += 1;
    }
    byDay.set(f.day, point);
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).slice(-days);
}

/**
 * Did the logos the loop added hold up? Reads the fill-logo actions of the
 * audit window against today's catalog and health record:
 *   proposed — automatic fills decided in the window
 *   landed   — of those, the catalog now carries exactly that URL (the PR merged)
 *   graded   — of those, the probe has looked at the logo since
 *   ok       — of those, the probe grades it ok
 * `survival` = ok / graded, null until something was graded. This is the
 * number that says whether the loop adds logos or adds churn.
 *   pending / oldestPending — candidates the judging session has not looked
 *   at yet, and since when: a queue that only grows means the session died.
 *
 * @param {object[]} files parsed actions/<day>.json
 * @param {object[]} catalog published stations
 * @param {{stations?: Record<string, {logo?: {v: string, d?: string}}>}} record
 * @param {{candidates?: object, verdicts?: object}} [queue] health-data/logo-fill/
 */
export function summariseLogoFills(files, catalog, record, queue = {}) {
  const favicon = new Map((catalog ?? []).filter((s) => s?.id).map((s) => [s.id, s.favicon ?? null]));
  const latest = new Map();
  for (const f of [...(files ?? [])].sort((a, b) => String(a?.day).localeCompare(String(b?.day)))) {
    for (const a of Array.isArray(f?.actions) ? f.actions : []) {
      if (a?.auto && (a.action === 'fill-logo' || a.action === 'replace-logo') && a.id && a.newFavicon) {
        latest.set(a.id, { url: a.newFavicon, was: a.action === 'replace-logo' ? a.streak?.d ?? null : 'missing' });
      }
    }
  }
  const waiting = pendingCandidates(queue.candidates ?? {}, queue.verdicts ?? {});
  const out = { proposed: latest.size, landed: 0, graded: 0, ok: 0, survival: null, pending: waiting.length, oldestPending: waiting[0]?.day ?? null };
  for (const [id, { url, was }] of latest) {
    if (favicon.get(id) !== url) continue;
    out.landed += 1;
    const logo = record?.stations?.[id]?.logo;
    // Still the verdict of the logo before it: not probed since the fill.
    if (!logo?.v || logo.d === 'missing' || logo.d === was) continue;
    out.graded += 1;
    if (logo.v === 'ok') out.ok += 1;
  }
  if (out.graded > 0) out.survival = Number((out.ok / out.graded).toFixed(4));
  return out;
}

/** Column order of every row in the station details file. Append-only. */
export const DETAIL_COLS = Object.freeze(['logo', 'home', 'stream', 'codec', 'bitrate']);

/**
 * What the page shows about a station beyond its health: logo, website,
 * stream address, format. A file of its own (dashboard-stations.json): the
 * addresses are several MB, and the page loads them after it has drawn.
 * A plain-http logo is left out, since the https page could not show it.
 * @param {object[]} catalog published stations
 * @returns {{cols: string[], stations: Record<string, (string | number)[]>}}
 */
export function buildStationDetails(catalog) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const stations = {};
  for (const s of [...catalog].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!s?.id) continue;
    const logo = str(s.favicon);
    stations[s.id] = [
      /^http:/i.test(logo) ? '' : logo,
      str(s.homepage),
      str(s.streamUrl),
      str(s.codec),
      Number(s.bitrate) > 0 ? Number(s.bitrate) : 0,
    ];
  }
  return { cols: [...DETAIL_COLS], stations };
}

/** One station per line, so the daily commit on health-data diffs per station. */
export function serialiseStationDetails(details) {
  const lines = Object.entries(details.stations).map(([id, row]) => `  ${JSON.stringify(id)}: ${JSON.stringify(row)}`);
  return `{\n "cols": ${JSON.stringify(details.cols)},\n "stations": {\n${lines.join(',\n')}\n }\n}\n`;
}

const playKey = (name) => cleanName(name).toLowerCase();

/**
 * Join the stats Worker's plays (keyed by station name — it knows nothing
 * else) onto catalog ids. A name shared by several catalog entries splits
 * its plays evenly between them (first ids get the remainder): we cannot
 * tell which one was played, and crediting each in full would count the
 * same plays twice in every total. Names that match nothing (stations
 * people added themselves, or ones since retired) are counted in `unmatched`.
 *
 * @param {object[]} catalog published stations
 * @param {{range_days?: number, total?: number, generated_at?: string, capped?: boolean,
 *          stations?: {name: string, count: number, countries?: {code: string, count: number}[]}[],
 *          locations?: {code: string, count: number}[] | null} | null} payload
 *          GET /api/public/station-plays
 * @returns {{byId: Record<string, number>, summary: object | null}}
 */
export function joinPlays(catalog, payload) {
  if (!payload || !Array.isArray(payload.stations)) return { byId: {}, summary: null };
  const idsByName = new Map();
  for (const s of catalog) {
    const key = playKey(s?.name);
    if (!key || !s.id) continue;
    if (!idsByName.has(key)) idsByName.set(key, []);
    idsByName.get(key).push(s.id);
  }
  const byId = {};
  const listeners = {};
  let total = 0;
  let matched = 0;
  for (const item of payload.stations) {
    const count = Number(item?.count) || 0;
    if (count <= 0) continue;
    total += count;
    const ids = idsByName.get(playKey(item.name));
    if (!ids) continue;
    matched += count;
    const countries = Array.isArray(item.countries)
      ? item.countries.filter((c) => /^[A-Z]{2}$/.test(c?.code ?? '') && c.count > 0).map((c) => [c.code, c.count])
      : [];
    const share = Math.floor(count / ids.length);
    ids.forEach((id, i) => {
      const part = share + (i < count % ids.length ? 1 : 0);
      if (part > 0) byId[id] = (byId[id] ?? 0) + part;
      // Listener countries are only shown where the plays are one station's.
      if (countries.length && ids.length === 1) listeners[id] = countries;
    });
  }
  return {
    byId,
    summary: {
      days: payload.range_days ?? 30,
      at: payload.generated_at ?? null,
      total: Math.max(total, Number(payload.total) || 0),
      matched,
      unmatched: Math.max(total, Number(payload.total) || 0) - matched,
      capped: Boolean(payload.capped),
      // Site-wide listener countries (visits and plays), busiest first.
      countries: Array.isArray(payload.locations)
        ? payload.locations.filter((c) => /^[A-Z]{2}$/.test(c?.code ?? '') && c.count > 0).map((c) => [c.code, c.count])
        : [],
      // Listener countries of the most-played stations, by catalog id.
      listeners,
    },
  };
}

/**
 * @param {object} input
 * @param {object[]} input.catalog published stations (stations.json)
 * @param {{runs?: object, stations?: object}} input.record health record
 * @param {Record<string, {stream?: object}>} [input.streaks]
 * @param {{tiers?: Record<string, string>}} [input.plan]
 * @param {object | null} [input.metrics] latest metrics.json
 * @param {object[]} [input.history] metrics-history rows
 * @param {object[]} [input.actions] parsed health-data/actions/<day>.json files
 * @param {{candidates?: object, verdicts?: object}} [input.fillQueue] health-data/logo-fill/ queue files
 * @param {object | null} [input.plays] GET /api/public/station-plays; null = no play data in this build
 * @param {string} [input.now] ISO timestamp for generatedAt
 */
export function buildDashboard({ catalog, record, streaks = {}, plan = {}, metrics = null, history = [], actions = [], fillQueue = {}, plays = null, now }) {
  const stations = record?.stations ?? {};
  const joined = joinPlays(catalog, plays);
  const rows = [];
  let curated = 0;
  const countries = new Set();
  for (const s of [...catalog].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!s?.id) continue;
    const tier = tierOf(s, plan.tiers);
    if (tier === 'curated') curated += 1;
    if (s.country) countries.add(String(s.country).toUpperCase());
    rows.push(buildRow(s, stations[s.id] ?? {}, streaks[s.id]?.stream, tier, joined.byId[s.id] ?? 0));
  }
  const runs = {};
  for (const [facet, meta] of Object.entries(record?.runs ?? {})) {
    if (meta?.lastRun) runs[facet] = meta.lastRun;
  }
  return {
    version: DASHBOARD_VERSION,
    generatedAt: now ?? new Date().toISOString(),
    counts: {
      published: rows.length,
      curated,
      longTail: rows.length - curated,
      countries: countries.size,
    },
    runs,
    metrics,
    history: compactHistory(history),
    automation: summariseActions(actions),
    logoFill: summariseLogoFills(actions, catalog, record, fillQueue),
    plays: joined.summary,
    cols: [...COLS],
    rows,
  };
}

/** One row per line so the daily commit on health-data diffs per station. */
export function serialiseDashboard(dashboard) {
  const { rows, ...head } = dashboard;
  const headJson = JSON.stringify(head, null, 1);
  // Drop the closing brace, then append rows as a line-per-row array.
  const open = headJson.replace(/\n}$/, '');
  const body = rows.map((r) => JSON.stringify(r)).join(',\n');
  return `${open},\n "rows": [\n${body}\n ]\n}\n`;
}
