import type { Station } from './types';

/**
 * Radio Browser bindings: which Radio Browser record (`stationuuid`) a
 * published catalog station is bound to. A raw search result for a bound
 * record is the same station the catalog already curates — usually with a
 * better stream — so search shows the curated station instead (#895).
 *
 * The map is `rb-bindings.json`, built from data/stations.yaml by the
 * Vite build (tools/lib/rb-bindings.mjs). It is fetched once, the first
 * time a Radio Browser search returns results — never at boot.
 */
export type RbBindings = Readonly<Record<string, string>>;

/**
 * Swap each Radio Browser result bound to a catalog station for that
 * station, once. A raw result's `id` is its `stationuuid`. Order is kept;
 * a second result resolving to the same catalog station is dropped.
 * Unbound results, and bound ones whose station is not in `curated`,
 * pass through untouched.
 */
export function preferCurated(
  results: readonly Station[],
  bindings: RbBindings,
  curated: readonly Station[],
): Station[] {
  const byId = new Map<string, Station>();
  for (const s of curated) byId.set(s.id, s);
  const seen = new Set<string>();
  const out: Station[] = [];
  for (const raw of results) {
    const boundId = Object.hasOwn(bindings, raw.id) ? bindings[raw.id] : undefined;
    const station = (boundId !== undefined ? byId.get(boundId) : undefined) ?? raw;
    if (seen.has(station.id)) continue;
    seen.add(station.id);
    out.push(station);
  }
  return out;
}

/** Drop results already listed elsewhere on the page (same id), so a
 *  curated station that also matches the local search shows once. */
export function withoutListed(results: readonly Station[], listed: readonly Station[]): Station[] {
  if (listed.length === 0) return [...results];
  const ids = new Set(listed.map((s) => s.id));
  return results.filter((s) => !ids.has(s.id));
}

function isBindings(value: unknown): value is RbBindings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((v) => typeof v === 'string');
}

let bindingsPromise: Promise<RbBindings> | null = null;

/** Same-origin fetch of the map, shared by every caller. A failed load
 *  resolves to an empty map (search then shows the raw results, as it
 *  did before) and is retried on the next search. */
export function loadRbBindings(): Promise<RbBindings> {
  if (bindingsPromise) return bindingsPromise;
  const attempt = (async (): Promise<RbBindings> => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}rb-bindings.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: unknown = await res.json();
      if (!isBindings(data)) throw new Error('unexpected shape');
      return data;
    } catch {
      bindingsPromise = null;
      return {};
    }
  })();
  bindingsPromise = attempt;
  return attempt;
}
