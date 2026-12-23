/**
 * Stations on the live dial of the /ios page.
 *
 * ios/dial-stations.json is the hand-picked list (name, city, time zone, logo).
 * vite.config.ts joins it with the published catalog when the page is built, so
 * the dial plays the catalog's current stream address, and a station that has
 * left the catalog leaves the dial. `stream` in the list overrides the catalog.
 */

import { readFileSync } from 'node:fs';

export function joinDialStations(picks, catalog) {
  const byId = new Map(catalog.map((s) => [s.id, s]));
  return picks.flatMap((pick) => {
    const station = byId.get(pick.id);
    if (!station) return [];
    return [{ ...pick, stream: pick.stream ?? station.streamUrl }];
  });
}

export function loadDialStations(picksPath, catalogPath) {
  const picks = JSON.parse(readFileSync(picksPath, 'utf8'));
  const doc = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const dial = joinDialStations(picks, Array.isArray(doc) ? doc : doc.stations);
  if (dial.length === 0) throw new Error('dial-stations: no dial station is in the catalog');
  return dial;
}
