import type { SportGame } from './sport-events';
import type { Station } from './types';

/** RAC1 (Catalonia): every Barça and Espanyol game in full. The Worker
 *  reads the station's schedule page and answers with the week's games
 *  (worker/src/rac1.ts). Pure helper here, fetch glue in src/builtins.ts. */

export interface Rac1Event {
  station?: string;
  title?: string;
  subtitle?: string;
  /** ISO 8601, UTC. */
  start?: string;
  end?: string;
}

export interface Rac1Response {
  events?: Rac1Event[];
}

/** The catalog stations of the Worker's station keys. */
export const RAC1_STATION_IDS: Record<string, string> = { rac1: 'es-rac1', rac1plus: 'es-rac1-1' };

export function rac1Games(data: Rac1Response, stationById: (id: string) => Station | undefined): SportGame[] {
  const out: SportGame[] = [];
  for (const e of data.events ?? []) {
    const station = stationById(RAC1_STATION_IDS[e.station ?? ''] ?? '');
    const from = Date.parse(e.start ?? '');
    const to = Date.parse(e.end ?? '');
    const title = (e.title ?? '').trim();
    if (!station || !title || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    out.push({ title, subtitle: e.subtitle?.trim() || undefined, sport: 'football', station, from, to });
  }
  return out;
}
