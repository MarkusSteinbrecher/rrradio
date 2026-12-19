/**
 * RAC1 (Catalonia): which football commentary is on this week.
 *
 * GET /api/public/rac1
 *
 * RAC1 carries every Barça and Espanyol game in full ("El Barça juga a
 * RAC1", "L'Espanyol juga a RAC1"; a second game at the same time goes
 * to RAC1 +1 as "… juga a RAC+1"). Its schedule exists only as a web
 * page, https://www.rac1.cat/graella: seven day panels starting today,
 * each programme an `<article>` with its hours, its title and, for a
 * game, the fixture where other programmes name their host
 * ("Barça-At. Madrid"). The page has no CORS header and weighs about
 * 300 KB, so the Worker reads it, keeps the games and caches the answer.
 * A page that fails or changes shape gives an empty list, never an error.
 */

import { CACHE_TTL_S } from './respond';

export interface Rac1Event {
  /** "rac1", or "rac1plus" for RAC1 +1. */
  station: 'rac1' | 'rac1plus';
  /** "Barça – At. Madrid", or the programme when no fixture is named. */
  title: string;
  /** The programme: "El Barça juga a RAC1". */
  subtitle?: string;
  /** ISO 8601, UTC. */
  start: string;
  end: string;
}

export const RAC1_SCHEDULE_PAGE = 'https://www.rac1.cat/graella';
const ZONE = 'Europe/Madrid';
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

function text(html: string | undefined): string {
  return (html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;|&rsquo;|&apos;/g, '’')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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
  return guess - (Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute')) - guess);
}

/** "20:30 - 0:30", "18.45 - 21.00", "22 - 23" → minutes of the day. */
export function parseHours(raw: string): { from: number; to: number } | null {
  const m = /^\s*(\d{1,2})(?:[.:](\d{2}))?\s*-\s*(\d{1,2})(?:[.:](\d{2}))?\s*$/.exec(raw);
  if (!m) return null;
  const from = Number(m[1]) * 60 + Number(m[2] ?? 0);
  const to = Number(m[3]) * 60 + Number(m[4] ?? 0);
  if (from >= 24 * 60 || to > 24 * 60) return null;
  return { from, to };
}

/** The dates of the page's seven panels: the Madrid date of each weekday
 *  on or after today. */
function panelDates(now: number): Map<string, { y: number; mo: number; d: number }> {
  const out = new Map<string, { y: number; mo: number; d: number }>();
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
  for (let i = 0; i < 7; i++) {
    const parts = fmt.formatToParts(now + i * 24 * 3600_000);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const day = get('weekday').toUpperCase();
    if (DAYS.includes(day) && !out.has(day)) out.set(day, { y: Number(get('year')), mo: Number(get('month')), d: Number(get('day')) });
  }
  return out;
}

/** The games on the schedule page. */
export function parseRac1(html: string, now: number): Rac1Event[] {
  const dates = panelDates(now);
  const out: Rac1Event[] = [];
  const panels = [...html.matchAll(/role="tab-panel"\s+id="([A-Z]+)"/g)];
  panels.forEach((panel, i) => {
    const date = dates.get(panel[1]);
    if (!date) return;
    const body = html.slice(panel.index, panels[i + 1]?.index ?? html.length);
    for (const art of body.matchAll(/<article class="c-article c-article--parrilla[^>]*>([\s\S]*?)<\/article>/g)) {
      const programme = text(/c-article__title">([\s\S]*?)<\/h3>/.exec(art[1])?.[1]);
      const where = /juga a RAC\s*(\+)?\s*1/i.exec(programme);
      const hours = parseHours(text(/c-article__hour">([^<]*)/.exec(art[1])?.[1]));
      if (!where || !hours) continue;
      const signature = text(/c-article__signature">([^<]*)/.exec(art[1])?.[1]);
      // Other programmes name their host here ("amb …"); a game names
      // the fixture.
      const fixture = signature && !/^amb\b/i.test(signature) && /\S\s*-\s*\S/.test(signature) ? signature : '';
      const start = zonedMs(date.y, date.mo, date.d, 0, hours.from, ZONE);
      const length = (hours.to > hours.from ? hours.to : hours.to + 24 * 60) - hours.from;
      const end = start + length * 60_000;
      if (end <= now) continue;
      out.push({
        station: where[1] ? 'rac1plus' : 'rac1',
        title: fixture ? fixture.replace(/\s*-\s*/, ' – ') : programme,
        subtitle: fixture ? programme : undefined,
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
      });
    }
  });
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.station.localeCompare(b.station));
}

export async function rac1Events(now = Date.now()): Promise<Rac1Event[]> {
  try {
    const res = await fetch(RAC1_SCHEDULE_PAGE, {
      headers: { 'User-Agent': 'rrradio-stats/1.0 (+https://rrradio.org)', Accept: 'text/html' },
    });
    return res.ok ? parseRac1(await res.text(), now) : [];
  } catch {
    return [];
  }
}

/** Answered from the edge cache for five minutes: one page read per five
 *  minutes, not per listener. A cached body is sent under our own
 *  headers (a response read back from the edge cache carries the zone's
 *  browser lifetime). An empty answer is not cached. */
export async function handleRac1(req: Request, headers: Record<string, string>): Promise<Response> {
  const cache = typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
  const key = new Request(new URL(req.url).origin + '/api/public/rac1');
  const answer = (body: BodyInit | null, cacheControl: string): Response =>
    new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, ...headers },
    });
  const fresh = `public, max-age=${CACHE_TTL_S}`;
  const hit = await cache?.match(key);
  if (hit) return answer(hit.body, fresh);
  const events = await rac1Events();
  const body = JSON.stringify({ events });
  if (cache && events.length > 0) await cache.put(key, answer(body, fresh));
  return answer(body, events.length > 0 ? fresh : 'no-store');
}
