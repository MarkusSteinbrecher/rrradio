/**
 * Dashboard aggregation — pure reducer over the Worker payload for the
 * public stats sheet. The sheet mirrors what GoatCounter's own dashboard
 * shows for the same window (Visits + Locations) plus rrradio-specific
 * extras (top `play:` events).
 *
 * No more synthesized "station country" join against the local catalog,
 * no Listeners/Stations toggle, no per-country sparkline rollups. If you
 * find yourself wanting one of those again, ask whether it really is a
 * GC metric or whether you're inventing one — the entire point of the
 * recent rewrite was to stop drifting from what GC actually reports.
 */

export interface TopStationItem {
  name: string;
  count: number;
  /** Per-day plays in the requested window, oldest → newest. Same
   *  length as `DashboardData.days`. Optional because older worker
   *  builds didn't emit it — frontends should treat missing as
   *  "no sparkline available". */
  series?: number[];
}

export interface PublicLocationItem {
  code: string;
  name: string;
  count: number;
}

export interface PublicTotals {
  total?: number;
  total_events?: number;
  range_days?: number;
}

export interface DashboardData {
  /** Sum of every `play:` event GC has in the window — the worker
   *  returns this as `top_stations.total`, computed across the full
   *  matched-prefix list (not just the displayed top-N). */
  totalPlays: number;
  /** True distinct stations played. Worker computes from the unfiltered
   *  hits buffer; not capped by the top-N display limit. */
  totalStations: number;
  /** Visitor-country counts straight from GC `/stats/locations`. */
  byListenerCountry: Map<string, number>;
  /** Day labels (YYYY-MM-DD), oldest → newest. Used to label sparkline
   *  tooltips on the top-stations table. */
  days: string[];
}

export function aggregateDashboard(
  locations: PublicLocationItem[],
  playsTotal: number,
  distinctStations: number,
  days: string[] = [],
): DashboardData {
  const byListenerCountry = new Map<string, number>();
  for (const loc of locations) {
    if (!loc.code) continue;
    const cc = loc.code.toUpperCase();
    byListenerCountry.set(cc, (byListenerCountry.get(cc) ?? 0) + loc.count);
  }
  return {
    totalPlays: playsTotal,
    totalStations: distinctStations,
    byListenerCountry,
    days,
  };
}

// ─── Countries for the selected platform ────────────────────

export interface GeoView {
  /** Section heading. */
  title: string;
  /** What a row counts: site visits, or plays for the iOS list. */
  unit: 'Visits' | 'Plays';
  /** Rows to draw; null when the selection has no countries to show. */
  locations: PublicLocationItem[] | null;
}

/** The country list for one selector position. `all` is GoatCounter's
 *  site-wide list, which counts an iOS play once like any other visit.
 *  `ios` is the Worker's list for the iOS play events alone (null from
 *  an older Worker, or when no iOS play in the window has a country).
 *  `web` is the site-wide list less the iOS one. */
export function geoView(
  all: PublicLocationItem[],
  ios: PublicLocationItem[] | null | undefined,
  platform: StatsPlatform,
  hasSplit: boolean,
): GeoView {
  if (!hasSplit || platform === 'all') {
    return { title: 'Where listeners are', unit: 'Visits', locations: all };
  }
  if (platform === 'ios') {
    return {
      title: 'Where listeners are · iOS',
      unit: 'Plays',
      locations: ios && ios.length > 0 ? ios : null,
    };
  }
  const onIos = new Map<string, number>();
  for (const loc of ios ?? []) {
    const cc = loc.code.toUpperCase();
    onIos.set(cc, (onIos.get(cc) ?? 0) + loc.count);
  }
  const web = all
    .map((loc) => ({ ...loc, count: loc.count - (onIos.get(loc.code.toUpperCase()) ?? 0) }))
    .filter((loc) => loc.count > 0);
  return { title: 'Where listeners are · web', unit: 'Visits', locations: web };
}

// ─── Web / iOS split of the plays ───────────────────────────

/** What the sheet's selector can show. */
export type StatsPlatform = 'all' | 'web' | 'ios';

export interface PlatformStationItem {
  name: string;
  /** All plays, web and iOS together. */
  count: number;
  /** The part of `count` that came from the iOS app. */
  ios: number;
  series?: number[];
  ios_series?: number[];
}

/** `platforms` block of the Worker's dashboard payload (worker/src/platforms.ts). */
export interface PlatformsPayload {
  totals: { all: number; ios: number };
  distinct: { all: number; ios: number; web: number };
  plays_per_day: { all: number[]; ios: number[] };
  stations: PlatformStationItem[];
}

export interface PlaysViewStation {
  name: string;
  web: number;
  ios: number;
  /** Plays shown for the selected platform: `web + ios`. */
  plays: number;
}

