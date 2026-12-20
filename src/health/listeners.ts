/**
 * Listener figures for the top of the station dashboard: the same
 * numbers as the iOS app's stats screen, from the same Worker endpoint
 * (`/api/public/dashboard`). Pure: the page fetches, this shapes.
 */

import { dayLabel, playsView, type PlatformsPayload, type PlaysView, type PublicLocationItem, type PublicTotals, type TopStationItem } from '../dashboard';

/** The parts of the Worker's dashboard payload this page reads. */
export interface ListenerPayload {
  range_days?: number;
  days?: string[];
  totals?: PublicTotals;
  top_stations?: { items?: TopStationItem[]; total?: number; distinct_stations?: number };
  platforms?: PlatformsPayload | null;
  app_store?: { downloads: number; through: string } | null;
  /** Site-wide visits by country (an iOS play counts once, like a visit). */
  locations?: { items?: PublicLocationItem[] };
  /** Countries of the iOS plays alone; null or missing when there are none. */
  locations_ios?: { items?: PublicLocationItem[] } | null;
}

export interface ListenerCountry {
  cc: string;
  web: number;
  ios: number;
}

/** Listener countries split into web and iOS, most listeners first: the
 *  site-wide list less the iOS one is the web side, as on the Stats
 *  sheet. Null when the Worker gave no country list. */
export function listenerCountries(payload: ListenerPayload | null): { split: boolean; items: ListenerCountry[] } | null {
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
    return { cc, web: count - ios, ios };
  });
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

function viewOf(payload: ListenerPayload | null, limit: number): PlaysView {
  return playsView(
    {
      platforms: payload?.platforms,
      items: payload?.top_stations?.items ?? [],
      total: payload?.top_stations?.total ?? 0,
      distinct: payload?.top_stations?.distinct_stations ?? 0,
      days: payload?.days ?? [],
    },
    'all',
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
export function listenerCharts(payload: ListenerPayload | null, topN = 10): ListenerCharts {
  const view = viewOf(payload, topN);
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
  const downloads = payload?.app_store?.downloads;
  if (downloads != null) {
    figures.push({ key: 'downloads', title: 'iOS downloads', value: downloads, sub: 'all time' });
  }
  return figures;
}
