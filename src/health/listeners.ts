/**
 * Listener figures for the top of the station dashboard: the same
 * numbers as the app's Stats sheet, from the same Worker endpoint
 * (`/api/public/dashboard`). Pure: the page fetches, this shapes.
 */

import { playsView, type PlatformsPayload, type PublicTotals, type TopStationItem } from '../dashboard';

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

/** The figures in display order. iOS downloads appear only once the
 *  Worker has a count, as on the Stats sheet. */
export function listenerFigures(payload: ListenerPayload | null, fallbackDays = 7): ListenerFigure[] {
  const days = payload?.range_days ?? fallbackDays;
  const view = playsView(
    {
      platforms: payload?.platforms,
      items: payload?.top_stations?.items ?? [],
      total: payload?.top_stations?.total ?? 0,
      distinct: payload?.top_stations?.distinct_stations ?? 0,
      days: payload?.days ?? [],
    },
    'all',
  );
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
