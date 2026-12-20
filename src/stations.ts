import { BUILTIN_STATIONS, loadBuiltinStations } from './builtins';
import { findGenre } from './genre-taxonomy';
import { normalizeStreamUrl, radioBrowser } from './radioBrowser';
import { loadRbBindings, preferCurated } from './rbBindings';
import type { Station } from './types';

/** Hide Radio Browser rows that point at a stream URL we already curate:
 *  a curated station's own address or any of its stream variants.
 *  Without this filter, searching e.g. "Kontrafunk" surfaces both our
 *  curated entry and the RB record(s) for the same stream — the user
 *  ends up seeing the same station several times under different cards. */
export function hideCuratedCollisions(stations: Station[], curatedStations: readonly Station[] = BUILTIN_STATIONS): Station[] {
  if (curatedStations.length === 0) return stations;
  const curated = new Set<string>();
  for (const s of curatedStations) {
    curated.add(normalizeStreamUrl(s.streamUrl));
    for (const v of s.streams ?? []) curated.add(normalizeStreamUrl(v.url));
  }
  return stations.filter((s) => !curated.has(normalizeStreamUrl(s.streamUrl)));
}

/** Radio Browser results as search shows them: rows for a stream the
 *  catalog already plays are hidden, and a row for a Radio Browser record
 *  a catalog station is bound to becomes that station (#895). The
 *  bindings map is only fetched once there are results to check. */
async function curatedView(results: Station[]): Promise<Station[]> {
  const visible = hideCuratedCollisions(results);
  if (visible.length === 0) return visible;
  const [bindings, curated] = await Promise.all([loadRbBindings(), loadBuiltinStations()]);
  return preferCurated(visible, bindings, curated);
}

/**
 * Offline / API-down fallback only. The primary catalog comes from
 * Radio Browser via {@link fetchStations} and {@link searchStations}.
 */
export const SEED_STATIONS: Station[] = [
  {
    id: 'soma-groove-salad',
    name: 'SomaFM — Groove Salad',
    streamUrl: 'https://ice2.somafm.com/groovesalad-128-mp3',
    homepage: 'https://somafm.com/groovesalad/',
    tags: ['ambient', 'downtempo'],
  },
  {
    id: 'soma-drone-zone',
    name: 'SomaFM — Drone Zone',
    streamUrl: 'https://ice2.somafm.com/dronezone-128-mp3',
    homepage: 'https://somafm.com/dronezone/',
    tags: ['ambient'],
  },
  {
    id: 'soma-deep-space-one',
    name: 'SomaFM — Deep Space One',
    streamUrl: 'https://ice2.somafm.com/deepspaceone-128-mp3',
    homepage: 'https://somafm.com/deepspaceone/',
    tags: ['ambient', 'space'],
  },
];

export const PAGE_SIZE = 60;

/** Loosen tightly-bound letter↔digit queries before sending to Radio
 *  Browser. RB does substring matching on station names, which usually
 *  carry a space between brand letters and a channel number ("WDR 5",
 *  "Antenne 1", "FFH 80er"). Without this transform a user typing
 *  "WDR5" with no space gets nothing. We only insert spaces at letter↔
 *  digit boundaries when the query has no whitespace at all — if the
 *  user already used spaces, trust them. */
export function looseSearchQuery(q: string | undefined): string | undefined {
  if (!q) return q;
  const trimmed = q.trim();
  if (!trimmed || /\s/.test(trimmed)) return trimmed;
  const transformed = trimmed
    .replace(/([a-zäöüß])(\d)/gi, '$1 $2')
    .replace(/(\d)([a-zäöüß])/gi, '$1 $2');
  return transformed === trimmed ? trimmed : transformed;
}

export async function fetchStations(offset = 0): Promise<Station[]> {
  try {
    const stations = await radioBrowser.searchStations({
      limit: PAGE_SIZE,
      offset,
      order: 'votes',
      reverse: true,
    });
    // SEED_STATIONS is the offline fallback; only use it for the
    // first page when Radio Browser returned nothing.
    if (stations.length > 0) return await curatedView(stations);
    return offset === 0 ? SEED_STATIONS : [];
  } catch {
    return offset === 0 ? SEED_STATIONS : [];
  }
}

export interface StationFilter {
  query?: string;
  tag?: string;
  countryCode?: string;
  offset?: number;
}

/** Inputs that drive the Browse view's search params. The fields mirror
 *  the Browse-tab UI state in main.ts; pulled into a typed shape so the
 *  filter-construction logic can live as a pure function (and so
 *  runQuery + loadMore are guaranteed to use the same params, which is
 *  the bug audit #70 fixed). */
export interface BrowseInputs {
  /** Raw search-box value, not yet trimmed. */
  query: string;
  /** `'all'` or a tag slug. `'all'` means "no genre filter". */
  activeTag: string;
  /** `'all'` or an ISO 3166-1 alpha-2 country code. */
  activeCountry: string;
  /** Browse sub-mode: `'news'` adds `tag=news`; `'played'` is a local
   *  view (no RB call needed); `null` is the default home view. */
  browseMode: 'played' | 'news' | null;
}

/** Build the StationFilter and hasAnyFilter signal that the Browse
 *  page sends to RB. Pure — every read happens in one place, so
 *  runQuery and loadMore can never drift out of sync.
 *
 *  The genre id (e.g. `hiphop`) maps to a single RB tag string
 *  (e.g. `hip hop`) via the taxonomy. RB does substring matching
 *  server-side, so picking the most-common form of the tag also
 *  catches the synonyms (`hip-hop`, `hiphop`). */
export function composeBrowseFilter(
  inputs: BrowseInputs,
  opts: { offset?: number } = {},
): { filter: StationFilter; hasAnyFilter: boolean } {
  const query = inputs.query.trim();
  // News mode replaces any user-picked genre with `news` — same
  // precedence runQuery used before extraction.
  const genreId = inputs.browseMode === 'news' ? 'news' : inputs.activeTag;
  const genre = findGenre(genreId);
  const tag = genre?.rbTag;
  const countryCode = inputs.activeCountry === 'all' ? undefined : inputs.activeCountry;
  return {
    filter: {
      query: query || undefined,
      tag,
      countryCode,
      offset: opts.offset,
    },
    hasAnyFilter: !!(query || tag || countryCode),
  };
}

export async function searchStations(filter: StationFilter): Promise<Station[]> {
  const hasFilter = !!(filter.query || filter.tag || filter.countryCode);
  if (!hasFilter) return fetchStations(filter.offset);
  try {
    const stations = await radioBrowser.searchStations({
      name: looseSearchQuery(filter.query),
      tag: filter.tag,
      countrycode: filter.countryCode,
      limit: PAGE_SIZE,
      offset: filter.offset,
    });
    return await curatedView(stations);
  } catch {
    return [];
  }
}
