/**
 * Live DJ shows: who is on air on the independent stations, and who is
 * up next.
 *
 * GET /api/public/dj-sets
 *
 * A handful of online stations are live DJ sets most of the day and
 * publish a schedule that names each show. Five shapes are read:
 *
 *  - NTS (`nts.live/api/v2/live`): two channels, the show on air and
 *    the next ones, with genres and artwork;
 *  - Rinse (`rinse.fm/api/query/v1/schedule`): today's episodes of its
 *    four channels, with genres and a rebroadcast flag;
 *  - Refuge Worldwide (`refugeworldwide.com/api/schedule`);
 *  - stations hosted on Airtime Pro (`<slug>.airtime.pro/api/live-info-v2`),
 *    times in the station's own zone;
 *  - stations hosted on Radiocult (`api.radiocult.fm/api/station/<slug>/schedule`).
 *
 * The Worker reads them, drops repeats and filler ("Restream", "(R)",
 * "Nonstop"), keeps the next twelve hours and caches the answer. A
 * source that fails or changes shape contributes nothing; the route
 * answers with fewer shows, never an error. The apps pair each show
 * with a catalog station by `source` and `channel`.
 */

import { zonedMs } from './rac1';
import { CACHE_TTL_S } from './respond';
import { decodeEntities } from './sportschau';

export interface DjShow {
  source: 'nts' | 'rinse' | 'refuge' | 'airtime' | 'radiocult';
  /** NTS "1" / "2"; Rinse "uk" / "france" / "kool" / "swu"; Refuge "1";
   *  the station's slug on Airtime Pro and Radiocult. */
  channel: string;
  title: string;
  genres?: string[];
  /** Show artwork, on the station's own image host. */
  image?: string;
  /** ISO 8601, UTC. */
  start: string;
  end: string;
}

export const AIRTIME_SLUGS = [
  'kioskradiobxl',
  'radio80k',
  'dublab',
  'dublabde',
  'cashmereradio',
  'netilradio',
  'voicesradio',
  'radioraheem',
  'doyouworld',
];
export const RADIOCULT_SLUGS = ['noods-radio', 'dublin-digital-radio', 'worldwide-fm'];

const AHEAD_MS = 12 * 3600_000;

/** Repeats and filler: "Staff Picks (Restream)", "Bodañ w/ sinny (R)",
 *  "ARCHIVE: …", "Replay", "Nonstop", "Electronic Playlist". */
const REPEAT = /\((?:r|rpt|repeat|restream|re-?run)\)|\b(?:restream|re-?run|replay|repeats?|archives?|archived|non-?stop|staff picks|playlist|rotazione)\b/i;

export function isRepeat(title: string): boolean {
  return REPEAT.test(title);
}

function clean(s: unknown): string {
  return typeof s === 'string' ? decodeEntities(s).replace(/\s+/g, ' ').trim() : '';
}

