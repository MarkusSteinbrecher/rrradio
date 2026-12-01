import type { ParsedTitle } from './icyMetadata';
import type { ScheduleBroadcast, ScheduleDay } from './metadata';
import { whenLabel, type SportGame } from './sport-events';
import type { Station } from './types';

/** Sportschau event channels (Bundesliga, 2. Bundesliga, DFB-Pokal).
 *  The 20 stream addresses are permanent; the games on them change. The
 *  Worker reads sportschau.de and answers with the games per channel
 *  (worker/src/sportschau.ts). Pure helpers here, fetch glue in
 *  src/builtins.ts. */

export interface SportEvent {
  channel: string;
  title: string;
  subtitle?: string;
  /** ISO 8601, UTC. */
  start: string;
  end: string;
}

export interface SportschauResponse {
  events?: SportEvent[];
}

const CHANNEL_RE = /\/wdr\/sportschau\/(liga[12](?:spiel[1-9]|konferenz))\//i;

/** "liga1spiel1" out of a Sportschau stream address, else null. */
export function sportschauChannel(streamUrl: string | undefined): string | null {
  const m = CHANNEL_RE.exec(streamUrl ?? '');
  return m ? m[1].toLowerCase() : null;
}

interface Timed extends SportEvent {
  from: number;
  to: number;
}

function channelEvents(data: SportschauResponse, channel: string): Timed[] {
  return (data.events ?? [])
    .filter((e) => e.channel === channel && typeof e.title === 'string' && e.title.trim() !== '')
    .map((e) => ({ ...e, from: Date.parse(e.start), to: Date.parse(e.end) }))
    .filter((e) => Number.isFinite(e.from) && Number.isFinite(e.to) && e.to > e.from)
    .sort((a, b) => a.from - b.from);
}

/** The game on the channel right now; between games, the next one with
 *  its start time, so an idle channel reads as waiting and not broken.
 *  Null when the channel has nothing scheduled. */
export function parseSportschau(
  data: SportschauResponse,
  channel: string,
  now = Date.now(),
  locale?: string,
): ParsedTitle | null {
  const events = channelEvents(data, channel);
  const live = events.find((e) => e.from <= now && now < e.to);
  if (live) return { raw: '', program: { name: live.title, subtitle: live.subtitle } };
  const next = events.find((e) => e.from > now);
  if (!next) return null;
  const parts = [whenLabel(next.from, locale, now), next.subtitle].filter(Boolean);
  return { raw: '', program: { name: `Next: ${next.title}`, subtitle: parts.join(' · ') } };
}

/** The channel's games grouped by the listener's local day. */
export function sportschauSchedule(data: SportschauResponse, channel: string, now = Date.now()): ScheduleDay[] | null {
  const byDay = new Map<number, ScheduleBroadcast[]>();
  for (const e of channelEvents(data, channel)) {
    if (e.to <= now) continue;
    const day = new Date(e.from);
    day.setHours(0, 0, 0, 0);
    const list = byDay.get(day.getTime()) ?? [];
    list.push({ start: e.from, end: e.to, title: e.title, subtitle: e.subtitle });
    byDay.set(day.getTime(), list);
  }
  if (byDay.size === 0) return null;
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([date, broadcasts]) => ({ date, broadcasts }));
}

/** Every game of the schedule with the catalog station on its channel.
 *  A game on a channel the catalog does not carry is left out. */
export function sportschauGames(data: SportschauResponse, stations: readonly Station[]): SportGame[] {
  const byChannel = new Map<string, Station>();
  for (const s of stations) {
    for (const url of [s.streamUrl, ...(s.streams ?? []).map((v) => v.url)]) {
      const channel = sportschauChannel(url);
      if (channel && !byChannel.has(channel)) byChannel.set(channel, s);
    }
  }
  const out: SportGame[] = [];
  for (const e of data.events ?? []) {
    const station = byChannel.get(e.channel);
    const from = Date.parse(e.start);
    const to = Date.parse(e.end);
    if (!station || typeof e.title !== 'string' || e.title.trim() === '') continue;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    out.push({ title: e.title, subtitle: e.subtitle, sport: 'football', station, from, to });
  }
  return out;
}
