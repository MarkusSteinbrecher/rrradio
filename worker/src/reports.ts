/**
 * Broken-station report pipeline (issue #507, P1).
 *
 * Reports land in the D1 `broken_reports` table; the row id doubles as
 * the anonymous receipt token the client polls with. The GoatCounter
 * event the old endpoint emitted is kept (best-effort) so the existing
 * admin dashboard keeps working, but D1 is the primary record.
 *
 *   POST /api/public/report-broken   — ingest, returns { ok, reportId }
 *   GET  /api/public/report-status   — receipt polling (?ids=a,b,c)
 *   POST /api/admin/resolve-reports  — mark reports resolved (Bearer ADMIN_TOKEN)
 *   GET  /api/broken-reports         — recent rows for triage (Bearer ADMIN_TOKEN)
 *
 * Lifecycle: received → confirmed (P2 prober / report threshold)
 * → resolved (fixed | removed | not-reproducible). P1 ships ingest,
 * polling, and resolve; nothing here moves rows to `confirmed` yet.
 */

import type { Env } from './env';
import { noStoreJsonResponse } from './respond';

export const CATEGORIES = [
  'no-audio',
  'interruptions',
  'wrong-station',
  'wrong-logo',
  'wrong-info',
  'other',
] as const;

export const RESOLUTIONS = ['fixed', 'removed', 'not-reproducible'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

const REPORT_STATUSES = ['received', 'confirmed', 'resolved'] as const;

const COMMENT_MAX = 500;
/** Per-IP ingest cap. Generous for a human (you'd have to report 20
 *  stations in a day) but stops scripted flooding. */
const RATE_LIMIT_PER_DAY = 20;
const STATUS_IDS_MAX = 50;
/** Rows one report may hold: the first plus its follow-ups. */
const FAMILY_ROWS_MAX = 10;
const RESOLVE_IDS_MAX = 100;

/**
 * Statements as named constants so the test suite's fake D1 dispatches
 * on statement identity instead of parsing SQL. Receipt ids never go
 * through string interpolation — always bound parameters.
 */
export const SQL = {
  insertReport:
    "INSERT INTO broken_reports (id, station_id, station_name, stream_host, category, comment, platform, app_version, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?)",
  insertFollowUp:
    "INSERT INTO broken_reports (id, station_id, station_name, stream_host, category, comment, platform, app_version, reason, status, created_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)",
  /** A report's rows: the first one and every follow-up on it. */
  selectFamily:
    'SELECT id, station_id, parent_id, status, resolution, resolved_at FROM broken_reports WHERE id = ? OR parent_id = ?',
  upsertRate:
    'INSERT INTO report_rate (ip_hash, day, count) VALUES (?, ?, 1) ON CONFLICT (ip_hash, day) DO UPDATE SET count = count + 1 RETURNING count',
  purgeRate: 'DELETE FROM report_rate WHERE day < ?',
  /** Retention (#826): a resolved report goes RESOLVED_RETENTION_DAYS
   *  after it was resolved, any report REPORT_RETENTION_DAYS after it
   *  was sent. */
  purgeResolvedReports:
    "DELETE FROM broken_reports WHERE status = 'resolved' AND resolved_at IS NOT NULL AND resolved_at < ?",
  purgeOldReports: 'DELETE FROM broken_reports WHERE created_at < ?',
  resolveById:
    "UPDATE broken_reports SET status = 'resolved', resolution = ?, resolved_at = ?, github_issue = COALESCE(?, github_issue) WHERE id = ? AND status != 'resolved'",
  resolveByStation:
    "UPDATE broken_reports SET status = 'resolved', resolution = ?, resolved_at = ?, github_issue = COALESCE(?, github_issue) WHERE station_id = ? AND status != 'resolved'",
  resolveByStationCategory:
    "UPDATE broken_reports SET status = 'resolved', resolution = ?, resolved_at = ?, github_issue = COALESCE(?, github_issue) WHERE station_id = ? AND category = ? AND status != 'resolved'",
  resolveByIssue:
    "UPDATE broken_reports SET status = 'resolved', resolution = ?, resolved_at = ?, github_issue = COALESCE(?, github_issue) WHERE github_issue = ? AND status != 'resolved'",
  confirmByStationCategory:
    "UPDATE broken_reports SET status = 'confirmed' WHERE station_id = ? AND category = ? AND status = 'received'",
  linkByStation:
    "UPDATE broken_reports SET github_issue = ? WHERE station_id = ? AND status != 'resolved'",
  selectRecent:
    'SELECT id, station_id, station_name, stream_host, category, comment, platform, app_version, reason, status, resolution, created_at, resolved_at, github_issue, parent_id FROM broken_reports ORDER BY created_at DESC LIMIT ?',
  selectRecentByStatus:
    'SELECT id, station_id, station_name, stream_host, category, comment, platform, app_version, reason, status, resolution, created_at, resolved_at, github_issue, parent_id FROM broken_reports WHERE status = ? ORDER BY created_at DESC LIMIT ?',
} as const;

interface StatusRow {
  id: string;
  status: string;
  resolution: string | null;
  resolved_at: string | null;
}

interface FamilyRow extends StatusRow {
  station_id: string;
  parent_id: string | null;
}

interface ReportRow extends StatusRow {
  parent_id: string | null;
  station_id: string;
  station_name: string;
  stream_host: string;
  category: string;
  comment: string;
  platform: string;
  app_version: string;
  reason: string;
  created_at: string;
  github_issue: number | null;
}

export function cleanField(value: unknown, max = 120): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanHost(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    return new URL(value).host.slice(0, 120);
  } catch {
    return cleanField(value, 120);
  }
}

