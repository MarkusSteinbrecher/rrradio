/**
 * Radio Browser bindings map: `{ "<stationuuid>": "<catalog id>" }` for
 * every published catalog station bound to a Radio Browser record.
 *
 * The web search uses it to show the curated station in place of the raw
 * Radio Browser result for the same record (#895). `public/stations.json`
 * does not carry `stationuuid`; the binding lives in `data/stations.yaml`.
 *
 * The map is never committed: `vite.config.ts` builds it from the YAML at
 * build time (emitted as `rb-bindings.json`) and on demand in the dev
 * server, so it cannot drift from the catalog a deploy publishes.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** Statuses that publish into the bundled catalog (same set as
 *  tools/build-catalog.mjs). */
export const PUBLISHABLE = new Set(['working', 'stream-only', 'icy-only']);

/**
 * Pure: derive the uuid → catalog-id map.
 *
 * @param {Array<{id?: unknown, status?: unknown, stationuuid?: unknown}>} yamlStations
 *   Entries of data/stations.yaml.
 * @param {Iterable<string>} publishedIds
 *   Ids present in public/stations.json. A binding whose station is not
 *   published there is dropped.
 * @param {Array<{canonicalId: string, members: Array<{id: string}>}>} [dedupGroups]
 *   Groups of public/dedup-report.json. A station the catalog collapse
 *   folded into another publishes under the group's canonical id.
 * @returns {Record<string, string>} sorted by uuid, for stable output.
 */
export function computeRbBindings(yamlStations, publishedIds, dedupGroups = []) {
  const published = publishedIds instanceof Set ? publishedIds : new Set(publishedIds);
  const canonical = new Map();
  for (const g of dedupGroups) {
    for (const m of g.members ?? []) canonical.set(m.id, g.canonicalId);
  }
  const pairs = [];
  for (const s of yamlStations) {
    if (typeof s?.stationuuid !== 'string' || typeof s.id !== 'string') continue;
    if (!PUBLISHABLE.has(s.status)) continue;
    const uuid = s.stationuuid.trim().toLowerCase();
    if (!uuid) continue;
    const id = published.has(s.id) ? s.id : canonical.get(s.id);
    if (!id || !published.has(id)) continue;
    pairs.push([uuid, id]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return Object.fromEntries(pairs);
}

/** Read the three inputs from a checkout and derive the map. */
export function loadRbBindings(root) {
  const yamlStations = parseYaml(readFileSync(join(root, 'data/stations.yaml'), 'utf8'));
  if (!Array.isArray(yamlStations)) throw new Error('data/stations.yaml: expected a list');
  const catalog = JSON.parse(readFileSync(join(root, 'public/stations.json'), 'utf8'));
  if (!Array.isArray(catalog.stations)) throw new Error('public/stations.json: stations[] not found');
  let groups = [];
  try {
    groups = JSON.parse(readFileSync(join(root, 'public/dedup-report.json'), 'utf8')).groups ?? [];
  } catch {
    // No collapse report: folded stations simply get no binding.
  }
  return computeRbBindings(
    yamlStations,
    catalog.stations.map((s) => s.id),
    groups,
  );
}
