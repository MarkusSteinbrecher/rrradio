import type { Station } from './types';

/** Live sport across sources: a game (or race) on a station at a time.
 *  Each source turns its own schedule into `SportGame`s (Sportschau in
 *  src/sportschau.ts, NRK Sport in src/nrkSport.ts, the BBC in
 *  src/bbcSport.ts); the Browse "Live
 *  sport" rail and the game search work on the merged list. */

export type Sport =
  | 'football'
  | 'cricket'
  | 'rugby'
  | 'motorsport'
  | 'tennis'
  | 'golf'
  | 'handball'
  | 'icehockey'
  | 'winter'
  | 'cycling'
  | 'athletics'
  | 'other';

/** The sport as the card names it, then the words a search may use. */
const SPORTS: Record<Sport, { label: string; words: string }> = {
  football: { label: 'Football', words: 'soccer fussball fotball' },
  cricket: { label: 'Cricket', words: '' },
  rugby: { label: 'Rugby', words: '' },
  motorsport: { label: 'Motorsport', words: 'formula 1 f1 racing' },
  tennis: { label: 'Tennis', words: '' },
  golf: { label: 'Golf', words: '' },
  handball: { label: 'Handball', words: '' },
  icehockey: { label: 'Ice hockey', words: 'hockey eishockey ishockey' },
  winter: { label: 'Winter sports', words: 'ski skiing biathlon wintersport' },
  cycling: { label: 'Cycling', words: 'radsport sykkel' },
  athletics: { label: 'Athletics', words: 'leichtathletik friidrett' },
  other: { label: 'Sport', words: '' },
};

export function sportLabel(sport: Sport): string {
  return SPORTS[sport].label;
}

export interface SportGame {
  /** "Bayern München gegen Hertha BSC", or "V-cup, langrenn". */
  title: string;
  /** Competition or detail: "DFB-Pokal", "Sprint, finale". */
  subtitle?: string;
  sport: Sport;
  /** The catalog station that carries it. */
  station: Station;
  from: number;
  to: number;
}

/** One card of the rail. */
export interface LiveSportItem extends SportGame {
  /** On air now; otherwise it starts at `from`. */
  live: boolean;
}

/** How far ahead the rail looks, and how many cards it shows. */
export const LIVE_SPORT_AHEAD_MS = 24 * 3600_000;
export const LIVE_SPORT_LIMIT = 12;

/** "Sat 15:15" in the listener's own time zone; a game more than six
 *  days off also gets its date ("Sat 12 Dec, 15:15"), since the weekday
 *  alone would read as this week's. */
export function whenLabel(ts: number, locale?: string, now = Date.now()): string {
  const far = ts - now > 6 * 24 * 3600_000;
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    ...(far ? { day: 'numeric', month: 'short' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  }).format(ts);
}

/** Games on air now, then the ones starting within `aheadMs`. Empty when
 *  no game is near: the rail hides. */
export function liveSportItems(
  games: readonly SportGame[],
  now = Date.now(),
  aheadMs = LIVE_SPORT_AHEAD_MS,
  limit = LIVE_SPORT_LIMIT,
): LiveSportItem[] {
  return games
    .filter((g) => g.to > now && g.from <= now + aheadMs)
    .map((g) => ({ ...g, live: g.from <= now }))
    .sort((a, b) => Number(b.live) - Number(a.live) || a.from - b.from || a.station.id.localeCompare(b.station.id))
    .slice(0, limit);
}

/** Lower case, accents off, ß as ss, everything else that is not a letter
 *  or digit a space: "DFB-Pokal" and "dfb pokal" read the same. */
function searchText(s: string): string {
  return s
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Does a text match a search? Every word of the query has to start a
 *  word of the text; a word of one or two letters has to be a whole word,
 *  so "serie a" finds Serie A and not every "serie…" with an "a…"
 *  somewhere. Shared with the live DJ shows (src/djShows.ts). */
export function matchesWords(text: string, query: string): boolean {
  const words = searchText(query).split(' ').filter(Boolean);
  if (words.length === 0) return false;
  const hay = searchText(text).split(' ');
  return words.every((w) => hay.some((h) => (w.length <= 2 ? h === w : h.startsWith(w))));
}

/** Does the game match a search? Its title, competition and sport count
 *  ("bayern pokal", "football"). */
export function sportGameMatches(game: SportGame, query: string): boolean {
  const sport = SPORTS[game.sport];
  return matchesWords(`${game.title} ${game.subtitle ?? ''} ${sport.label} ${sport.words}`, query);
}

/** Games for a search: on air first, then by start, however far ahead
 *  the schedules reach. */
export function searchSportItems(
  games: readonly SportGame[],
  query: string,
  now = Date.now(),
  limit = LIVE_SPORT_LIMIT,
): LiveSportItem[] {
  return liveSportItems(games.filter((g) => sportGameMatches(g, query)), now, Infinity, limit);
}
