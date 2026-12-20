/**
 * Listener figures for the top of the station dashboard: the same
 * numbers as the app's Stats sheet, from the same Worker endpoint
 * (`/api/public/dashboard`). Pure: the page fetches, this shapes.
 */

import { dayLabel, playsView, type PlatformsPayload, type PlaysView, type PublicTotals, type TopStationItem } from '../dashboard';

/** The parts of the Worker's dashboard payload this page reads. */
export interface ListenerPayload {
  range_days?: number;
  days?: string[];
  totals?: PublicTotals;
  top_stations?: { items?: TopStationItem[]; total?: number; distinct_stations?: number };
  platforms?: PlatformsPayload | null;
  app_store?: { downloads: number; through: string } | null;
}

export interface ListenerFigure {
  key: 'plays' | 'visits' | 'stations' | 'downloads';
  title: string;
  /** Null when the Worker gave no number. */
  value: number | null;
  sub: string;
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

/** Plays per day and the most-played stations, as the Stats sheet draws them. */
export function listenerCharts(payload: ListenerPayload | null, topN = 10): ListenerCharts {
  const view = viewOf(payload, topN);
  return {
    split: view.hasSplit,
    days: view.perDay.map((d) => ({ ...d, label: dayLabel(d.day, view.perDay.length) })),
    stations: view.stations.map((s) => ({ name: s.name, web: s.web, ios: s.ios })),
  };
}

/** The figures in display order. iOS downloads appear only once the
 *  Worker has a count, as on the Stats sheet. */
export function listenerFigures(payload: ListenerPayload | null, fallbackDays = 7): ListenerFigure[] {
  const days = payload?.range_days ?? fallbackDays;
  const view = viewOf(payload, 0);
  const n = (v: number): string => v.toLocaleString('en-US');
  const figures: ListenerFigure[] = [
    {
      key: 'plays',
      title: `Plays, last ${days} days`,
      value: view.plays > 0 ? view.plays : null,
      sub: view.hasSplit && view.plays > 0 ? `Web ${n(view.web)} · iOS ${n(view.ios)}` : 'Web and iOS app',
    },
    {
      key: 'visits',
      title: 'Web visits',
      value: payload?.totals?.total ?? null,
      sub: `last ${days} days`,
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
