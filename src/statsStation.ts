/**
 * Which stations may be named in statistics (#892).
 *
 * A station's name leaves the browser only when the station is in the
 * published catalog. Stations the user added (`custom-…` ids) carry a
 * name the user typed, and Radio Browser search results outside the
 * catalog say what the user searched for; neither is ever sent. Mirrors
 * the iOS rule ("Stations you added yourself are never sent").
 *
 * Until the catalog has loaded no station is known to be in it, so
 * nothing is named: the guard fails closed.
 */

import type { Station } from './types';

/** The station's name when it may be sent, else null. */
export function statsStationName(
  station: Pick<Station, 'id' | 'name'>,
  isCatalogStation: (id: string) => boolean,
): string | null {
  if (!station.id || !station.name) return null;
  return isCatalogStation(station.id) ? station.name : null;
}