export interface PlaysView {
  /** False when the Worker sent no split (older build): everything is
   *  shown as one undivided count and the selector has nothing to do. */
  hasSplit: boolean;
  /** The platform actually shown; 'all' whenever there is no split. */
  platform: StatsPlatform;
  plays: number;
  web: number;
  ios: number;
  stationsPlayed: number;
  perDay: Array<{ day: string; web: number; ios: number }>;
  stations: PlaysViewStation[];
}

export interface PlaysInput {
  platforms?: PlatformsPayload | null;
  items: TopStationItem[];
  total: number;
  distinct: number;
  days: string[];
}

/** The plays numbers for one selector position. A side that is not
 *  selected is zero everywhere, so the renderer draws what it is given
 *  and never has to know which position is active. */
export function playsView(input: PlaysInput, platform: StatsPlatform, limit = 25): PlaysView {
  const { platforms, days } = input;
  if (!platforms) {
    const perDay = days.map((day, i) => ({
      day,
      web: input.items.reduce((n, it) => n + (it.series?.[i] ?? 0), 0),
      ios: 0,
    }));
    return {
      hasSplit: false,
      platform: 'all',
      plays: input.total,
      web: input.total,
      ios: 0,
      stationsPlayed: input.distinct,
      perDay,
      stations: input.items
        .slice(0, limit)
        .map((it) => ({ name: it.name, web: it.count, ios: 0, plays: it.count })),
    };
  }

  const showWeb = platform !== 'ios';
  const showIos = platform !== 'web';
  const web = showWeb ? Math.max(0, platforms.totals.all - platforms.totals.ios) : 0;
  const ios = showIos ? platforms.totals.ios : 0;
  const stations = platforms.stations
    .filter((s) => typeof s.name === 'string' && s.name.length > 0)
    .map((s) => {
      const w = showWeb ? Math.max(0, s.count - s.ios) : 0;
      const i = showIos ? s.ios : 0;
      return { name: s.name, web: w, ios: i, plays: w + i };
    })
    .filter((s) => s.plays > 0)
    .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name))
    .slice(0, limit);
  const perDay = days.map((day, i) => {
    const all = platforms.plays_per_day.all[i] ?? 0;
    const onIos = platforms.plays_per_day.ios[i] ?? 0;
    return { day, web: showWeb ? Math.max(0, all - onIos) : 0, ios: showIos ? onIos : 0 };
  });
  return {
    hasSplit: true,
    platform,
    plays: web + ios,
    web,
    ios,
    stationsPlayed: platforms.distinct[platform],
    perDay,
    stations,
  };
}

// ─── Day axis of the plays chart ────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface MonthGroup<T extends { day: string }> {
  /** `YYYY-MM`. */
  key: string;
  /** Short month name, shown under the group's days. */
  label: string;
  days: T[];
}

/** Consecutive days (`YYYY-MM-DD`, oldest first) gathered by month, so
 *  the chart can name each month once and draw a line where it turns. */
export function monthGroups<T extends { day: string }>(perDay: T[]): Array<MonthGroup<T>> {
  const groups: Array<MonthGroup<T>> = [];
  for (const d of perDay) {
    const key = d.day.slice(0, 7);
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = { key, label: MONTHS[Number(d.day.slice(5, 7)) - 1] ?? key, days: [] };
      groups.push(group);
    }
    group.days.push(d);
  }
  return groups;
}

/** Day-of-month under a bar. A short window labels every day; a long
 *  one labels the 1st and every fifth day, since thirty labels do not
 *  fit a phone. */
export function dayLabel(day: string, windowDays: number): string {
  const n = Number(day.slice(8, 10));
  if (!Number.isInteger(n) || n < 1) return '';
  if (windowDays <= 10) return String(n);
  return n === 1 || n % 5 === 0 ? String(n) : '';
}

// ─── Links out of the sheet ─────────────────────────────────

export interface SheetLinks<S> {
  /** Catalog station for a played name, lower-cased and trimmed. */
  stationByName: Map<string, S>;
  /** Countries that have at least one station to browse. */
  countries: Set<string>;
}

/** What the sheet's rows can link to. A played name the catalog no
 *  longer carries, or a country with no stations, stays plain text. */
export function sheetLinks<S extends { name: string; country?: string }>(stations: S[]): SheetLinks<S> {
  const stationByName = new Map<string, S>();
  const countries = new Set<string>();
  for (const s of stations) {
    const key = s.name.trim().toLowerCase();
    if (key && !stationByName.has(key)) stationByName.set(key, s);
    if (s.country) countries.add(s.country.toUpperCase());
  }
  return { stationByName, countries };
}