function isoOf(ms: number): string | null {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function show(
  source: DjShow['source'],
  channel: string,
  rawTitle: unknown,
  startMs: number,
  endMs: number,
  extra: { genres?: string[]; image?: unknown } = {},
): DjShow | null {
  const title = clean(rawTitle);
  const start = isoOf(startMs);
  const end = isoOf(endMs);
  if (!title || !start || !end || endMs <= startMs || isRepeat(title)) return null;
  const genres = (extra.genres ?? []).map(clean).filter(Boolean).slice(0, 3);
  const image = typeof extra.image === 'string' && /^https:\/\//.test(extra.image) ? extra.image : undefined;
  return { source, channel, title, ...(genres.length > 0 ? { genres } : {}), ...(image ? { image } : {}), start, end };
}

// ── NTS ──────────────────────────────────────────────────────────────

interface NtsSlot {
  broadcast_title?: string;
  start_timestamp?: string;
  end_timestamp?: string;
  embeds?: { details?: { genres?: Array<{ value?: string }>; media?: { background_medium?: string } } };
}

export function parseNts(data: unknown): DjShow[] {
  const results = (data as { results?: Array<Record<string, unknown>> } | null)?.results ?? [];
  const out: DjShow[] = [];
  for (const channel of results) {
    const name = String(channel.channel_name ?? '');
    for (const [key, value] of Object.entries(channel)) {
      if (!/^(now|next\d*)$/.test(key) || !value || typeof value !== 'object') continue;
      const slot = value as NtsSlot;
      const details = slot.embeds?.details;
      const s = show('nts', name, slot.broadcast_title, Date.parse(slot.start_timestamp ?? ''), Date.parse(slot.end_timestamp ?? ''), {
        genres: (details?.genres ?? []).map((g) => g.value ?? ''),
        image: details?.media?.background_medium,
      });
      if (s && name) out.push(s);
    }
  }
  return out;
}

// ── Rinse ────────────────────────────────────────────────────────────

interface RinseEpisode {
  title?: string;
  /** The day; its clock part is midnight. */
  episodeDate?: string;
  /** The clock time; its date part is not the air date. */
  episodeTime?: string;
  /** Minutes. */
  episodeLength?: number;
  isRebroadcast?: boolean;
  parentShow?: Array<{ title?: string; genreTag?: Array<{ title?: string }> }>;
  channel?: Array<{ slug?: string; defaultTimezoneOffset?: string }>;
}

export function parseRinse(data: unknown): DjShow[] {
  const episodes = (data as { episodes?: RinseEpisode[] } | null)?.episodes ?? [];
  const out: DjShow[] = [];
  for (const e of episodes) {
    const channel = e.channel?.[0];
    const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(e.episodeDate ?? '');
    const clock = /T(\d{2}):(\d{2})/.exec(e.episodeTime ?? '');
    if (e.isRebroadcast || !channel?.slug || !day || !clock || !e.episodeLength) continue;
    const start = zonedMs(
      Number(day[1]),
      Number(day[2]),
      Number(day[3]),
      Number(clock[1]),
      Number(clock[2]),
      channel.defaultTimezoneOffset || 'Europe/London',
    );
    const parent = e.parentShow?.[0];
    // An episode is titled "Loxy - 02/12/2026 - 19:00"; the show's own
    // title is the clean one.
    const title = parent?.title ?? (e.title ?? '').replace(/\s+-\s+\d{2}\/\d{2}\/\d{4}.*$/, '');
    const s = show('rinse', channel.slug, title, start, start + e.episodeLength * 60_000, {
      genres: (parent?.genreTag ?? []).map((g) => g.title ?? ''),
    });
    if (s) out.push(s);
  }
  return out;
}

// ── Refuge Worldwide ─────────────────────────────────────────────────

interface RefugeItem {
  title?: string;
  date?: string;
  dateEnd?: string;
  coverImage?: { url?: string };
}

export function parseRefuge(data: unknown): DjShow[] {
  const d = (data as { schedule?: RefugeItem[]; nextUp?: RefugeItem[] } | null) ?? {};
  const out: DjShow[] = [];
  const seen = new Set<string>();
  for (const item of [...(d.schedule ?? []), ...(d.nextUp ?? [])]) {
    const s = show('refuge', '1', item.title, Date.parse(item.date ?? ''), Date.parse(item.dateEnd ?? ''), {
      // Contentful serves a sized copy on request.
      image: item.coverImage?.url ? `${item.coverImage.url}?w=400&h=400&fit=fill` : undefined,
    });
    if (s && !seen.has(s.start)) {
      seen.add(s.start);
      out.push(s);
    }
  }
  return out;
}

// ── Airtime Pro ──────────────────────────────────────────────────────

interface AirtimeShow {
  name?: string;
  genre?: string;
  image_path?: string;
  /** "2026-12-01 22:00:00", in the station's zone. */
  starts?: string;
  ends?: string;
}

function localMs(stamp: string | undefined, zone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(stamp ?? '');
  if (!m) return NaN;
  try {
    return zonedMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), zone);
  } catch {
    return NaN;
  }
}

