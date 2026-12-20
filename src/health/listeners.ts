/**
 * Listener figures for the top of the station dashboard: the same
 * numbers as the iOS app's stats screen, from the same Worker endpoint
 * (`/api/public/dashboard`). Pure: the page fetches, this shapes.
 */

import { dayLabel, playsView, type StatsPlatform, type PlatformsPayload, type PlaysView, type PublicLocationItem, type PublicTotals, type TopStationItem } from '../dashboard';

/** The parts of the Worker's dashboard payload this page reads. */
export interface ListenerPayload {
  range_days?: number;
  days?: string[];
  totals?: PublicTotals;
  top_stations?: { items?: TopStationItem[]; total?: number; distinct_stations?: number };
  platforms?: PlatformsPayload | null;
  app_store?: AppStorePayload | null;
  /** Site-wide visits by country (an iOS play counts once, like a visit). */
  locations?: { items?: PublicLocationItem[] };
  /** Countries of the iOS plays alone; null or missing when there are none. */
  locations_ios?: { items?: PublicLocationItem[] } | null;
}

interface AppStoreUnits {
  downloads: number;
  redownloads: number;
  updates: number;
}

/** iOS app figures from Apple's sales reports. An older Worker sends
 *  only the first two fields. */
export interface AppStorePayload {
  /** First downloads, all time. */
  downloads: number;
  /** Redownloads, all time. */
  redownloads?: number;
  /** Last day Apple reported, YYYY-MM-DD. */
  through: string;
  /** Earliest day with a download, update or redownload on record. */
  since?: string | null;
  recent?: AppStoreUnits & { days: number; deletions?: number };
  per_day?: Array<AppStoreUnits & { day: string; deletions?: number }>;
  /** Whether Apple's deletion counts are stored. A lower bound: only
   *  devices that share analytics are counted. */
  deletions_tracked?: boolean;
  countries?: Array<{ code: string; downloads: number; redownloads?: number }>;
}

export interface AppStoreView {
  through: string;
  recent: AppStoreUnits & { days: number; deletions?: number };
  days: Array<AppStoreUnits & { day: string; deletions?: number }>;
  /** Deletions are known for these days (they may all be 0). */
  deletions: boolean;
  /** Total downloads by App Store country, all time, most first. */
  countries: Array<{ cc: string; total: number; first: number; again: number }>;
}

/** Total downloads as App Store Connect counts them: first downloads
 *  and redownloads, without updates. */
export const totalDownloads = (u: { downloads: number; redownloads?: number }): number =>
  u.downloads + (u.redownloads ?? 0);

/** "30 Nov 2026" for a YYYY-MM-DD day. */
function sinceLabel(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(t)) return day;
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** The App Store charts' data; null until the Worker sends the detail. */
export function appStoreView(payload: ListenerPayload | null): AppStoreView | null {
  const a = payload?.app_store;
  if (!a?.recent || !a.per_day || a.per_day.length === 0) return null;
  return {
    through: a.through,
    recent: a.recent,
    days: a.per_day,
    deletions: a.deletions_tracked === true,
    countries: (a.countries ?? [])
      .map((c) => ({ cc: c.code, total: totalDownloads(c), first: c.downloads, again: c.redownloads ?? 0 }))
      .filter((c) => /^[A-Z]{2}$/.test(c.cc) && c.cc !== 'ZZ' && c.total > 0)
      .sort((x, y) => y.total - x.total || x.cc.localeCompare(y.cc)),
  };
}

export interface ListenerCountry {
  cc: string;
  web: number;
  ios: number;
}

/** Listener countries split into web and iOS, most listeners first: the
 *  site-wide list less the iOS one is the web side, as on the Stats
 *  sheet. Null when the Worker gave no country list. With `platform`
 *  set, only that side is counted and countries without it drop out. */
export function listenerCountries(
  payload: ListenerPayload | null,
  platform: StatsPlatform = 'all',
): { split: boolean; items: ListenerCountry[] } | null {
  const all = payload?.locations?.items;
  if (!all || all.length === 0) return null;
  const iosItems = payload?.locations_ios?.items ?? [];
  const onIos = new Map<string, number>();
  for (const loc of iosItems) {
    if (!loc.code) continue;
    const cc = loc.code.toUpperCase();
    onIos.set(cc, (onIos.get(cc) ?? 0) + loc.count);
  }
  const total = new Map<string, number>();
  for (const loc of all) {
    if (!loc.code) continue;
    const cc = loc.code.toUpperCase();
    total.set(cc, (total.get(cc) ?? 0) + loc.count);
  }
  const items = [...total].map(([cc, count]) => {
    const ios = Math.min(count, onIos.get(cc) ?? 0);
    return { cc, web: platform === 'ios' ? 0 : count - ios, ios: platform === 'web' ? 0 : ios };
  }).filter((c) => c.web + c.ios > 0);
  items.sort((a, b) => b.web + b.ios - (a.web + a.ios) || a.cc.localeCompare(b.cc));
  return { split: iosItems.length > 0, items };
}

