/**
 * Plays per station, and where the most-played stations' listeners are,
 * for the station dashboard (docs/station-health.md, "Station dashboard").
 *
 *   GET /api/public/station-plays?days=30
 *
 * Every `play: <name>` path of the window with its count, busiest first.
 * The busiest STATION_COUNTRY_LIMIT also carry listener countries, one
 * GoatCounter `/stats/locations` call each (filtered to that station's
 * path), which is why the number is small and the answer cached for an
 * hour. Pure: the handler in index.ts does the fetching.
 */

import { PLAY_PREFIX, type HitLike } from './platforms';

/** Stations that get a per-country read. One GoatCounter call each; with
 *  the paged hits read this stays under a Worker's 50 subrequests. */
export const STATION_COUNTRY_LIMIT = 25;
/** Countries listed per station. */
export const STATION_COUNTRY_TOP = 5;
/** A country with fewer listeners than this on one station is left out:
 *  "one person in country X plays station Y" is nobody else's business. */
export const STATION_COUNTRY_MIN = 3;
/** Edge cache lifetime: the daily dashboard build is the main reader. */
export const STATION_PLAYS_TTL_S = 3600;

export interface PlayedStation {
  name: string;
  count: number;
  /** GoatCounter's id for the path; absent when the API sent none. */
  path_id?: number;
}

export interface CountryCount {
  code: string;
  count: number;
}

/** Every `play: ` path of the window, busiest first. */
export function playedStations(hits: HitLike[]): PlayedStation[] {
  return hits
    .filter((h) => h.path.startsWith(PLAY_PREFIX) && h.count > 0)
    .map((h) => ({ name: h.path.slice(PLAY_PREFIX.length).trim(), count: h.count, path_id: h.path_id }))
    .filter((s) => s.name)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** The countries worth publishing for one station: two-letter codes only
 *  (GoatCounter reports "(unknown)" for old native plays), at least
 *  STATION_COUNTRY_MIN listeners, the top few. */
export function listenerCountries(items: CountryCount[]): CountryCount[] {
  return items
    .filter((i) => /^[A-Z]{2}$/.test(i.code) && i.count >= STATION_COUNTRY_MIN)
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, STATION_COUNTRY_TOP)
    .map((i) => ({ code: i.code, count: i.count }));
}
