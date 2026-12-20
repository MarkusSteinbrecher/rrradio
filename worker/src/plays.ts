/**
 * Anonymous play ping for the native apps (rrradio-ios#166).
 *
 *   POST /api/public/play — body { stationName, stationId, platform? }
 *
 * Forwarded to GoatCounter as the same `play: <name>` event the web app
 * sends, so /api/public/top-stations, the probe plan and the dashboards
 * count native plays with no other change. A play from a known native
 * platform is recorded a second time as `play-<platform>: <name>`, which
 * is what lets the stats sheet show web and iOS apart (platforms.ts).
 * Each ping is its own GoatCounter session, so every ping counts as one
 * play (see recordGoatCounterEvents in reports.ts, #856).
 * The listener's country (two letters, read at the edge from the IP)
 * goes to GoatCounter with the event; the IP itself does not.
 * Only catalog stations are counted. The apps check that themselves; as
 * a second line of defence a ping is refused here when its `stationId`
 * is missing or has the shape of a station that is not in the catalog
 * (#892, isCatalogShapedId), so a name the user typed is never stored.
 * Nothing is stored here beyond the daily-salted rate-limit hash shared
 * with reports.
 */

import type { Env } from './env';
import { noStoreJsonResponse } from './respond';
import { PLAY_PREFIX, isNativePlatform, platformPlayPrefix } from './platforms';
import {
  cleanField,
  cleanToken,
  edgeCountry,
  isRateLimited,
  recordGoatCounterEvents,
} from './reports';

/** A person tapping stations all day stays far below this; a script
 *  inflating one station's count does not. */
const PLAY_RATE_LIMIT_PER_DAY = 300;

const RADIO_BROWSER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Worker holds no copy of the catalog, so this checks the shape of
 *  the id: stations the user added are `custom-…`, Radio Browser search
 *  results outside the catalog are a bare UUID, and catalog ids are
 *  neither (`builtin-fm4`, `ch-radio-maria-schweiz`). */
export function isCatalogShapedId(stationId: string): boolean {
  if (!stationId) return false;
  if (/^custom-/i.test(stationId)) return false;
  return !RADIO_BROWSER_UUID_RE.test(stationId);
}

export async function handlePlay(
  req: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 1024) {
    return noStoreJsonResponse({ error: 'payload too large' }, 413, headers);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return noStoreJsonResponse({ error: 'invalid json' }, 400, headers);
  }
  const data = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  // Same 90-char cap as report station names; strip control characters
  // so the GC path stays a plain label.
  const stationName = cleanField(data.stationName, 90).replace(/[\u0000-\u001f\u007f]/g, '');
  if (!stationName) {
    return noStoreJsonResponse({ error: 'stationName required' }, 400, headers);
  }
  const stationId = cleanToken(data.stationId, '');
  if (!isCatalogShapedId(stationId)) {
    return noStoreJsonResponse({ error: 'catalog stationId required' }, 400, headers);
  }

  if (await isRateLimited(req, env, PLAY_RATE_LIMIT_PER_DAY, 'play:')) {
    return noStoreJsonResponse({ error: 'rate limited' }, 429, headers);
  }

  const platform = cleanToken(data.platform, 'unknown', 24);
  const title = `station=${stationId} · platform=${platform}`;
  // One request for both events, so they share a session and a
  // native play can never land in one count without the other.
  const events = [{ path: `${PLAY_PREFIX}${stationName}`, title }];
  if (isNativePlatform(platform)) {
    events.push({ path: `${platformPlayPrefix(platform)}${stationName}`, title });
  }
  try {
    // The country Cloudflare read from the IP goes along, so native
    // plays count under listener locations. Nothing finer, and no IP.
    await recordGoatCounterEvents(events, env, edgeCountry(req));
  } catch (err) {
    console.error('[play-gc]', err instanceof Error ? err.message : String(err));
    return noStoreJsonResponse({ error: 'store failed' }, 502, headers);
  }
  return noStoreJsonResponse({ ok: true }, 202, headers);
}