function cleanReportedHost(data: Record<string, unknown>): string {
  const host = cleanToken(data.streamHost, '', 120);
  if (host) return host;
  // Backward compatibility for older clients. New clients send only
  // streamHost so query strings never reach this Worker.
  return cleanHost(data.streamUrl);
}

export function cleanToken(value: unknown, fallback: string, max = 40): string {
  const cleaned = cleanField(value, max).replace(/[^a-z0-9._:-]/gi, '-');
  return cleaned || fallback;
}

/** User-authored free text. Newlines survive; other control characters
 *  are stripped, runs of spaces collapse, length capped. Stored as
 *  plain text — anything rendering it (GitHub issue bodies in P2)
 *  escapes at the output edge. */
function cleanComment(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, COMMENT_MAX);
}

function parseCategory(value: unknown): string {
  // No category at all is the web app before October 2026 (#823): one
  // "Report broken station" button, pressed when the station would not
  // play. Copies of those builds still run from caches, so their reports
  // count as `no-audio`, which triage can probe. A value this Worker
  // does not know (a newer client) stays `unspecified`.
  const raw = cleanToken(value, '', 24);
  if (!raw) return 'no-audio';
  return (CATEGORIES as readonly string[]).includes(raw) ? raw : 'unspecified';
}

const RECEIPT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseReceiptIds(raw: string, max: number): string[] {
  const ids = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => RECEIPT_RE.test(s));
  return [...new Set(ids)].slice(0, max);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The caller's country as Cloudflare read it from the IP at the edge
 *  (`CF-IPCountry`): two letters, or null. "XX" (unrecognised) and "T1"
 *  (Tor exit) are unknown, not countries. */
export function edgeCountry(req: Request): string | null {
  const country = (req.headers.get('CF-IPCountry') || '').toUpperCase();
  return /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : null;
}

export interface GoatCounterEvent {
  path: string;
  title: string;
}

/** GoatCounter drops a hit whose User-Agent looks like a bot (a URL in
 *  it is enough), with a normal 200 and no warning (#856). This one
 *  passes its rules: a space, a slash, no link, no "bot". */
const GC_COUNT_USER_AGENT = 'rrradio-stats/1.0 (rrradio.org stats worker)';

/**
 * Record events in GoatCounter from the Worker.
 *
 * Goes through the authenticated `POST /api/v0/count`, which is made
 * for server-side counting. GoatCounter counts a path once per session,
 * and every hit from here would otherwise share one (same sender, same
 * few Cloudflare addresses), so two listeners playing one station would
 * count as one. Each call therefore gets a random session of its own:
 * nothing derived from the listener leaves the Worker.
 *
 * `location` is the listener's country (`edgeCountry`), so native
 * plays show up under listener locations like web plays do. It is not
 * sent on the `/count` fallback below, which has no field for it.
 *
 * A token without the "record pageviews" permission answers 401/403.
 * The events then go to the public `/count` endpoint instead, where
 * they are counted but can collapse as described above.
 */