export function parseAirtime(data: unknown, slug: string): DjShow[] {
  const d = (data as { station?: { timezone?: string }; shows?: { current?: AirtimeShow | null; next?: AirtimeShow[] } } | null) ?? {};
  const zone = d.station?.timezone || 'UTC';
  const out: DjShow[] = [];
  for (const item of [d.shows?.current, ...(d.shows?.next ?? [])]) {
    if (!item) continue;
    const s = show('airtime', slug, item.name, localMs(item.starts, zone), localMs(item.ends, zone), {
      genres: item.genre ? [item.genre] : [],
      image: item.image_path,
    });
    if (s) out.push(s);
  }
  return out;
}

// ── Radiocult ────────────────────────────────────────────────────────

export function parseRadiocult(data: unknown, slug: string): DjShow[] {
  const schedules = (data as { schedules?: Array<{ title?: string; start?: string; end?: string }> } | null)?.schedules ?? [];
  const out: DjShow[] = [];
  for (const item of schedules) {
    const s = show('radiocult', slug, item.title, Date.parse(item.start ?? ''), Date.parse(item.end ?? ''));
    if (s) out.push(s);
  }
  return out;
}

// ── Reading and merging ──────────────────────────────────────────────

async function json(url: string): Promise<unknown> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'rrradio-stats/1.0 (+https://rrradio.org)', Accept: 'application/json' },
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Shows that are on or start within twelve hours, in time order, one
 *  per station and start. */
export function upcoming(shows: DjShow[], now: number): DjShow[] {
  const seen = new Set<string>();
  return shows
    .filter((s) => Date.parse(s.end) > now && Date.parse(s.start) < now + AHEAD_MS)
    .sort((a, b) => a.start.localeCompare(b.start) || a.source.localeCompare(b.source) || a.channel.localeCompare(b.channel))
    .filter((s) => {
      const key = `${s.source}|${s.channel}|${s.start}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export async function djShows(now = Date.now()): Promise<DjShow[]> {
  const from = new Date(now - 6 * 3600_000).toISOString();
  const to = new Date(now + AHEAD_MS).toISOString();
  const parts = await Promise.all([
    json('https://www.nts.live/api/v2/live').then(parseNts),
    json('https://www.rinse.fm/api/query/v1/schedule').then(parseRinse),
    json('https://refugeworldwide.com/api/schedule').then(parseRefuge),
    ...AIRTIME_SLUGS.map((slug) => json(`https://${slug}.airtime.pro/api/live-info-v2?days=2&shows=20`).then((d) => parseAirtime(d, slug))),
    ...RADIOCULT_SLUGS.map((slug) =>
      json(`https://api.radiocult.fm/api/station/${slug}/schedule?startDate=${encodeURIComponent(from)}&endDate=${encodeURIComponent(to)}`).then((d) =>
        parseRadiocult(d, slug),
      ),
    ),
  ]);
  return upcoming(parts.flat(), now);
}

/** Answered from the edge cache for five minutes, under our own headers
 *  (a response read back from the edge cache carries the zone's browser
 *  lifetime). An empty answer is not cached. */
export async function handleDjSets(req: Request, headers: Record<string, string>): Promise<Response> {
  const cache = typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
  const key = new Request(new URL(req.url).origin + '/api/public/dj-sets');
  const answer = (body: BodyInit | null, cacheControl: string): Response =>
    new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, ...headers },
    });
  const fresh = `public, max-age=${CACHE_TTL_S}`;
  const hit = await cache?.match(key);
  if (hit) return answer(hit.body, fresh);
  const shows = await djShows();
  const body = JSON.stringify({ shows });
  if (cache && shows.length > 0) await cache.put(key, answer(body, fresh));
  return answer(body, shows.length > 0 ? fresh : 'no-store');
}
