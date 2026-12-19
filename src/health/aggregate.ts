/**
 * Counts behind the dashboard's key figures and panels. Pure — no DOM.
 * Each takes already-filtered rows (filters.ts decides which).
 */

import type { HealthRow } from './model';
import { grade, needsAttention } from './score';

export interface CountryCount {
  cc: string;
  total: number;
  good: number;
  weak: number;
  bad: number;
}

/** Stream verdicts per station country, biggest first. Unchecked rows
 *  count in `total` only, so total ≥ good + weak + bad. */
export function byCountry(rows: readonly HealthRow[]): CountryCount[] {
  const map = new Map<string, CountryCount>();
  for (const r of rows) {
    const cc = r.cc || '';
    let c = map.get(cc);
    if (!c) map.set(cc, (c = { cc, total: 0, good: 0, weak: 0, bad: 0 }));
    c.total += 1;
    const g = grade(r, 'stream');
    if (g !== 'skip') c[g] += 1;
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.cc.localeCompare(b.cc));
}

export interface PlayFigures {
  /** Plays on these stations in the stats window. */
  plays: number;
  /** Stations with at least one play. */
  played: number;
  /** Plays on stations whose stream was checked, and on those that play. */
  playsChecked: number;
  playsOnPlaying: number;
  /** Played stations whose stream fails today, and their plays. */
  playedFailing: number;
  playsOnFailing: number;
  /** Played stations with anything weak or bad. */
  playedNeedingWork: number;
}

/** How listening meets station health: the figures that say where a fix
 *  reaches the most listeners. */
export function playFigures(rows: readonly HealthRow[]): PlayFigures {
  const out: PlayFigures = { plays: 0, played: 0, playsChecked: 0, playsOnPlaying: 0, playedFailing: 0, playsOnFailing: 0, playedNeedingWork: 0 };
  for (const r of rows) {
    if (r.plays <= 0) continue;
    out.plays += r.plays;
    out.played += 1;
    const g = grade(r, 'stream');
    if (g !== 'skip') out.playsChecked += r.plays;
    if (g === 'good') out.playsOnPlaying += r.plays;
    if (g === 'bad') {
      out.playedFailing += 1;
      out.playsOnFailing += r.plays;
    }
    if (needsAttention(r)) out.playedNeedingWork += 1;
  }
  return out;
}