export async function recordGoatCounterEvents(
  events: GoatCounterEvent[],
  env: Env,
  location: string | null = null,
): Promise<void> {
  if (events.length === 0) return;
  const session = crypto.randomUUID();
  const res = await fetch(`https://${env.GOATCOUNTER_SITE}/api/v0/count`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GOATCOUNTER_TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      hits: events.map((e) => ({
        path: e.path,
        title: e.title,
        event: true,
        session,
        // Country only. Without it GoatCounter has nothing to place the
        // hit by: the listener's IP never leaves the Worker.
        ...(location ? { location } : {}),
      })),
    }),
  });
  if (res.ok) return;
  if (res.status !== 401 && res.status !== 403) {
    throw new Error(`goatcounter api count failed: ${res.status}`);
  }
  console.warn(`[gc-count] api count refused (${res.status}); using /count`);
  for (const event of events) {
    const params = new URLSearchParams({ p: event.path, t: event.title, e: '1' });
    const pixel = await fetch(`https://${env.GOATCOUNTER_SITE}/count?${params}`, {
      headers: { 'User-Agent': GC_COUNT_USER_AGENT, Accept: 'image/gif,*/*' },
    });
    if (!pixel.ok) {
      throw new Error(`goatcounter count failed: ${pixel.status}`);
    }
  }
}

export function recordGoatCounterEvent(path: string, title: string, env: Env): Promise<void> {
  return recordGoatCounterEvents([{ path, title }], env);
}

/** How long a report row, with the comment its sender typed, is kept
 *  (#826). The apps forget a receipt 90 days after sending and 7 days
 *  after its resolution was seen, and a missing row reads as expired, so
 *  neither window takes anything a client still shows. */
export const RESOLVED_RETENTION_DAYS = 90;
export const REPORT_RETENTION_DAYS = 365;

/** Delete report rows past their retention. Returns how many went. */
export async function purgeExpiredReports(
  env: Env,
  now = Date.now(),
): Promise<{ resolved: number; old: number }> {
  const before = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const resolved = await env.DB.prepare(SQL.purgeResolvedReports)
    .bind(before(RESOLVED_RETENTION_DAYS))
    .run();
  const old = await env.DB.prepare(SQL.purgeOldReports).bind(before(REPORT_RETENTION_DAYS)).run();
  return { resolved: resolved.meta.changes ?? 0, old: old.meta.changes ?? 0 };
}

/** True when this IP already spent its daily budget. Fail-open: a D1
 *  hiccup must not block a legitimate request. The hash is salted with
 *  the day + a server secret so the stored key is neither reversible
 *  nor linkable across days. `scope` keeps budgets apart in the shared
 *  table (reports keep the unprefixed key they always had). */
