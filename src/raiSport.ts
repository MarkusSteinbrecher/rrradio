import { titleCase } from './format';
import type { SportGame } from './sport-events';
import type { Station } from './types';

/** Rai Radio 1 (Italy): Serie A on the radio. The programme guide is
 *  open JSON, one day per call, and names the fixture in brackets:
 *  "SERIE A - ANTICIPO CAMPIONATO (FROSINONE - INTER)". The conference
 *  show "Tutto il calcio minuto per minuto" has no single fixture and is
 *  listed as itself. Pure helpers here, fetch glue in src/builtins.ts. */

export const RAI_RADIO1_STATION_ID = 'builtin-rai-radio-1';
/** `<base>/DD-MM-YYYY.json` */
export const RAI_RADIO1_GUIDE = 'https://www.raiplaysound.it/palinsesto/app/rai-radio-1';
/** Days of guide to read, today included. The guide reaches about a week. */
export const RAI_SPORT_DAYS = 7;

export interface RaiGuideEvent {
  name?: string;
  /** "05/12/2026", Rome time. */
  date?: string;
  /** "14:50" */
  hour?: string;
  /** "02:10:00" */
  duration?: string;
}

export interface RaiGuideDay {
  events?: RaiGuideEvent[];
}

const COMPETITION = /SERIE [AB]|COPPA ITALIA|SUPERCOPPA|CHAMPIONS LEAGUE|EUROPA LEAGUE|CONFERENCE LEAGUE|NATIONS LEAGUE|QUALIFICAZIONI \S+|MONDIALI|EUROPEI/gi;
const CONFERENCE = /^TUTTO IL CALCIO MINUTO PER MINUTO/i;

/** A wall-clock time in a time zone as a UTC instant. */
export function zonedMs(y: number, mo: number, d: number, h: number, mi: number, timeZone: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(guess);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const shown = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  return guess - (shown - guess);
}

/** A football broadcast out of a guide row, or null. */
export function raiSportEvent(name: string): { title: string; subtitle?: string } | null {
  const text = name.replace(/\s+/g, ' ').trim();
  const leagues = text.replace(/\(.*$/, '').match(COMPETITION) ?? [];
  // With two leagues in the name ("… SERIE B SERIE A - ANTICIPO (…)"),
  // the one right before the fixture is the fixture's.
  const league = leagues.length > 0 ? titleCase(leagues[leagues.length - 1]) : undefined;
  const fixture = /\(\s*([^()]+?)\s+-\s+([^()]+?)\s*\)\s*$/.exec(text);
  if (fixture) return { title: `${titleCase(fixture[1])} – ${titleCase(fixture[2])}`, subtitle: league };
  if (CONFERENCE.test(text) && !/^segue /i.test(text)) return { title: 'Tutto il calcio minuto per minuto', subtitle: league };
  return null;
}

/** The football broadcasts of the given guide days. */
export function raiSportGames(days: readonly RaiGuideDay[], station: Station): SportGame[] {
  const out: SportGame[] = [];
  const seen = new Set<number>();
  for (const day of days) {
    for (const e of day.events ?? []) {
      const event = raiSportEvent(e.name ?? '');
      const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(e.date ?? '');
      const h = /^(\d{1,2}):(\d{2})$/.exec(e.hour ?? '');
      const len = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(e.duration ?? '');
      if (!event || !d || !h || !len) continue;
      const from = zonedMs(Number(d[3]), Number(d[2]), Number(d[1]), Number(h[1]), Number(h[2]), 'Europe/Rome');
      const to = from + (Number(len[1]) * 3600 + Number(len[2]) * 60 + Number(len[3])) * 1000;
      if (!Number.isFinite(from) || to <= from || seen.has(from)) continue;
      seen.add(from);
      out.push({ ...event, sport: 'football', station, from, to });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** The guide's dates, "DD-MM-YYYY" in Rome time, starting today. */
export function raiSportDates(now = Date.now(), days = RAI_SPORT_DAYS): string[] {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' });
  return Array.from({ length: days }, (_, i) => fmt.format(now + i * 24 * 3600_000).replace(/\//g, '-'));
}
