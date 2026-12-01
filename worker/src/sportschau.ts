/**
 * Sportschau event channels: which game is on which channel, and when.
 *
 * GET /api/public/sportschau
 *
 * Sportschau (ARD/WDR) runs 20 permanent audio channels, liga1spiel1-9,
 * liga1konferenz, liga2spiel1-9 and liga2konferenz. The stream addresses
 * never change; the games assigned to them do (Bundesliga, 2. Bundesliga,
 * DFB-Pokal). The assignment has no API, only two HTML shapes:
 *
 *  - the audio overview page of each competition embeds one ARD player
 *    config per game (`data-v="…"`): channel, title, start, days ahead;
 *  - the live-results page marks today's games with
 *    `data-audiolivestream*` attributes: channel, start and end.
 *
 * Those pages weigh 0.5-1 MB each, so the Worker reads them, keeps the
 * few fields the apps need and caches the answer. A page that fails or
 * changes shape contributes nothing; the route then answers with fewer
 * events, never an error.
 */

import { CACHE_TTL_S } from './respond';

export interface SportEvent {
  /** Channel slug, e.g. "liga1spiel1" or "liga2konferenz". */
  channel: string;
  /** "VfB Stuttgart gegen Dynamo Dresden", or "Die Konferenz". */
  title: string;
  /** Competition and round, e.g. "DFB-Pokal". */
  subtitle?: string;
  /** ISO 8601, UTC. The stream opens about 15 minutes before kick-off. */
  start: string;
  end: string;
}

export const SPORTSCHAU_OVERVIEW_PAGES = [
  'https://www.sportschau.de/fussball/bundesliga/audiostreams-bundesliga-uebersicht-100.html',
  'https://www.sportschau.de/fussball/bundesliga2/audiostreams-zweite-bundesliga-uebersicht-100.html',
  'https://www.sportschau.de/fussball/dfbpokal/audiostreams-dfb-pokal-uebersicht-100.html',
];
export const SPORTSCHAU_LIVE_PAGE = 'https://www.sportschau.de/live-und-ergebnisse';

/** The overview pages give no end time. Sportschau's own feed closes a
 *  football stream 3 h 25 min after it opens (room for extra time). */
export const DEFAULT_EVENT_MS = 205 * 60_000;
const HORIZON_MS = 21 * 24 * 3600_000;

const CHANNEL_RE = /\/wdr\/sportschau\/(liga[12](?:spiel[1-9]|konferenz))\//i;

export function channelOf(url: string): string | null {
  const m = CHANNEL_RE.exec(url);
  return m ? m[1].toLowerCase() : null;
}

const NAMED: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== '#') return NAMED[body.toLowerCase()] ?? whole;
    const code = body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function iso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** "Live hören: A gegen B - DFB-Pokal" → title "A gegen B", subtitle
 *  "DFB-Pokal". "Live hören: Die Konferenz - Achtelfinale | Fußball
 *  DFB-Pokal" → "Die Konferenz", "Achtelfinale · DFB-Pokal". */
export function splitTitle(raw: string): { title: string; subtitle?: string } {
  const text = raw.replace(/^\s*Live hören:\s*/i, '').replace(/\s+/g, ' ').trim();
  const cut = text.lastIndexOf(' - ');
  if (cut <= 0) return { title: text };
  const subtitle = text
    .slice(cut + 3)
    .replace(/\s*\|\s*(?:Fußball\s+)?/g, ' · ')
    .trim();
  return { title: text.slice(0, cut).trim(), subtitle: subtitle || undefined };
}

interface PlayerConfig {
  mc?: {
    streams?: Array<{ media?: Array<{ url?: string }> }>;
    live?: { availFromDateTime?: string };
    meta?: { title?: string; broadcastedOnDateTime?: string };
  };
}

/** Games from the ARD player configs on a competition's overview page. */
export function parsePlayerEvents(html: string): SportEvent[] {
  const out: SportEvent[] = [];
  const re = /data-v="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (!m[1].includes('/wdr/sportschau/')) continue;
    let config: PlayerConfig;
    try {
      config = JSON.parse(decodeEntities(m[1])) as PlayerConfig;
    } catch {
      continue;
    }
    const mc = config.mc;
    const urls = (mc?.streams ?? []).flatMap((s) => s.media ?? []).map((x) => x.url ?? '');
    const channel = urls.map(channelOf).find((c): c is string => c !== null);
    const start = iso(mc?.live?.availFromDateTime) ?? iso(mc?.meta?.broadcastedOnDateTime);
    const rawTitle = mc?.meta?.title?.trim();
    if (!channel || !start || !rawTitle) continue;
    out.push({
      channel,
      ...splitTitle(rawTitle),
      start,
      end: new Date(Date.parse(start) + DEFAULT_EVENT_MS).toISOString(),
    });
  }
  return out;
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decodeEntities(m[1]).trim() : null;
}

