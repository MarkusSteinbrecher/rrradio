import { STATS_STRIPS } from './config';
import type { Station } from './types';
// Types only: the Worker writes the feed, this module reads it.
import type { EventCard, Localized, StationCard, Strip, StripPlacement, StripsResponse } from '../worker/src/strips/types';

/** Browse strips: rows such as "Live sport" that the Worker composes
 *  (`/api/public/strips`, contract docs/spec/contracts/browse-strips.md).
 *  This module picks the cards that count right now and finds events for a
 *  search; main.ts draws them. */

export interface EventItem {
  kind: 'event';
  station: Station;
  title: string;
  /** "Football · DFB-Pokal" */
  subtitle: string;
  icon?: string;
  from: number;
  to: number;
  /** On air now; otherwise it starts at `from`. */
  live: boolean;
}

export interface StationItem {
  kind: 'station';
  station: Station;
  text?: string;
}

export type StripItem = EventItem | StationItem;

export interface StripView {
  id: string;
  title: string;
  badge?: string;
  items: StripItem[];
}

const DEFAULT_AHEAD_HOURS = 24;
const DEFAULT_LIMIT = 12;
const PLACEMENTS: readonly StripPlacement[] = ['top', 'afterGenres', 'afterCountries', 'afterFeatured'];

export async function fetchStrips(signal?: AbortSignal): Promise<Strip[]> {
  const res = await fetch(STATS_STRIPS, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Partial<StripsResponse>;
  return Array.isArray(data.strips) ? data.strips : [];
}

/** The web app is in English. */
const text = (t: Localized | undefined): string => t?.en ?? '';

type Lookup = (id: string) => Station | undefined;

function eventItem(card: EventCard, stationById: Lookup, now: number): EventItem | null {
  const station = stationById(card.stationId);
  const from = Date.parse(card.start);
  const to = Date.parse(card.end);
  if (!station || !card.title || !(to > from) || to <= now) return null;
  return {
    kind: 'event',
    station,
    title: card.title,
    subtitle: [text(card.label), card.detail].filter(Boolean).join(' · '),
    icon: card.icon,
    from,
    to,
    live: from <= now,
  };
}

function stationItem(card: StationCard, stationById: Lookup, now: number): StationItem | null {
  const station = stationById(card.stationId);
  if (!station) return null;
  if (card.start && Date.parse(card.start) > now) return null;
  if (card.end && Date.parse(card.end) <= now) return null;
  return { kind: 'station', station, text: text(card.text) || undefined };
}

/** On air first, then by start. */
function byTime(a: EventItem, b: EventItem): number {
  return Number(b.live) - Number(a.live) || a.from - b.from || a.station.id.localeCompare(b.station.id);
}

const present = <T>(x: T | null): x is T => x !== null;

/** A strip as it stands now, or null when it has nothing to show. Card
 *  types this version does not know are left out. */
export function stripView(strip: Strip, stationById: Lookup, now = Date.now()): StripView | null {
  const latest = now + (strip.aheadHours ?? DEFAULT_AHEAD_HOURS) * 3600_000;
  const events = strip.cards
    .filter((c): c is EventCard => c.type === 'event')
    .map((c) => eventItem(c, stationById, now))
    .filter(present)
    .filter((e) => e.from <= latest)
    .sort(byTime);
  const stations = strip.cards
    .filter((c): c is StationCard => c.type === 'station')
    .map((c) => stationItem(c, stationById, now))
    .filter(present);
  const items = [...events, ...stations].slice(0, strip.limit ?? DEFAULT_LIMIT);
  return items.length > 0 ? { id: strip.id, title: text(strip.title), badge: strip.badge, items } : null;
}

/** The strips of one place on the page. A place this version does not
 *  know counts as after the countries. */
export function stripsAt(strips: readonly Strip[], place: StripPlacement): Strip[] {
  return strips.filter((s) => (PLACEMENTS.includes(s.placement) ? s.placement : 'afterCountries') === place);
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
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Does the event match a search? Every word of the query has to start a
 *  word of its title, kind or detail ("bayern pokal", "football"); a word
 *  of one or two letters has to be a whole word, so "serie a" finds Serie
 *  A and not every "serie…" with an "a…" somewhere. */
export function eventMatches(card: EventCard, query: string): boolean {
  const words = searchText(query).split(' ').filter(Boolean);
  if (words.length === 0) return false;
  const hay = searchText([card.title, card.detail, text(card.label), card.keywords].filter(Boolean).join(' ')).split(' ');
  return words.every((w) => hay.some((h) => (w.length <= 2 ? h === w : h.startsWith(w))));
}

/** The searchable strips with the events that match, however far ahead. */
export function searchStrips(
  strips: readonly Strip[],
  query: string,
  stationById: Lookup,
  now = Date.now(),
): StripView[] {
  return strips
    .filter((s) => s.searchable)
    .map((s) => ({ ...s, aheadHours: Infinity, cards: s.cards.filter((c) => c.type === 'event' && eventMatches(c, query)) }))
    .map((s) => stripView(s, stationById, now))
    .filter(present);
}

/** "Sat 15:15" in the listener's own time zone; an event more than six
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
