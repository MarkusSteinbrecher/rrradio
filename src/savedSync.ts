import { getLists, setLists } from './lists';
import { normalizeStreamUrl } from './radioBrowser';
import { loadRbBindings, type RbBindings } from './rbBindings';
import { getCustom, getFavorites, getRecents, setFavorites, setRecents } from './storage';
import type { Station } from './types';

/**
 * Saved stations follow the catalog. Favorites, recents and lists store a
 * copy of each station as it was when saved, so a later catalog change (a
 * new stream after the old one died, a logo, a metadata source) never
 * reached them. Once the catalog has loaded, each saved copy is replaced
 * by the catalog's current record:
 *
 *  - same id: the catalog record;
 *  - a Radio Browser record the catalog carries as a station of its own
 *    (bound to it in `rb-bindings.json`, or same stream address as the
 *    station's own or one of its variants): that catalog station.
 *
 * Custom stations and saved stations the catalog does not carry stay as
 * they are, also when the catalog later drops a station.
 */

export interface CatalogLookup {
  byId: ReadonlyMap<string, Station>;
  byStream: ReadonlyMap<string, Station>;
}

export function catalogLookup(catalog: readonly Station[]): CatalogLookup {
  const byId = new Map<string, Station>();
  const byStream = new Map<string, Station>();
  const add = (url: string, s: Station): void => {
    const key = normalizeStreamUrl(url);
    if (!byStream.has(key)) byStream.set(key, s);
  };
  for (const s of catalog) {
    byId.set(s.id, s);
    add(s.streamUrl, s);
    for (const v of s.streams ?? []) add(v.url, s);
  }
  return { byId, byStream };
}

/** Saved stations the by-id and by-address rules cannot place: only for
 *  these is the bindings map worth fetching. */
export function hasUnmatched(
  saved: readonly Station[],
  lookup: CatalogLookup,
  customIds: ReadonlySet<string>,
): boolean {
  return saved.some(
    (s) =>
      !customIds.has(s.id) &&
      !lookup.byId.has(s.id) &&
      !lookup.byStream.has(normalizeStreamUrl(s.streamUrl)),
  );
}

/** `saved` with each station replaced by its catalog record, order kept.
 *  A copy whose catalog station is already in the list is dropped.
 *  Returns the same array when nothing changed. */
export function refreshSaved(
  saved: readonly Station[],
  lookup: CatalogLookup,
  customIds: ReadonlySet<string>,
  bindings: RbBindings = {},
): readonly Station[] {
  let changed = false;
  const resolved = saved.map((s) => {
    if (customIds.has(s.id)) return s;
    const bound = Object.hasOwn(bindings, s.id) ? lookup.byId.get(bindings[s.id]) : undefined;
    const fresh =
      lookup.byId.get(s.id) ?? bound ?? lookup.byStream.get(normalizeStreamUrl(s.streamUrl));
    if (!fresh || JSON.stringify(fresh) === JSON.stringify(s)) return s;
    changed = true;
    return fresh;
  });
  if (!changed) return saved;
  const seen = new Set<string>();
  return resolved.filter((s) => !seen.has(s.id) && seen.add(s.id));
}

/** Refresh favorites, recents and lists in storage against `catalog`.
 *  Resolves to true when anything was rewritten. */
export async function syncSavedStations(catalog: readonly Station[]): Promise<boolean> {
  if (catalog.length === 0) return false;
  const favorites = getFavorites();
  const recents = getRecents();
  const lists = getLists();
  const all = [...favorites, ...recents, ...lists.flatMap((l) => l.stations)];
  if (all.length === 0) return false;

  const lookup = catalogLookup(catalog);
  const customIds = new Set(getCustom().map((s) => s.id));
  const bindings = hasUnmatched(all, lookup, customIds) ? await loadRbBindings() : {};
  const refresh = (list: readonly Station[]): readonly Station[] =>
    refreshSaved(list, lookup, customIds, bindings);

  let changed = false;
  const nextFavorites = refresh(favorites);
  if (nextFavorites !== favorites) {
    setFavorites([...nextFavorites]);
    changed = true;
  }
  const nextRecents = refresh(recents);
  if (nextRecents !== recents) {
    setRecents([...nextRecents]);
    changed = true;
  }
  let listsChanged = false;
  const nextLists = lists.map((l) => {
    const stations = refresh(l.stations);
    if (stations === l.stations) return l;
    listsChanged = true;
    return { ...l, stations: [...stations] };
  });
  if (listsChanged) {
    setLists(nextLists);
    changed = true;
  }
  return changed;
}
