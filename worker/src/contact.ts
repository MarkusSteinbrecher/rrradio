/**
 * Station contact ("Is this your station?" on a station page).
 *
 * Station staff can tell the maintainer what is wrong with their entry
 * and where a logo, a now-playing source or a programme feed lives.
 * Nothing here changes the catalog: a message is a suggestion the
 * maintainer reads and applies by hand.
 *
 *   POST /api/public/station-contact      — ingest, returns { ok }
 *   GET  /api/station-contacts            — rows for the maintainer (Bearer ADMIN_TOKEN)
 *   POST /api/admin/station-contacts      — mark rows handled (Bearer ADMIN_TOKEN)
 *
 * Contract: docs/spec/contracts/station-contact.md.
 */

import type { Env } from './env';
import { cleanField, cleanToken, isRateLimited, recordGoatCounterEvent } from './reports';
import { noStoreJsonResponse } from './respond';

export const MESSAGE_MAX = 2000;
export const CONTACT_MAX = 200;
export const URL_MAX = 300;
/** Per-IP cap for one day. A station writes once or twice. */
const RATE_LIMIT_PER_DAY = 8;
const LIST_MAX = 200;
const HANDLE_IDS_MAX = 100;

/** A handled message goes 90 days after it was handled, any message
 *  after 12 months: the same windows as broken-station reports. */
export const HANDLED_RETENTION_DAYS = 90;
export const CONTACT_RETENTION_DAYS = 365;

export const CONTACT_SQL = {
  insert:
    "INSERT INTO station_contacts (id, station_id, station_name, message, contact, logo_url, titles_url, program_url, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)",
  selectRecent:
    'SELECT id, station_id, station_name, message, contact, logo_url, titles_url, program_url, status, created_at, handled_at FROM station_contacts ORDER BY created_at DESC LIMIT ?',
  selectRecentByStatus:
    'SELECT id, station_id, station_name, message, contact, logo_url, titles_url, program_url, status, created_at, handled_at FROM station_contacts WHERE status = ? ORDER BY created_at DESC LIMIT ?',
  markHandled: "UPDATE station_contacts SET status = 'handled', handled_at = ? WHERE id = ? AND status != 'handled'",
  purgeHandled: "DELETE FROM station_contacts WHERE status = 'handled' AND handled_at IS NOT NULL AND handled_at < ?",
  purgeOld: 'DELETE FROM station_contacts WHERE created_at < ?',
} as const;

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Free text: newlines survive, other control characters go, capped. */
function cleanMessage(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MESSAGE_MAX);
}

/** An http(s) address, or '' for anything else. Stored as text and
 *  never fetched by the Worker. */
export function cleanUrl(value: unknown): string {
  const raw = cleanField(value, URL_MAX);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString().slice(0, URL_MAX) : '';
  } catch {
    return '';
  }
}

export async function handleStationContact(
  req: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 8192) {
    return noStoreJsonResponse({ error: 'payload too large' }, 413, headers);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return noStoreJsonResponse({ error: 'invalid json' }, 400, headers);
  }
  const data = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const stationId = cleanToken(data.stationId, '', 80);
  if (!stationId) {
    return noStoreJsonResponse({ error: 'stationId required' }, 400, headers);
  }
  const message = cleanMessage(data.message);
  const contact = cleanField(data.contact, CONTACT_MAX);
  const logoUrl = cleanUrl(data.logoUrl);
  const titlesUrl = cleanUrl(data.titlesUrl);
  const programUrl = cleanUrl(data.programUrl);
  if (!message && !logoUrl && !titlesUrl && !programUrl) {
    return noStoreJsonResponse({ error: 'nothing to send' }, 400, headers);
  }

  if (await isRateLimited(req, env, RATE_LIMIT_PER_DAY, 'contact:')) {
    return noStoreJsonResponse({ error: 'rate limited' }, 429, headers);
  }

  const stationName = cleanField(data.stationName, 90) || stationId;
  try {
    await env.DB.prepare(CONTACT_SQL.insert)
      .bind(
        crypto.randomUUID(),
        stationId,
        stationName,
        message,
        contact,
        logoUrl,
        titlesUrl,
        programUrl,
        new Date().toISOString(),
      )
      .run();
  } catch (err) {
    // A message that is not stored must not look sent.
    console.error('[contact-insert]', err instanceof Error ? err.message : String(err));
    return noStoreJsonResponse({ error: 'store failed' }, 502, headers);
  }

  // A count for the dashboard only: station id, nothing the sender typed.
  try {
    await recordGoatCounterEvent(`station-contact: ${stationName}`, `station=${stationId}`, env);
  } catch (err) {
    console.error('[contact-gc]', err instanceof Error ? err.message : String(err));
  }
  return noStoreJsonResponse({ ok: true }, 202, headers);
}

/** GET /api/station-contacts?status=new&limit=50 (admin). */
export async function handleAdminContactsList(
  url: URL,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const limit = Math.min(LIST_MAX, Math.max(1, Number(url.searchParams.get('limit')) || 50));
  const status = url.searchParams.get('status');
  const stmt =
    status === 'new' || status === 'handled'
      ? env.DB.prepare(CONTACT_SQL.selectRecentByStatus).bind(status, limit)
      : env.DB.prepare(CONTACT_SQL.selectRecent).bind(limit);
  const { results } = await stmt.all();
  return noStoreJsonResponse({ contacts: results ?? [] }, 200, headers);
}

/** POST /api/admin/station-contacts { ids: [...] } — mark handled. */
export async function handleContactsHandled(
  req: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return noStoreJsonResponse({ error: 'invalid json' }, 400, headers);
  }
  const raw = body && typeof body === 'object' ? (body as { ids?: unknown }).ids : null;
  const ids = (Array.isArray(raw) ? raw : [])
    .filter((id): id is string => typeof id === 'string' && ID_RE.test(id))
    .slice(0, HANDLE_IDS_MAX);
  if (ids.length === 0) {
    return noStoreJsonResponse({ error: 'ids required' }, 400, headers);
  }
  const now = new Date().toISOString();
  const results = await env.DB.batch(ids.map((id) => env.DB.prepare(CONTACT_SQL.markHandled).bind(now, id)));
  const handled = results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
  return noStoreJsonResponse({ ok: true, handled }, 200, headers);
}

/** Delete messages past their retention. Returns how many went. */
export async function purgeExpiredContacts(
  env: Env,
  now = Date.now(),
): Promise<{ handled: number; old: number }> {
  const before = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const handled = await env.DB.prepare(CONTACT_SQL.purgeHandled).bind(before(HANDLED_RETENTION_DAYS)).run();
  const old = await env.DB.prepare(CONTACT_SQL.purgeOld).bind(before(CONTACT_RETENTION_DAYS)).run();
  return { handled: handled.meta.changes ?? 0, old: old.meta.changes ?? 0 };
}
