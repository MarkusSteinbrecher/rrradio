/**
 * iOS app downloads from Apple's Sales and Trends reports.
 *
 * Apple publishes one report per day, about a day late, as a gzipped
 * tab-separated file:
 *
 *   GET https://api.appstoreconnect.apple.com/v1/salesReports
 *       ?filter[frequency]=DAILY&filter[reportType]=SALES
 *       &filter[reportSubType]=SUMMARY&filter[vendorNumber]=<n>
 *       &filter[reportDate]=YYYY-MM-DD&filter[version]=1_0
 *
 * There is no "total downloads" figure to ask for, so the Worker keeps
 * one row per day in D1 (`app_store_downloads`) and the stats sheet
 * shows the sum. A scheduled run (wrangler.toml [triggers]) fetches the
 * days that are missing; the public dashboard only reads D1.
 *
 * Needs four secrets, all optional: without them the run does nothing
 * and the dashboard leaves the figure out.
 *   ASC_ISSUER_ID, ASC_KEY_ID, ASC_PRIVATE_KEY (the .p8 text),
 *   ASC_VENDOR_NUMBER
 */

import type { Env } from './env';

const API = 'https://api.appstoreconnect.apple.com/v1/salesReports';

/** Apple keeps daily reports for a year. */
export const REPORT_HISTORY_DAYS = 364;
/** Days fetched per run. Keeps a first backfill well inside the
 *  Worker's subrequest limit; hourly runs finish a year in a day. */
export const MAX_DAYS_PER_RUN = 20;
/** A day with no report is retried until it is this old, then stored
 *  as zero: Apple answers 404 both for "not ready yet" and "no sales". */
export const SETTLED_AFTER_DAYS = 5;

/** Report rows that are a first download of the app. Updates (7*),
 *  redownloads (3*) and in-app purchases are left out. */
const FIRST_DOWNLOAD_TYPES = new Set(['1', '1F', '1T', 'F1', '1E', '1EP', '1EU']);

export const APP_STORE_SQL = {
  selectDays: 'SELECT day FROM app_store_downloads WHERE day >= ?',
  upsertDay:
    'INSERT INTO app_store_downloads (day, units, fetched_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(day) DO UPDATE SET units = excluded.units, fetched_at = excluded.fetched_at',
  selectTotal: 'SELECT SUM(units) AS downloads, MAX(day) AS through FROM app_store_downloads',
} as const;

export interface AppStoreTotals {
  downloads: number;
  /** Last day counted, YYYY-MM-DD. */
  through: string;
}

interface Credentials {
  issuerId: string;
  keyId: string;
  privateKey: string;
  vendorNumber: string;
}

function credentials(env: Env): Credentials | null {
  const { ASC_ISSUER_ID, ASC_KEY_ID, ASC_PRIVATE_KEY, ASC_VENDOR_NUMBER } = env;
  if (!ASC_ISSUER_ID || !ASC_KEY_ID || !ASC_PRIVATE_KEY || !ASC_VENDOR_NUMBER) return null;
  return {
    issuerId: ASC_ISSUER_ID.trim(),
    keyId: ASC_KEY_ID.trim(),
    privateKey: ASC_PRIVATE_KEY,
    vendorNumber: ASC_VENDOR_NUMBER.trim(),
  };
}

function base64url(data: ArrayBuffer | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The short-lived ES256 token App Store Connect asks for. */
export async function appStoreToken(cred: Credentials, nowMs: number): Promise<string> {
  const pem = cred.privateKey.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const iat = Math.floor(nowMs / 1000);
  const head = base64url(JSON.stringify({ alg: 'ES256', kid: cred.keyId, typ: 'JWT' }));
  const body = base64url(
    JSON.stringify({ iss: cred.issuerId, iat, exp: iat + 600, aud: 'appstoreconnect-v1' }),
  );
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${base64url(signature)}`;
}

/** First downloads of one app in a daily summary report. Throws when
 *  the report lacks the columns, so a format change is not read as 0. */
export function countFirstDownloads(tsv: string, appId: string): number {
  const lines = tsv.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = (lines.shift() ?? '').split('\t').map((h) => h.trim());
  const type = header.indexOf('Product Type Identifier');
  const units = header.indexOf('Units');
  const apple = header.indexOf('Apple Identifier');
  if (type < 0 || units < 0 || apple < 0) throw new Error('sales report: unexpected columns');
  let total = 0;
  for (const line of lines) {
    const cols = line.split('\t');
    if ((cols[apple] ?? '').trim() !== appId) continue;
    if (!FIRST_DOWNLOAD_TYPES.has((cols[type] ?? '').trim())) continue;
    const n = Number(cols[units]);
    if (Number.isFinite(n)) total += n;
  }
  return total;
}

async function reportText(res: Response): Promise<string> {
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return new TextDecoder().decode(buf);
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** One day's first downloads, or null when Apple has no report for it. */
async function fetchDay(day: string, token: string, cred: Credentials, appId: string): Promise<number | null> {
  const params = new URLSearchParams({
    'filter[frequency]': 'DAILY',
    'filter[reportType]': 'SALES',
    'filter[reportSubType]': 'SUMMARY',
    'filter[vendorNumber]': cred.vendorNumber,
    'filter[reportDate]': day,
    'filter[version]': '1_0',
  });
  const res = await fetch(`${API}?${params}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/a-gzip' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`sales report ${day}: HTTP ${res.status}`);
  return countFirstDownloads(await reportText(res), appId);
}

const DAY_MS = 86_400_000;
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Fetch the days not stored yet, newest first. Safe to run often: a
 *  run with nothing missing makes no request to Apple. */
export async function syncAppStoreDownloads(
  env: Env,
  nowMs: number = Date.now(),
): Promise<{ stored: number; skipped: number } | null> {
  const cred = credentials(env);
  const appId = env.IOS_APP_ID;
  if (!cred || !appId) return null;

  const first = isoDay(nowMs - REPORT_HISTORY_DAYS * DAY_MS);
  const { results } = await env.DB.prepare(APP_STORE_SQL.selectDays).bind(first).all<{ day: string }>();
  const have = new Set(results.map((r) => r.day));
  const missing: string[] = [];
  for (let back = 1; back <= REPORT_HISTORY_DAYS && missing.length < MAX_DAYS_PER_RUN; back++) {
    const day = isoDay(nowMs - back * DAY_MS);
    if (!have.has(day)) missing.push(day);
  }
  if (missing.length === 0) return { stored: 0, skipped: 0 };

  const token = await appStoreToken(cred, nowMs);
  const settledBefore = isoDay(nowMs - SETTLED_AFTER_DAYS * DAY_MS);
  let stored = 0;
  let skipped = 0;
  for (const day of missing) {
    const units = await fetchDay(day, token, cred, appId);
    if (units === null && day >= settledBefore) {
      skipped++;
      continue;
    }
    await env.DB.prepare(APP_STORE_SQL.upsertDay)
      .bind(day, units ?? 0, new Date(nowMs).toISOString())
      .run();
    stored++;
  }
  return { stored, skipped };
}

/** Sum of the stored days; null before the first day is stored. */
export async function appStoreTotals(env: Env): Promise<AppStoreTotals | null> {
  const row = await env.DB.prepare(APP_STORE_SQL.selectTotal).first<{
    downloads: number | null;
    through: string | null;
  }>();
  if (!row || row.downloads == null || !row.through) return null;
  return { downloads: row.downloads, through: row.through };
}
