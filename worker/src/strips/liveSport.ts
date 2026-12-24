import { rac1Events } from '../rac1';
import { sportschauEvents, type SportEvent } from '../sportschau';
import { bbcSportGames, bbcSportLaterDates, mergeBbcSchedules, type BbcSchedule } from './bbcSport';
import { NRK_SPORT_EPG, nrkSportDates, nrkSportGames, type NrkEpgDay } from './nrkSport';
import { RAI_RADIO1_GUIDE, raiSportDates, raiSportGames, type RaiGuideDay } from './raiSport';
import { SPORTS, sportKeywords, type SportGame } from './sports';
import { BBC_SPORT_STATIONS, NRK_SPORT_STATION_ID, RAC1_STATIONS, RAI_RADIO1_STATION_ID, SPORTSCHAU_STATIONS } from './stations';
import type { EventCard, Strip } from './types';

/** The "Live sport" strip: games on air or coming up, from five
 *  schedules. To add a source, write its parser next to the others and
 *  add a row to SOURCES. */

const REQUEST_TIMEOUT_MS = 8_000;
/** The page readers of Sportschau and RAC1 set no timeout of their own. */
const SOURCE_TIMEOUT_MS = 12_000;

async function json<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'rrradio-stats/1.0 (+https://rrradio.org)', Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const present = <T>(list: Array<T | null>): T[] => list.filter((x): x is T => x !== null);

/** Channel events with a known station, as games. */
export function channelGames(
  events: ReadonlyArray<Pick<SportEvent, 'title' | 'subtitle' | 'start' | 'end'> & { key: string }>,
  stations: Readonly<Record<string, string>>,
): SportGame[] {
  const out: SportGame[] = [];
  for (const e of events) {
    const stationId = stations[e.key];
    const from = Date.parse(e.start);
    const to = Date.parse(e.end);
    if (!stationId || !e.title.trim() || !(to > from)) continue;
    out.push({ title: e.title.trim(), subtitle: e.subtitle, sport: 'football', stationId, from, to });
  }
  return out;
}

async function sportschau(now: number): Promise<SportGame[]> {
  return channelGames((await sportschauEvents(now)).map((e) => ({ ...e, key: e.channel })), SPORTSCHAU_STATIONS);
}

async function rac1(now: number): Promise<SportGame[]> {
  return channelGames((await rac1Events(now)).map((e) => ({ ...e, key: e.station })), RAC1_STATIONS);
}

async function nrk(now: number): Promise<SportGame[]> {
  const days = await Promise.all(
    nrkSportDates(now).map((date) => json<NrkEpgDay | NrkEpgDay[]>(`${NRK_SPORT_EPG}?date=${date}`)),
  );
  return nrkSportGames(present(days).flat(), NRK_SPORT_STATION_ID);
}

async function rai(now: number): Promise<SportGame[]> {
  const days = await Promise.all(raiSportDates(now).map((date) => json<RaiGuideDay>(`${RAI_RADIO1_GUIDE}/${date}.json`)));
  return raiSportGames(present(days), RAI_RADIO1_STATION_ID);
}

async function bbc(now: number): Promise<SportGame[]> {
  const base = 'https://rms.api.bbc.co.uk/v2/experience/inline/schedules';
  const headers = { Origin: 'https://www.bbc.co.uk', Referer: 'https://www.bbc.co.uk/sounds/' };
  const schedules = await Promise.all(
    Object.keys(BBC_SPORT_STATIONS).map(async (service): Promise<[string, BbcSchedule]> => {
      const urls = [`${base}/${service}`, ...bbcSportLaterDates(now).map((date) => `${base}/${service}/${date}`)];
      return [service, mergeBbcSchedules(present(await Promise.all(urls.map((url) => json<BbcSchedule>(url, headers)))))];
    }),
  );
  return bbcSportGames(new Map(schedules));
}

const SOURCES: Record<string, (now: number) => Promise<SportGame[]>> = { sportschau, nrk, rai, bbc, rac1 };

function toCard(source: string, game: SportGame): EventCard {
  const { label, symbol } = SPORTS[game.sport];
  const start = new Date(game.from).toISOString();
  return {
    type: 'event',
    id: `${source}:${game.stationId}:${start}`,
    stationId: game.stationId,
    title: game.title,
    label,
    detail: game.subtitle,
    icon: game.sport,
    symbol,
    start,
    end: new Date(game.to).toISOString(),
    keywords: sportKeywords(game.sport),
  };
}

function withTimeout<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), SOURCE_TIMEOUT_MS);
  });
  return Promise.race([work.catch(() => fallback), limit]).finally(() => clearTimeout(timer));
}

/** The games of every source that are not over. A source that answers
 *  with nothing (down, or changed shape) keeps the games it gave last
 *  time, so one bad read does not empty the strip. */
export async function liveSportStrip(previous?: Strip, now = Date.now(), sources = SOURCES): Promise<Strip> {
  const earlier = (previous?.cards ?? []).filter((c): c is EventCard => c.type === 'event');
  const lists = await Promise.all(
    Object.entries(sources).map(async ([source, read]) => {
      const cards = (await withTimeout(read(now), [])).map((g) => toCard(source, g));
      return cards.length > 0 ? cards : earlier.filter((c) => c.id.startsWith(`${source}:`));
    }),
  );
  return {
    id: 'live-sport',
    title: {
      en: 'Live sport',
      de: 'Live-Sport',
      es: 'Deporte en directo',
      fr: 'Sport en direct',
      hu: 'Élő sport',
      it: 'Sport in diretta',
      ro: 'Sport în direct',
      ru: 'Спорт в прямом эфире',
    },
    badge: 'Beta',
    placement: 'afterCountries',
    aheadHours: 24,
    limit: 12,
    searchable: true,
    cards: lists
      .flat()
      .filter((c) => Date.parse(c.end) > now)
      .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id)),
  };
}
