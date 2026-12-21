/**
 * App deletions from Apple's Analytics Reports API.
 *
 * The sales reports behind src/appstore.ts have no deletions. Those are
 * in the analytics report "App Store Installations and Deletions", which
 * Apple produces only after a one-time report request for the app:
 *
 *   POST /v1/analyticsReportRequests            (Admin key, once)
 *   GET  /v1/apps/{id}/analyticsReportRequests  → the request
 *   GET  /v1/analyticsReportRequests/{id}/reports → the report
 *   GET  /v1/analyticsReports/{id}/instances    → one per processing day
 *   GET  /v1/analyticsReportInstances/{id}/segments → download URLs
 *
 * An instance holds rows for its own day and corrected rows for earlier
 * days; a later instance replaces an earlier one for the same day, and
 * the two are never added up (Apple: "Data Completeness and Corrections").
 *
 * The counts are a lower bound. Apple counts only devices whose owners
 * share analytics with developers, and leaves a day out when fewer than
 * five people produced events.
 *
 * Uses the same ASC_* secrets as the sales reports. A key with the
 * "Sales and Reports" role can read; creating the request needs Admin.
 */

import { appStoreToken, credentials, reportText } from './appstore';
import type { Env } from './env';

const API = 'https://api.appstoreconnect.apple.com/v1';
/** Instances read per run: each is two or more requests to Apple. */
export const MAX_INSTANCES_PER_RUN = 4;
/** Only instances this recent are read; the dashboard shows 30 days. */
export const INSTANCE_WINDOW_DAYS = 60;

export const DELETIONS_SQL = {
  selectInstances: 'SELECT id FROM app_store_report_instances WHERE processing_date >= ?',
  insertInstance:
    'INSERT OR REPLACE INTO app_store_report_instances (id, processing_date, fetched_at) VALUES (?, ?, ?)',
  /** A later instance replaces an earlier one; an older one never does. */
  upsertDay:
    'INSERT INTO app_store_deletions (day, deletions, processing_date) VALUES (?, ?, ?) ' +
    'ON CONFLICT(day) DO UPDATE SET deletions = excluded.deletions, processing_date = excluded.processing_date ' +
    'WHERE excluded.processing_date >= app_store_deletions.processing_date',
  selectSince: 'SELECT day, deletions FROM app_store_deletions WHERE day >= ? ORDER BY day',
  count: 'SELECT COUNT(*) AS n FROM app_store_deletions',
} as const;

const DAY_MS = 86_400_000;
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Deletions of one app per day in a report file. A day with only
 *  installs is in the result with 0, so it replaces an older count.
 *  Throws when the columns are missing, so a format change is not
 *  read as "no deletions". */
export function deletionsByDay(tsv: string, appId: string): Map<string, number> {
  const lines = tsv.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = (lines.shift() ?? '').split('\t').map((h) => h.trim());
  const date = header.indexOf('Date');
  const apple = header.indexOf('App Apple Identifier');
  const event = header.indexOf('Event');
  const counts = header.indexOf('Counts');
  if (date < 0 || apple < 0 || event < 0 || counts < 0) throw new Error('deletions report: unexpected columns');
  const days = new Map<string, number>();
  for (const line of lines) {
    const cols = line.split('\t');
    if ((cols[apple] ?? '').trim() !== appId) continue;
    const day = (cols[date] ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const n = Number(cols[counts]);
    const deleted = (cols[event] ?? '').trim().toLowerCase() === 'delete' && Number.isFinite(n) ? n : 0;
    days.set(day, (days.get(day) ?? 0) + deleted);
  }
  return days;
}

interface Resource<A> {
  id: string;
  attributes?: A;
}

async function list<A>(url: string, token: string): Promise<Resource<A>[]> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`analytics reports: HTTP ${res.status} for ${new URL(url).pathname}`);
  const body = (await res.json()) as { data?: Resource<A>[] };
  return body.data ?? [];
}

interface RequestAttributes {
  accessType?: string;
  stoppedDueToInactivity?: boolean;
}

/** The app's running report request, or null when there is none. */
async function activeRequest(appId: string, token: string): Promise<string | null> {
  const requests = await list<RequestAttributes>(`${API}/apps/${appId}/analyticsReportRequests?limit=50`, token);
  const live = requests.find((r) => r.attributes?.accessType === 'ONGOING' && !r.attributes.stoppedDueToInactivity);
  return live?.id ?? null;
}

export type DeletionsSync =
  | { state: 'off' }
  | { state: 'no-request' }
  | { state: 'no-report' }
  | { state: 'ok'; instances: number; days: number };