export async function isRateLimited(
  req: Request,
  env: Env,
  limit = RATE_LIMIT_PER_DAY,
  scope = '',
): Promise<boolean> {
  const ip = req.headers.get('CF-Connecting-IP') ?? '';
  if (!ip) return false;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const ipHash = await sha256Hex(`${scope}${day}:${ip}:${env.ADMIN_TOKEN}`);
    const row = await env.DB.prepare(SQL.upsertRate)
      .bind(ipHash, day)
      .first<{ count: number }>();
    await env.DB.prepare(SQL.purgeRate).bind(day).run();
    return (row?.count ?? 0) > limit;
  } catch (err) {
    console.error('[report-rate]', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export async function handleReportBroken(
  req: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 4096) {
    return noStoreJsonResponse({ error: 'payload too large' }, 413, headers);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return noStoreJsonResponse({ error: 'invalid json' }, 400, headers);
  }
  const data = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const stationId = cleanToken(data.stationId, '');
  if (!stationId) {
    return noStoreJsonResponse({ error: 'stationId required' }, 400, headers);
  }

  if (await isRateLimited(req, env)) {
    return noStoreJsonResponse({ error: 'rate limited' }, 429, headers);
  }

  const stationName = cleanField(data.stationName, 90) || stationId;
  const streamHost = cleanReportedHost(data);
  const platform = cleanToken(data.platform, 'unknown', 24);
  const appVersion = cleanField(data.appVersion, 48);
  const reason = cleanField(data.reason, 160);
  const source = cleanToken(data.source, 'manual', 24);
  const category = parseCategory(data.category);
  const comment = cleanComment(data.comment);

  // A client that already holds an open report for this station sends
  // its receipt id: the new category and comment are added to that
  // report instead of starting a second one.
  const parentId = await openParentFor(data.reportId, stationId, env);
  if (parentId) {
    if (parentId.rows >= FAMILY_ROWS_MAX) {
      return noStoreJsonResponse({ error: 'too many updates' }, 409, headers);
    }
    try {
      await env.DB.prepare(SQL.insertFollowUp)
        .bind(
          crypto.randomUUID(),
          stationId,
          stationName,
          streamHost,
          category,
          comment,
          platform,
          appVersion,
          reason,
          new Date().toISOString(),
          parentId.id,
        )
        .run();
    } catch (err) {
      // No analytics fallback here: a follow-up that is not stored
      // must not look sent, the client would drop the user's words.
      console.error('[report-follow-up]', err instanceof Error ? err.message : String(err));
      return noStoreJsonResponse({ error: 'store failed' }, 502, headers);
    }
    // Not a new report, so no GoatCounter event: the dashboard counts
    // reports per station, and this one is already counted.
    return noStoreJsonResponse({ ok: true, reportId: parentId.id, followUp: true }, 202, headers);
  }

  // D1 is the primary record; the receipt only exists if the row does.
  let reportId: string | null = crypto.randomUUID();
  try {
    await env.DB.prepare(SQL.insertReport)
      .bind(
        reportId,
        stationId,
        stationName,
        streamHost,
        category,
        comment,
        platform,
        appVersion,
        reason,
        new Date().toISOString(),
      )
      .run();
  } catch (err) {
    console.error('[report-insert]', err instanceof Error ? err.message : String(err));
    reportId = null;
  }

  // Keep the GoatCounter event so the existing admin dashboard's
  // reports card keeps working. Best-effort: the comment never goes to
  // GC (user-authored text stays in D1), and a GC failure doesn't fail
  // the report as long as the D1 row landed.
  const title = [
    `station=${stationId}`,
    streamHost ? `host=${streamHost}` : '',
    `platform=${platform}`,
    appVersion ? `app=${appVersion}` : '',
    `category=${category}`,
    reason ? `reason=${reason}` : '',
    `source=${source}`,
  ]
    .filter(Boolean)
    .join(' · ');
  let gcOk = true;
  try {
    await recordGoatCounterEvent(`report-broken: ${stationName}`, title, env);
  } catch (err) {
    gcOk = false;
    console.error('[report-gc]', err instanceof Error ? err.message : String(err));
  }

  if (!reportId && !gcOk) {
    // Both stores failed — don't pretend the report landed.
    return noStoreJsonResponse({ error: 'store failed' }, 502, headers);
  }
  return noStoreJsonResponse(reportId ? { ok: true, reportId } : { ok: true }, 202, headers);
}

/** The report a follow-up may be added to: `rawId` must be the id of a
 *  report's first row, for the same station, with at least one row not
 *  resolved yet. Anything else (unknown, malformed, another station, a
 *  closed report, D1 down) returns null and the request is stored as a
 *  new report, which is what a client without the feature sends. */
async function openParentFor(
  rawId: unknown,
  stationId: string,
  env: Env,
): Promise<{ id: string; rows: number } | null> {
  if (typeof rawId !== 'string') return null;
  const id = rawId.trim().toLowerCase();
  if (!RECEIPT_RE.test(id)) return null;
  try {
    const { results } = await env.DB.prepare(SQL.selectFamily).bind(id, id).all<FamilyRow>();
    const rows = results ?? [];
    const first = rows.find((row) => row.id === id);
    if (!first || first.parent_id || first.station_id !== stationId) return null;
    if (rows.every((row) => row.status === 'resolved')) return null;
    return { id, rows: rows.length };
  } catch (err) {
    console.error('[report-parent]', err instanceof Error ? err.message : String(err));
    return null;
  }
}

const RESOLUTION_RANK = ['fixed', 'removed', 'not-reproducible'];

/** One status for a report and its follow-ups. Open while any row is
 *  open (`confirmed` if one of the open rows is); once every row is
 *  resolved, the best outcome wins (fixed, then removed, then
 *  not-reproducible) with the latest resolution time. */
export function familyStatus(
  rows: StatusRow[],
): { status: string; resolution?: string; resolvedAt?: string } {
  const open = rows.filter((row) => row.status !== 'resolved');
  if (open.length > 0) {
    return { status: open.some((row) => row.status === 'confirmed') ? 'confirmed' : 'received' };
  }
  const rank = (value: string | null): number => {
    const index = RESOLUTION_RANK.indexOf(value ?? '');
    return index < 0 ? RESOLUTION_RANK.length : index;
  };
  const resolution = rows.map((row) => row.resolution).sort((a, b) => rank(a) - rank(b))[0];
  const resolvedAt = rows
    .map((row) => row.resolved_at ?? '')
    .sort()
    .at(-1);
  return {
    status: 'resolved',
    ...(resolution ? { resolution } : {}),
    ...(resolvedAt ? { resolvedAt } : {}),
  };
}

/** GET /api/public/report-status?ids=a,b,c — anonymous receipt polling.
 *  Unknown ids are omitted (client treats as expired). no-store: a
 *  resolution must be visible on the next poll, and receipts are
 *  per-reporter anyway. */
export async function handleReportStatus(
  url: URL,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const ids = parseReceiptIds(url.searchParams.get('ids') ?? '', STATUS_IDS_MAX);
  if (ids.length === 0) {
    return noStoreJsonResponse({ reports: [] }, 200, headers);
  }
  const results = await env.DB.batch<FamilyRow>(
    ids.map((id) => env.DB.prepare(SQL.selectFamily).bind(id, id)),
  );
  // One answer per asked id, covering the report and its follow-ups.
  // An id nobody stored (no row carries it) is omitted.
  const reports = ids.flatMap((id, index) => {
    const rows = results[index]?.results ?? [];
    if (!rows.some((row) => row.id === id)) return [];
    return [{ id, ...familyStatus(rows) }];
  });
  return noStoreJsonResponse({ reports }, 200, headers);
}

/** POST /api/admin/resolve-reports — mark reports resolved. Selectors
 *  (reportIds, stationId [+ category], githubIssue) are OR-combined;
 *  at least one is required. Already-resolved rows are never touched,
 *  so overlapping selectors don't double-count. Called by the
 *  issue-close GitHub Action and by hand. */
export async function handleResolveReports(
  req: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 16384) {
    return noStoreJsonResponse({ error: 'payload too large' }, 413, headers);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return noStoreJsonResponse({ error: 'invalid json' }, 400, headers);
  }
  const data = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};

  const resolution = cleanToken(data.resolution, '', 24);
  if (!(RESOLUTIONS as readonly string[]).includes(resolution)) {
    return noStoreJsonResponse(
      { error: `resolution must be one of: ${RESOLUTIONS.join(', ')}` },
      400,
      headers,
    );
  }

  const reportIds = Array.isArray(data.reportIds)
    ? parseReceiptIds(data.reportIds.filter((v) => typeof v === 'string').join(','), RESOLVE_IDS_MAX)
    : [];
  const stationId = cleanToken(data.stationId, '');
  const category = cleanToken(data.category, '', 24);
  const githubIssue =
    typeof data.githubIssue === 'number' && Number.isInteger(data.githubIssue) && data.githubIssue > 0
      ? data.githubIssue
      : null;

  if (reportIds.length === 0 && !stationId && !githubIssue) {
    return noStoreJsonResponse(
      { error: 'at least one of reportIds, stationId, githubIssue required' },
      400,
      headers,
    );
  }

  const resolvedAt = new Date().toISOString();
  const stmts: D1PreparedStatement[] = reportIds.map((id) =>
    env.DB.prepare(SQL.resolveById).bind(resolution, resolvedAt, githubIssue, id),
  );
  if (stationId && category) {
    stmts.push(
      env.DB.prepare(SQL.resolveByStationCategory).bind(
        resolution,
        resolvedAt,
        githubIssue,
        stationId,
        category,
      ),
    );
  } else if (stationId) {
    stmts.push(env.DB.prepare(SQL.resolveByStation).bind(resolution, resolvedAt, githubIssue, stationId));
  }
  if (githubIssue) {
    stmts.push(env.DB.prepare(SQL.resolveByIssue).bind(resolution, resolvedAt, githubIssue, githubIssue));
  }

  const results = await env.DB.batch(stmts);
  const resolved = results.reduce((sum, r) => sum + (r.meta?.changes ?? 0), 0);
  return noStoreJsonResponse({ ok: true, resolved }, 200, headers);
}

