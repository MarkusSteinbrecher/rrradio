import type { Sport, SportGame } from './sport-events';
import type { Station } from './types';

/** BBC live sport: Radio 5 Live, 5 Sports Extra, Radio Scotland
 *  ("Sportsound") and Radio Cymru. The BBC's schedule
 *  names each commentary ("Women's International Football / 2026-27 /
 *  Ukraine v England"); the Worker's BBC proxy passes it on
 *  (`/api/public/bbc/schedule/<service>[/YYYY-MM-DD]`). Pure helpers
 *  here, fetch glue in src/builtins.ts. */

/** Services read for live sport. A service counts only when the catalog
 *  has a station wired to it (`metadataUrl` holds the service slug). */
export const BBC_SPORT_SERVICES = [
  'bbc_radio_five_live',
  'bbc_radio_five_live_sports_extra',
  'bbc_radio_five_sports_extra_2',
  'bbc_radio_five_sports_extra_3',
  'bbc_radio_scotland_fm',
  'bbc_radio_cymru',
];

export interface BbcScheduleItem {
  start?: string;
  end?: string;
  titles?: { primary?: string; secondary?: string; tertiary?: string };
}

export interface BbcSchedule {
  data?: Array<{ data?: BbcScheduleItem[] }>;
}

/** The catalog stations of the sport services, by service slug. */
export function bbcSportStations(stations: readonly Station[]): Map<string, Station> {
  const out = new Map<string, Station>();
  for (const s of stations) {
    const slug = /([a-z0-9_]+)$/i.exec(s.metadataUrl ?? '')?.[1];
    if (s.metadata === 'bbc' && slug && BBC_SPORT_SERVICES.includes(slug) && !out.has(slug)) out.set(slug, s);
  }
  return out;
}

const SPORT_WORDS: Array<[RegExp, Sport]> = [
  [/cricket|big bash|test match|the ashes|the hundred|t20|odi\b/i, 'cricket'],
  [/rugby|six nations/i, 'rugby'],
  [/formula 1|formula one|grand prix|motogp/i, 'motorsport'],
  [/tennis|wimbledon|australian open|french open|us open/i, 'tennis'],
  [/golf|ryder cup|the masters|the open\b/i, 'golf'],
  [/football|sportsound|scottish (premiership|championship|cup)|premier league|champions league|europa league|fa cup|efl|championship|super league|world cup|euro 20|international/i, 'football'],
];

function sportOf(text: string): Sport {
  return SPORT_WORDS.find(([re]) => re.test(text))?.[1] ?? 'other';
}

const FIXTURE = / v /;
const DATE_ONLY = /^\d{2}\/\d{2}\/\d{4}$/;

/** A commentary out of a schedule row, or null for ordinary programmes.
 *  A fixture ("Ukraine v England") counts on every service; on the
 *  Sports Extra services, which carry nothing but live events, every row
 *  counts except the "This Is Sports Extra" filler. Score round-ups
 *  ("… updates") are not commentaries. */
export function bbcSportEvent(
  item: BbcScheduleItem,
  extra: boolean,
): { title: string; subtitle?: string; sport: Sport } | null {
  const parts = [item.titles?.primary, item.titles?.secondary, item.titles?.tertiary]
    .map((p) => (p ?? '').replace(/\s+/g, ' ').trim())
    .filter((p) => p !== '' && !DATE_ONLY.test(p));
  const [primary] = parts;
  if (!primary || /^This Is Sports Extra/i.test(primary)) return null;
  const sport = sportOf(parts.join(' '));
  const fixture = [...parts].reverse().find((p) => FIXTURE.test(p));
  if (fixture) {
    if (/\bupdates\b/i.test(fixture)) return null;
    // "Premier League: Arsenal v Chelsea": the teams are the title, the
    // part before the colon joins the competition line.
    const cut = fixture.indexOf(': ');
    const head = cut > 0 ? fixture.slice(0, cut).trim() : '';
    const programme = fixture === primary || /^(5 Live Sport|Sportsound)$/i.test(primary) ? '' : primary;
    return {
      title: cut > 0 ? fixture.slice(cut + 2).trim() : fixture,
      subtitle: [programme, head].filter(Boolean).join(' · ') || undefined,
      sport,
    };
  }
  if (!extra) return null;
  return { title: primary, subtitle: parts.slice(1).join(' · ') || undefined, sport };
}

/** The commentaries of the given schedules, each on its catalog station. */
export function bbcSportGames(schedules: ReadonlyMap<string, BbcSchedule>, stations: readonly Station[]): SportGame[] {
  const out: SportGame[] = [];
  for (const [service, station] of bbcSportStations(stations)) {
    const extra = /sports_extra/.test(service);
    for (const item of (schedules.get(service)?.data ?? []).flatMap((m) => m.data ?? [])) {
      const event = bbcSportEvent(item, extra);
      const from = Date.parse(item.start ?? '');
      const to = Date.parse(item.end ?? '');
      if (!event || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
      out.push({ ...event, station, from, to });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Days of schedule to read, today included. */
export const BBC_SPORT_DAYS = 5;

/** The schedule dates after today, "YYYY-MM-DD" in London time. Today's
 *  schedule is asked for without a date. */
export function bbcSportLaterDates(now = Date.now(), days = BBC_SPORT_DAYS): string[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
  return Array.from({ length: Math.max(0, days - 1) }, (_, i) => fmt.format(now + (i + 1) * 24 * 3600_000));
}

/** Several days of one service as one schedule. */
export function mergeBbcSchedules(days: readonly BbcSchedule[]): BbcSchedule {
  return { data: days.flatMap((d) => d.data ?? []) };
}
