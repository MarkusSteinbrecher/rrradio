/**
 * The strip feed: `GET /api/public/strips` (contract:
 * docs/spec/contracts/browse-strips.md). The Worker decides which strips
 * Browse shows, where, and with which cards; the clients only filter by
 * time and draw. A new source, sport or strip is a change here and
 * reaches every app without a release. Clients skip card types,
 * placements and icons they do not know, so fields may be added but
 * never change meaning.
 */

/** A text in the apps' languages. English is always there: a client
 *  without its own language in the map falls back to it. */
export type Localized = { en: string } & Partial<Record<'de' | 'es' | 'fr' | 'hu' | 'it' | 'ro' | 'ru', string>>;

/** Something on a station at a time: a game, a race, a concert. */
export interface EventCard {
  type: 'event';
  /** Stable while the event is listed; starts with its source. */
  id: string;
  /** Catalog station that carries it. Clients drop unknown stations. */
  stationId: string;
  title: string;
  /** What kind of event, "Football". */
  label?: Localized;
  /** Competition or detail in the source's own words, "DFB-Pokal". */
  detail?: string;
  /** Icon name for the web (src/sport-icons.ts). */
  icon?: string;
  /** SF Symbol name for the Apple apps. */
  symbol?: string;
  /** ISO 8601, UTC. */
  start: string;
  end: string;
  /** Extra words a search finds the event by. */
  keywords?: string;
}

/** A station with an optional line of text. Shown for as long as it is
 *  in the feed, or between `start` and `end` when given. */
export interface StationCard {
  type: 'station';
  id: string;
  stationId: string;
  text?: Localized;
  start?: string;
  end?: string;
}

export type StripCard = EventCard | StationCard;

export type StripPlacement = 'top' | 'afterGenres' | 'afterCountries' | 'afterFeatured';

export interface Strip {
  id: string;
  title: Localized;
  /** Short mark after the title, "Beta". */
  badge?: string;
  placement: StripPlacement;
  /** Event cards show from this long before their start. */
  aheadHours?: number;
  /** Most cards shown at once. */
  limit?: number;
  /** A text search on Browse also looks through the event cards. */
  searchable?: boolean;
  cards: StripCard[];
}

export interface StripsResponse {
  version: 1;
  strips: Strip[];
}
