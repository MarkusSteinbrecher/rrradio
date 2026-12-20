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
 * one row per day in D1 (`app_store_downloads`) and the units of that
 * day per country and kind (`app_store_units`); the station dashboard
 * shows sums of those. A scheduled run (wrangler.toml [triggers])
 * fetches the days that are missing; the public dashboard only reads D1.
 *
 * Needs four secrets, all optional: without them the run does nothing
 * and the dashboard leaves the figure out.
 *   ASC_ISSUER_ID, ASC_KEY_ID, ASC_PRIVATE_KEY (the .p8 text),
 *   ASC_VENDOR_NUMBER
 */

import { deletionsSince } from './appstore-deletions';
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

export type UnitKind = 'download' | 'redownload' | 'update';

/** Apple's product type identifiers, by what the row counts. In-app
 *  purchases and anything else are left out. */
const KIND_OF_TYPE: Record<string, UnitKind> = {
  '1': 'download', '1F': 'download', '1T': 'download', F1: 'download',
  '1E': 'download', '1EP': 'download', '1EU': 'download',
  '3': 'redownload', '3F': 'redownload', '3T': 'redownload', F3: 'redownload',
  '7': 'update', '7F': 'update', '7T': 'update', F7: 'update',
};

/** Days in the per-day list and the "recent" sums. */
export const RECENT_DAYS = 30;
/** Countries returned, most downloads and redownloads first. */
export const MAX_COUNTRIES = 50;

export const APP_STORE_SQL = {
  /** Days that need no fetch: stored with their per-country rows. */
  selectDays: 'SELECT day FROM app_store_downloads WHERE day >= ? AND detail = 1',
  upsertDay:
    'INSERT INTO app_store_downloads (day, units, fetched_at, detail) VALUES (?, ?, ?, 1) ' +
    'ON CONFLICT(day) DO UPDATE SET units = excluded.units, fetched_at = excluded.fetched_at, detail = 1',
  deleteUnits: 'DELETE FROM app_store_units WHERE day = ?',
  insertUnits: 'INSERT INTO app_store_units (day, country, kind, units) VALUES (?, ?, ?, ?)',
  selectTotal: 'SELECT SUM(units) AS downloads, MAX(day) AS through FROM app_store_downloads',
  selectSince: 'SELECT MIN(day) AS since FROM app_store_units WHERE units > 0',
  selectKinds: 'SELECT kind, SUM(units) AS units FROM app_store_units GROUP BY kind',
  selectPerDay: 'SELECT day, kind, SUM(units) AS units FROM app_store_units WHERE day >= ? GROUP BY day, kind',
  selectCountries:
    "SELECT country, SUM(CASE WHEN kind = 'download' THEN units ELSE 0 END) AS downloads, " +
    "SUM(CASE WHEN kind = 'redownload' THEN units ELSE 0 END) AS redownloads " +
    "FROM app_store_units WHERE kind IN ('download', 'redownload') " +
    'GROUP BY country ORDER BY SUM(units) DESC, country LIMIT ?',
} as const;

export interface UnitCounts {
  downloads: number;
  redownloads: number;
  updates: number;
}

export interface AppStoreTotals extends UnitCounts {
  /** Last day counted, YYYY-MM-DD. */
  through: string;
  /** Earliest stored day with any units; null when there is none.
   *  Moves back while the first backfill runs. */
  since: string | null;
  /** The last RECENT_DAYS days up to `through`, summed. */
  recent: UnitCounts & { days: number; deletions: number };
  /** Those days one by one, oldest first, days without units included. */
  per_day: Array<UnitCounts & { day: string; deletions: number }>;
  /** Whether Apple's deletion counts are being stored at all. They are
   *  a lower bound: only devices that share analytics are counted. */
  deletions_tracked: boolean;
  /** First downloads and redownloads by storefront country, all
   *  time, most of the two together first. */
  countries: Array<{ code: string; downloads: number; redownloads: number }>;
}

export interface ReportUnits {
  country: string;
  kind: UnitKind;
  units: number;
}

export interface Credentials {
  issuerId: string;
  keyId: string;
  privateKey: string;
  vendorNumber: string;
}