/** POST /api/admin/triage-reports — apply one station's automated-triage
 *  outcome (P2 cron). `confirmCategories` flips that station's matching
 *  `received` rows to `confirmed` (probe failed or report threshold met);
 *  `githubIssue` stamps the upserted issue number on all the station's
 *  non-resolved rows so the issue-close Action can later resolve them.
 *  Idempotent: confirm only touches `received` rows, and re-linking the
 *  same issue is a no-op change-wise. Called by the triage GitHub Action. */
export async function handleTriageReports(
  req: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 16384) {
    return noStoreJsonResponse({ error: 'payload too large' }, 413, headers);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return noStoreJsonResponse({ error: 'invalid json' }, 400, headers);
  }
  const data = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};

  const stationId = cleanToken(data.stationId, '');
  if (!stationId) {
    return noStoreJsonResponse({ error: 'stationId required' }, 400, headers);
  }

  // Only known categories; dedupe so a single category can't be double-
  // counted in the confirmed total.
  const confirmCategories = Array.isArray(data.confirmCategories)
    ? [
        ...new Set(
          data.confirmCategories
            .map((c) => cleanToken(c, '', 24))
            .filter((c) => (CATEGORIES as readonly string[]).includes(c)),
        ),
      ]
    : [];
  const githubIssue =
    typeof data.githubIssue === 'number' && Number.isInteger(data.githubIssue) && data.githubIssue > 0
      ? data.githubIssue
      : null;

  if (confirmCategories.length === 0 && !githubIssue) {
    return noStoreJsonResponse(
      { error: 'at least one of confirmCategories, githubIssue required' },
      400,
      headers,
    );
  }

  // Fixed statements only (one per category + an optional link) so the
  // test D1 keeps dispatching on statement identity.
  const confirmStmts = confirmCategories.map((cat) =>
    env.DB.prepare(SQL.confirmByStationCategory).bind(stationId, cat),
  );
  const linkStmt = githubIssue
    ? env.DB.prepare(SQL.linkByStation).bind(githubIssue, stationId)
    : null;

  const results = await env.DB.batch([...confirmStmts, ...(linkStmt ? [linkStmt] : [])]);
  const confirmed = results
    .slice(0, confirmStmts.length)
    .reduce((sum, r) => sum + (r.meta?.changes ?? 0), 0);
  const linked = linkStmt ? (results[results.length - 1]?.meta?.changes ?? 0) : 0;
  return noStoreJsonResponse({ ok: true, confirmed, linked }, 200, headers);
}

