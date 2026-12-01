import { matchesWords } from './sport-events';
import type { Station } from './types';

/** Live DJ shows on the independent stations (NTS, Rinse, Refuge
 *  Worldwide, stations hosted on Airtime Pro and Radiocult). The Worker
 *  reads their schedules and answers with the shows of the next hours,
 *  repeats already dropped (worker/src/djsets.ts). Here each show is
 *  paired with its catalog station. Pure helpers; fetch glue in
 *  src/builtins.ts. */

export interface DjShow {
  source?: string;
  channel?: string;
  title?: string;
  genres?: string[];
  image?: string;
  /** ISO 8601, UTC. */
  start?: string;
  end?: string;
}

export interface DjShowsResponse {
  shows?: DjShow[];
}

/** One card of the "Live DJ sets" rail. */
export interface LiveDjItem {
  title: string;
  genres: string[];
  image?: string;
  station: Station;
  from: number;
  to: number;
  /** On air now; otherwise it starts at `from`. */
  live: boolean;
}

/** How far ahead the rail looks, and how many cards it shows. */
export const LIVE_DJ_AHEAD_MS = 3 * 3600_000;
export const LIVE_DJ_LIMIT = 14;

const RINSE_IDS: Record<string, string> = { uk: 'gb-rinse-uk', france: 'fr-rinse-france', kool: 'gb-kool-fm', swu: 'gb-swu-fm' };

function urls(s: Station): string[] {
  return [s.streamUrl, ...(s.streams ?? []).map((v) => v.url)];
}

/** Does this catalog station carry the source's channel? NTS by its two
 *  stream paths, Rinse and Refuge by catalog id, the hosted stations by
 *  the slug in their stream host. */
export function carriesDjChannel(station: Station, source: string, channel: string): boolean {
  switch (source) {
    case 'nts':
      return urls(station).some((u) => new RegExp(`ntslive\\.net/stream${channel === '1' ? '' : channel}(?:$|[?#])`).test(u));
    case 'rinse':
      return station.id === RINSE_IDS[channel];
    case 'refuge':
      return station.id === 'de-refuge-worldwide';
    case 'airtime':
      return urls(station).some((u) => u.startsWith(`https://${channel}.out.airtime.pro`));
    case 'radiocult':
      return urls(station).some((u) => u.startsWith(`https://${channel}.radiocult.fm/`));
    default:
      return false;
  }
}

/** Every show with the catalog station that carries it. A show on a
 *  station the catalog lacks is left out. */
export function djItems(data: DjShowsResponse, stations: readonly Station[], now = Date.now()): LiveDjItem[] {
  const found = new Map<string, Station | null>();
  const out: LiveDjItem[] = [];
  for (const show of data.shows ?? []) {
    const source = show.source ?? '';
    const channel = show.channel ?? '';
    const title = (show.title ?? '').trim();
    const from = Date.parse(show.start ?? '');
    const to = Date.parse(show.end ?? '');
    if (!title || !Number.isFinite(from) || !Number.isFinite(to) || to <= from || to <= now) continue;
    const key = `${source}|${channel}`;
    if (!found.has(key)) found.set(key, stations.find((s) => carriesDjChannel(s, source, channel)) ?? null);
    const station = found.get(key);
    if (!station) continue;
    out.push({ title, genres: (show.genres ?? []).filter((g) => typeof g === 'string'), image: show.image, station, from, to, live: from <= now });
  }
  return out.sort((a, b) => Number(b.live) - Number(a.live) || a.from - b.from || a.station.id.localeCompare(b.station.id));
}

/** The rail: shows on air now, then the ones starting within `aheadMs`.
 *  Empty when nobody is on: the rail hides. */
export function liveDjItems(
  data: DjShowsResponse,
  stations: readonly Station[],
  now = Date.now(),
  aheadMs = LIVE_DJ_AHEAD_MS,
  limit = LIVE_DJ_LIMIT,
): LiveDjItem[] {
  return djItems(data, stations, now)
    .filter((i) => i.from <= now + aheadMs)
    .slice(0, limit);
}

/** Shows for a search: the show or DJ, its genres or its station
 *  ("olly chubb", "jungle", "rinse"), as far ahead as the schedules reach. */
export function searchDjItems(
  data: DjShowsResponse,
  stations: readonly Station[],
  query: string,
  now = Date.now(),
  limit = LIVE_DJ_LIMIT,
): LiveDjItem[] {
  return djItems(data, stations, now)
    .filter((i) => matchesWords(`${i.title} ${i.genres.join(' ')} ${i.station.name}`, query))
    .slice(0, limit);
}