/** Today's games from the live-results page. A conference row carries its
 *  own title; a game row's title is built from the two team names. */
export function parseLiveResults(html: string): SportEvent[] {
  const out: SportEvent[] = [];
  const re = /<li\b[^>]*\sdata-audiolivestream="[^"]*"[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const channel = channelOf(attr(tag, 'data-audiolivestream') ?? '');
    const start = iso(attr(tag, 'data-audiolivestream_start'));
    const end = iso(attr(tag, 'data-audiolivestream_end'));
    if (!channel || !start || !end) continue;
    let title = attr(tag, 'data-audiolivestream_title') ?? '';
    if (!title) {
      const body = html.slice(re.lastIndex, re.lastIndex + 4000);
      const row = body.slice(0, Math.max(0, body.indexOf('</li>')) || body.length);
      const home = /class="team-name team-name-home">([^<]+)</.exec(row)?.[1];
      const away = /class="team-name team-name-away">([^<]+)</.exec(row)?.[1];
      if (home && away) title = `${decodeEntities(home).trim()} gegen ${decodeEntities(away).trim()}`;
    }
    if (!title) continue;
    out.push({ channel, title, start, end });
  }
  return out;
}

/** One list out of both shapes. The overview pages have the cleaner
 *  titles, the live-results page the real end time, so an event found in
 *  both (same channel, same start) takes the best of each. Events that
 *  are over, or absurdly far away, are dropped; an event never runs into
 *  the next one on its channel. */
export function mergeEvents(overview: SportEvent[], live: SportEvent[], now: number): SportEvent[] {
  const byKey = new Map<string, SportEvent>();
  for (const e of overview) byKey.set(`${e.channel}|${e.start}`, e);
  for (const e of live) {
    const key = `${e.channel}|${e.start}`;
    const known = byKey.get(key);
    byKey.set(key, known ? { ...known, end: e.end } : e);
  }
  const events = [...byKey.values()]
    .filter((e) => Date.parse(e.end) > now && Date.parse(e.start) < now + HORIZON_MS)
    .sort((a, b) => a.start.localeCompare(b.start) || a.channel.localeCompare(b.channel));
  const lastOnChannel = new Map<string, SportEvent>();
  for (const e of events) {
    const prev = lastOnChannel.get(e.channel);
    if (prev && prev.end > e.start) prev.end = e.start;
    lastOnChannel.set(e.channel, e);
  }
  return events;
}

async function page(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'rrradio-stats/1.0 (+https://rrradio.org)', Accept: 'text/html' },
    });
    return res.ok ? await res.text() : '';
  } catch {
    return '';
  }
}

export async function sportschauEvents(now = Date.now()): Promise<SportEvent[]> {
  const [live, ...overviews] = await Promise.all([page(SPORTSCHAU_LIVE_PAGE), ...SPORTSCHAU_OVERVIEW_PAGES.map(page)]);
  return mergeEvents(overviews.flatMap(parsePlayerEvents), parseLiveResults(live), now);
}

/** Workers run before the CDN cache, so the answer is put into the edge
 *  cache by hand: four 0.5-1 MB page reads per five minutes, not per
 *  listener. An empty answer is not cached; the next request retries. */
export async function handleSportschau(req: Request, headers: Record<string, string>): Promise<Response> {
  const cache = typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
  const key = new Request(new URL(req.url).origin + '/api/public/sportschau');
  const answer = (body: BodyInit | null, cacheControl: string): Response =>
    new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, ...headers },
    });
  const fresh = `public, max-age=${CACHE_TTL_S}`;
  // A response read back from the edge cache carries the zone's browser
  // cache lifetime (hours), so its body is sent under our own headers.
  const hit = await cache?.match(key);
  if (hit) return answer(hit.body, fresh);
  const events = await sportschauEvents();
  const body = JSON.stringify({ events });
  if (cache && events.length > 0) await cache.put(key, answer(body, fresh));
  return answer(body, events.length > 0 ? fresh : 'no-store');
}