export interface ListenerFigure {
  key: 'plays' | 'plays-long' | 'visits' | 'stations' | 'downloads';
  title: string;
  /** Null when the Worker gave no number. */
  value: number | null;
  sub: string;
  /** Web and iOS parts of `value`, when the Worker split them. */
  split?: { web: number; ios: number };
}

function viewOf(payload: ListenerPayload | null, limit: number, platform: StatsPlatform = 'all'): PlaysView {
  return playsView(
    {
      platforms: payload?.platforms,
      items: payload?.top_stations?.items ?? [],
      total: payload?.top_stations?.total ?? 0,
      distinct: payload?.top_stations?.distinct_stations ?? 0,
      days: payload?.days ?? [],
    },
    platform,
    limit,
  );
}

export interface ListenerCharts {
  /** Whether the Worker split the plays into web and iOS. */
  split: boolean;
  days: Array<{ day: string; label: string; web: number; ios: number }>;
  stations: Array<{ name: string; web: number; ios: number }>;
}

/** Plays per day and the most-played stations, as the retired Stats sheet drew them. */
export function listenerCharts(payload: ListenerPayload | null, topN = 10, platform: StatsPlatform = 'all'): ListenerCharts {
  const view = viewOf(payload, topN, platform);
  return {
    split: view.hasSplit,
    days: view.perDay.map((d) => ({ ...d, label: dayLabel(d.day, view.perDay.length) })),
    stations: view.stations.map((s) => ({ name: s.name, web: s.web, ios: s.ios })),
  };
}

/** The figures in display order. iOS downloads appear only once the
 *  Worker has a count, as on the iOS app's stats screen. */
export function listenerFigures(
  payload: ListenerPayload | null,
  fallbackDays = 7,
  /** The same payload over a longer window, for a second plays total. */
  long: ListenerPayload | null = null,
  longDays = 30,
): ListenerFigure[] {
  const days = payload?.range_days ?? fallbackDays;
  const view = viewOf(payload, 0);
  const n = (v: number): string => v.toLocaleString('en-US');
  const figures: ListenerFigure[] = [
    {
      key: 'plays',
      title: `Plays, last ${days} days`,
      value: view.plays > 0 ? view.plays : null,
      sub: view.hasSplit && view.plays > 0 ? `Web ${n(view.web)} · iOS ${n(view.ios)}` : 'Web and iOS app',
      split: view.hasSplit && view.plays > 0 ? { web: view.web, ios: view.ios } : undefined,
    },
    (() => {
      const lv = viewOf(long, 0);
      const days30 = long?.range_days ?? longDays;
      return {
        key: 'plays-long' as const,
        title: `Plays, last ${days30} days`,
        value: lv.plays > 0 ? lv.plays : null,
        sub: lv.hasSplit && lv.plays > 0 ? `Web ${n(lv.web)} · iOS ${n(lv.ios)}` : 'Web and iOS app',
        split: lv.hasSplit && lv.plays > 0 ? { web: lv.web, ios: lv.ios } : undefined,
      };
    })(),
    {
      key: 'visits',
      title: 'Website visits',
      // GoatCounter's total counts events (plays, errors) too; the
      // visits are what is left.
      value: payload?.totals ? Math.max(0, (payload.totals.total ?? 0) - (payload.totals.total_events ?? 0)) : null,
      sub: `Page loads of rrradio.org, last ${days} days`,
    },
    {
      key: 'stations',
      title: 'Stations played',
      value: view.stationsPlayed > 0 ? view.stationsPlayed : null,
      sub: `last ${days} days`,
    },
  ];
  const store = payload?.app_store;
  if (store?.downloads != null) {
    const recent = payload?.app_store?.recent;
    figures.push({
      key: 'downloads',
      title: 'iOS downloads',
      value: totalDownloads(store),
      sub: [
        store.since ? `since ${sinceLabel(store.since)}` : 'all time',
        ...(recent ? [`${n(totalDownloads(recent))} in the last ${recent.days} days`] : []),
      ].join(' · '),
    });
  }
  return figures;
}