export function credentials(env: Env): Credentials | null {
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

/** One app's units in a daily summary report, summed per country and
 *  kind. Throws when the report lacks the columns, so a format change
 *  is not read as 0. */
export function reportUnits(tsv: string, appId: string): ReportUnits[] {
  const lines = tsv.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = (lines.shift() ?? '').split('\t').map((h) => h.trim());
  const type = header.indexOf('Product Type Identifier');
  const units = header.indexOf('Units');
  const apple = header.indexOf('Apple Identifier');
  const country = header.indexOf('Country Code');
  if (type < 0 || units < 0 || apple < 0 || country < 0) throw new Error('sales report: unexpected columns');
  const sums = new Map<string, ReportUnits>();
  for (const line of lines) {
    const cols = line.split('\t');
    if ((cols[apple] ?? '').trim() !== appId) continue;
    const kind = KIND_OF_TYPE[(cols[type] ?? '').trim()];
    const n = Number(cols[units]);
    if (!kind || !Number.isFinite(n)) continue;
    const cc = (cols[country] ?? '').trim().toUpperCase();
    const code = /^[A-Z]{2}$/.test(cc) ? cc : 'ZZ';
    const key = `${code}|${kind}`;
    const row = sums.get(key) ?? { country: code, kind, units: 0 };
    row.units += n;
    sums.set(key, row);
  }
  return [...sums.values()];
}

export async function reportText(res: Response): Promise<string> {
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return new TextDecoder().decode(buf);
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** One day's units, or null when Apple has no report for it. */
async function fetchDay(day: string, token: string, cred: Credentials, appId: string): Promise<ReportUnits[] | null> {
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
  return reportUnits(await reportText(res), appId);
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
    const rows = await fetchDay(day, token, cred, appId);
    if (rows === null && day >= settledBefore) {
      skipped++;
      continue;
    }
    const units = rows ?? [];
    const first = units.filter((u) => u.kind === 'download').reduce((s, u) => s + u.units, 0);
    // One batch per day: the day is marked done only with its rows.
    await env.DB.batch([
      env.DB.prepare(APP_STORE_SQL.deleteUnits).bind(day),
      ...units.map((u) => env.DB.prepare(APP_STORE_SQL.insertUnits).bind(day, u.country, u.kind, u.units)),
      env.DB.prepare(APP_STORE_SQL.upsertDay).bind(day, first, new Date(nowMs).toISOString()),
    ]);
    stored++;
  }
  return { stored, skipped };
}

const KEY_OF_KIND: Record<UnitKind, keyof UnitCounts> = {
  download: 'downloads',
  redownload: 'redownloads',
  update: 'updates',
};
const noUnits = (): UnitCounts => ({ downloads: 0, redownloads: 0, updates: 0 });

/** Sums of the stored days; null before the first day is stored. */
export async function appStoreTotals(env: Env): Promise<AppStoreTotals | null> {
  const row = await env.DB.prepare(APP_STORE_SQL.selectTotal).first<{
    downloads: number | null;
    through: string | null;
  }>();
  if (!row || row.downloads == null || !row.through) return null;

  const all = noUnits();
  const kinds = await env.DB.prepare(APP_STORE_SQL.selectKinds).all<{ kind: string; units: number }>();
  for (const k of kinds.results) {
    const key = KEY_OF_KIND[k.kind as UnitKind];
    if (key) all[key] = k.units;
  }

  const end = Date.parse(`${row.through}T00:00:00Z`);
  const perDay = new Map<string, UnitCounts & { day: string; deletions: number }>();
  for (let back = RECENT_DAYS - 1; back >= 0; back--) {
    const day = isoDay(end - back * DAY_MS);
    perDay.set(day, { day, ...noUnits(), deletions: 0 });
  }
  const since = isoDay(end - (RECENT_DAYS - 1) * DAY_MS);
  const days = await env.DB.prepare(APP_STORE_SQL.selectPerDay)
    .bind(since)
    .all<{ day: string; kind: string; units: number }>();
  const recent = { days: RECENT_DAYS, ...noUnits(), deletions: 0 };
  for (const d of days.results) {
    const key = KEY_OF_KIND[d.kind as UnitKind];
    const slot = perDay.get(d.day);
    if (!key || !slot) continue;
    slot[key] += d.units;
    recent[key] += d.units;
  }

  // Deletions come from a second report; without it the rest still shows.
  let deletionsTracked = false;
  try {
    const gone = await deletionsSince(env, since);
    deletionsTracked = gone.tracked;
    for (const d of gone.days) {
      const slot = perDay.get(d.day);
      if (!slot) continue;
      slot.deletions = d.deletions;
      recent.deletions += d.deletions;
    }
  } catch (err) {
    console.error('[app-store-deletions]', err instanceof Error ? err.message : String(err));
  }

  const earliest = await env.DB.prepare(APP_STORE_SQL.selectSince).first<{ since: string | null }>();
  const countries = await env.DB.prepare(APP_STORE_SQL.selectCountries)
    .bind(MAX_COUNTRIES)
    .all<{ country: string; downloads: number; redownloads: number }>();

  return {
    // The day table has every stored day, also those still waiting for
    // their per-country rows, so the total never dips while they refill.
    downloads: row.downloads,
    redownloads: all.redownloads,
    updates: all.updates,
    through: row.through,
    since: earliest?.since ?? null,
    recent,
    per_day: [...perDay.values()],
    deletions_tracked: deletionsTracked,
    countries: countries.results
      .filter((c) => c.downloads + c.redownloads > 0)
      .map((c) => ({ code: c.country, downloads: c.downloads, redownloads: c.redownloads })),
  };
}