/** GET /api/broken-reports — recent report rows for manual triage
 *  (admin dashboard / curl). Optional ?status=received|confirmed|resolved,
 *  ?limit=N (1–500, default 200). no-store: triage wants live state,
 *  not a 5-minute-old snapshot. */
export async function handleAdminReportsList(
  url: URL,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const statusFilter = url.searchParams.get('status') ?? '';
  if (statusFilter && !(REPORT_STATUSES as readonly string[]).includes(statusFilter)) {
    return noStoreJsonResponse(
      { error: `status must be one of: ${REPORT_STATUSES.join(', ')}` },
      400,
      headers,
    );
  }
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));

  const stmt = statusFilter
    ? env.DB.prepare(SQL.selectRecentByStatus).bind(statusFilter, limit)
    : env.DB.prepare(SQL.selectRecent).bind(limit);
  const { results } = await stmt.all<ReportRow>();

  const items = (results ?? []).map((row) => ({
    id: row.id,
    stationId: row.station_id,
    stationName: row.station_name,
    streamHost: row.stream_host,
    category: row.category,
    comment: row.comment,
    platform: row.platform,
    appVersion: row.app_version,
    reason: row.reason,
    status: row.status,
    resolution: row.resolution,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    githubIssue: row.github_issue,
    parentId: row.parent_id ?? null,
  }));
  return noStoreJsonResponse({ items, total: items.length }, 200, headers);
}