/** Read the report instances not read yet, oldest first. Safe to run
 *  often: with nothing new it makes three list requests and stops. */
export async function syncAppStoreDeletions(env: Env, nowMs: number = Date.now()): Promise<DeletionsSync> {
  const cred = credentials(env);
  const appId = env.IOS_APP_ID;
  if (!cred || !appId) return { state: 'off' };
  const token = await appStoreToken(cred, nowMs);

  const request = await activeRequest(appId, token);
  if (!request) return { state: 'no-request' };

  const reports = await list<{ name?: string }>(
    `${API}/analyticsReportRequests/${request}/reports?filter[category]=APP_USAGE&limit=200`,
    token,
  );
  // "… Standard" and "… Detailed" exist; the standard one has all we read.
  const named = reports.filter((r) => /install\w* and delet/i.test(r.attributes?.name ?? ''));
  const report = named.find((r) => /standard/i.test(r.attributes?.name ?? '')) ?? named[0];
  if (!report) return { state: 'no-report' };

  const cutoff = isoDay(nowMs - INSTANCE_WINDOW_DAYS * DAY_MS);
  const instances = await list<{ processingDate?: string }>(
    `${API}/analyticsReports/${report.id}/instances?filter[granularity]=DAILY&limit=200`,
    token,
  );
  const seen = await env.DB.prepare(DELETIONS_SQL.selectInstances).bind(cutoff).all<{ id: string }>();
  const have = new Set(seen.results.map((r) => r.id));
  const todo = instances
    .map((i) => ({ id: i.id, processed: i.attributes?.processingDate ?? '' }))
    .filter((i) => i.processed >= cutoff && !have.has(i.id))
    .sort((a, b) => a.processed.localeCompare(b.processed))
    .slice(0, MAX_INSTANCES_PER_RUN);

  let days = 0;
  for (const instance of todo) {
    const segments = await list<{ url?: string }>(`${API}/analyticsReportInstances/${instance.id}/segments?limit=50`, token);
    const sums = new Map<string, number>();
    for (const segment of segments) {
      const url = segment.attributes?.url;
      if (!url) continue;
      // The download address is signed by Apple and takes no token.
      const res = await fetch(url);
      if (!res.ok) throw new Error(`deletions report ${instance.processed}: HTTP ${res.status}`);
      for (const [day, n] of deletionsByDay(await reportText(res), appId)) sums.set(day, (sums.get(day) ?? 0) + n);
    }
    // One batch per instance: it counts as read only with its days.
    await env.DB.batch([
      ...[...sums].map(([day, n]) => env.DB.prepare(DELETIONS_SQL.upsertDay).bind(day, n, instance.processed)),
      env.DB.prepare(DELETIONS_SQL.insertInstance).bind(instance.id, instance.processed, new Date(nowMs).toISOString()),
    ]);
    days += sums.size;
  }
  return { state: 'ok', instances: todo.length, days };
}

/** Stored deletions from `since` on, and whether any are stored at all. */
export async function deletionsSince(
  env: Env,
  since: string,
): Promise<{ tracked: boolean; days: Array<{ day: string; deletions: number }> }> {
  const total = await env.DB.prepare(DELETIONS_SQL.count).first<{ n: number }>();
  if (!total || total.n === 0) return { tracked: false, days: [] };
  const rows = await env.DB.prepare(DELETIONS_SQL.selectSince).bind(since).all<{ day: string; deletions: number }>();
  return { tracked: true, days: rows.results };
}

/** Ask Apple to start producing analytics reports for the app. Needed
 *  once; answers with the running request when there already is one.
 *  Apple refuses (403) unless the API key has the Admin role. */
export async function requestAnalyticsReports(
  env: Env,
  nowMs: number = Date.now(),
): Promise<{ status: number; request: string | null; created: boolean }> {
  const cred = credentials(env);
  const appId = env.IOS_APP_ID;
  if (!cred || !appId) return { status: 503, request: null, created: false };
  const token = await appStoreToken(cred, nowMs);
  const existing = await activeRequest(appId, token);
  if (existing) return { status: 200, request: existing, created: false };
  const res = await fetch(`${API}/analyticsReportRequests`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: {
        type: 'analyticsReportRequests',
        attributes: { accessType: 'ONGOING' },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    }),
  });
  if (!res.ok) return { status: res.status, request: null, created: false };
  const body = (await res.json()) as { data?: { id?: string } };
  return { status: res.status, request: body.data?.id ?? null, created: true };
}
