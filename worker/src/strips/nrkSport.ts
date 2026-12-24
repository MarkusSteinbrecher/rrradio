import type { Sport, SportGame } from './sports';

/** NRK Sport (Norway): one station whose programme guide names each
 *  live broadcast, "Premier League: Liverpool - Leeds" or "V-cup,
 *  langrenn: Sprint, finale". The guide is open JSON, one day per call:
 *  https://psapi.nrk.no/epg/sport?date=YYYY-MM-DD. Pure helpers here,
 *  fetch glue in liveSport.ts. */

export const NRK_SPORT_EPG = 'https://psapi.nrk.no/epg/sport';
/** Days of guide to read, today included. */
export const NRK_SPORT_DAYS = 7;

export interface NrkEpgEntry {
  title?: string;
  seriesId?: string;
  category?: { id?: string };
  /** "/Date(1796425200000+0100)/" */
  actualStart?: string;
  plannedStart?: string;
  /** ISO 8601 duration, "PT1H40M". */
  duration?: string;
  reRun?: boolean;
}

export interface NrkEpgDay {
  entries?: NrkEpgEntry[];
}

/** The guide files programmes under a series per sport ("fotball-radio"). */
const SERIES_SPORT: Array<[RegExp, Sport]> = [
  [/^fotball/, 'football'],
  [/^haandball/, 'handball'],
  [/^ishockey/, 'icehockey'],
  [/^(langrenn|skiskyting|hopp|kombinert|alpint|skoyter|skiflyging|vintersport)/, 'winter'],
  [/^sykkel/, 'cycling'],
  [/^friidrett/, 'athletics'],
];

/** By the series, else by the competition: hockey games come under a
 *  general series as "Ishockey: Storhamar - Vålerenga". */
function sportOf(seriesId: string | undefined, title: string): Sport {
  const find = (text: string) => SERIES_SPORT.find(([re]) => re.test(text.toLowerCase().replace(/å/g, 'aa').replace(/ø/g, 'o')))?.[1];
  return find(seriesId ?? '') ?? find(title) ?? 'other';
}

function msOf(date: string | undefined): number {
  const m = /\/Date\((\d+)/.exec(date ?? '');
  return m ? Number(m[1]) : NaN;
}

function durationMs(iso: string | undefined): number {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso ?? '');
  if (!m) return NaN;
  return (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000;
}

/** "Premier League: Liverpool - Leeds" → the two teams as the title, the
 *  competition under it. "V-cup, langrenn: Sprint, finale" has no teams:
 *  the event is the title, the race under it. */
export function splitNrkTitle(raw: string): { title: string; subtitle?: string } {
  const text = raw.replace(/\s+/g, ' ').trim();
  const cut = text.indexOf(': ');
  if (cut <= 0) return { title: text };
  const head = text.slice(0, cut).trim();
  const tail = text.slice(cut + 2).trim();
  if (!tail) return { title: head };
  return / - /.test(tail) ? { title: tail.replace(/ - /g, ' – '), subtitle: head } : { title: head, subtitle: tail };
}

/** The live broadcasts of the given guide days. Only first-run sport
 *  programmes that name an event ("…: …") count; magazines such as
 *  "Sportslørdag", news and the music mix are left out. */
export function nrkSportGames(days: readonly NrkEpgDay[], stationId: string): SportGame[] {
  const out: SportGame[] = [];
  const seen = new Set<number>();
  for (const day of days) {
    for (const e of day.entries ?? []) {
      const raw = (e.title ?? '').trim();
      if (e.category?.id !== 'sport' || e.reRun === true || !raw.includes(': ')) continue;
      const from = msOf(e.actualStart ?? e.plannedStart);
      const to = from + durationMs(e.duration);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || seen.has(from)) continue;
      seen.add(from);
      out.push({ ...splitNrkTitle(raw), sport: sportOf(e.seriesId, raw), stationId, from, to });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** The guide's dates, "YYYY-MM-DD" in Oslo time, starting today. */
export function nrkSportDates(now = Date.now(), days = NRK_SPORT_DAYS): string[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' });
  return Array.from({ length: days }, (_, i) => fmt.format(now + i * 24 * 3600_000));
}
