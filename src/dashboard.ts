/**
 * Listener figures: pure reducers over the stats Worker's payload
 * (`/api/public/dashboard`). The station dashboard at /dashboard reads
 * them through src/health/listeners.ts. The web app's own Stats sheet,
 * which this file was written for, is retired.
 */

export interface TopStationItem {
  name: string;
  count: number;
  /** Per-day plays in the requested window, oldest → newest. Same
   *  length as `DashboardData.days`. Optional because older worker
   *  builds didn't emit it — frontends should treat missing as
   *  "no sparkline available". */
  series?: number[];
}

export interface PublicLocationItem {
  code: string;
  name: string;
  count: number;
}

export interface PublicTotals {
  total?: number;
  total_events?: number;
  range_days?: number;
}

// ─── Web / iOS split of the plays ───────────────────────────

/** What the sheet's selector can show. */
export type StatsPlatform = 'all' | 'web' | 'ios';

export interface PlatformStationItem {
  name: string;
  /** All plays, web and iOS together. */
  count: number;
  /** The part of `count` that came from the iOS app. */
  ios: number;
  series?: number[];
  ios_series?: number[];
}

/** `platforms` block of the Worker's dashboard payload (worker/src/platforms.ts). */
export interface PlatformsPayload {
  totals: { all: number; ios: number };
  distinct: { all: number; ios: number; web: number };
  plays_per_day: { all: number[]; ios: number[] };
  stations: PlatformStationItem[];
}

export interface PlaysViewStation {
  name: string;
  web: number;
  ios: number;
  /** Plays shown for the selected platform: `web + ios`. */
  plays: number;
}

export interface PlaysView {
  /** False when the Worker sent no split (older build): everything is
   *  shown as one undivided count and the selector has nothing to do. */
  hasSplit: boolean;
  /** The platform actually shown; 'all' whenever there is no split. */
  platform: StatsPlatform;
  plays: number;
  web: number;
  ios: number;
  stationsPlayed: number;
  perDay: Array<{ day: string; web: number; ios: number }>;
  stations: PlaysViewStation[];
}

export interface PlaysInput {
  platforms?: PlatformsPayload | null;
  items: TopStationItem[];
  total: number;
  distinct: number;
  days: string[];
}

/** The plays numbers for one selector position. A side that is not
 *  selected is zero everywhere, so the renderer draws what it is given
 *  and never has to know which position is active. */
export function playsView(input: PlaysInput, platform: StatsPlatform, limit = 25): PlaysView {
  const { platforms, days } = input;
  if (!platforms) {
    const perDay = days.map((day, i) => ({
      day,
      web: input.items.reduce((n, it) => n + (it.series?.[i] ?? 0), 0),
      ios: 0,
    }));
    return {
      hasSplit: false,
      platform: 'all',
      plays: input.total,
      web: input.total,
      ios: 0,
      stationsPlayed: input.distinct,
      perDay,
      stations: input.items
        .slice(0, limit)
        .map((it) => ({ name: it.name, web: it.count, ios: 0, plays: it.count })),
    };
  }

  const showWeb = platform !== 'ios';
  const showIos = platform !== 'web';
  const web = showWeb ? Math.max(0, platforms.totals.all - platforms.totals.ios) : 0;
  const ios = showIos ? platforms.totals.ios : 0;
  const stations = platforms.stations
    .filter((s) => typeof s.name === 'string' && s.name.length > 0)
    .map((s) => {
      const w = showWeb ? Math.max(0, s.count - s.ios) : 0;
      const i = showIos ? s.ios : 0;
      return { name: s.name, web: w, ios: i, plays: w + i };
    })
    .filter((s) => s.plays > 0)
    .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name))
    .slice(0, limit);
  const perDay = days.map((day, i) => {
    const all = platforms.plays_per_day.all[i] ?? 0;
    const onIos = platforms.plays_per_day.ios[i] ?? 0;
    return { day, web: showWeb ? Math.max(0, all - onIos) : 0, ios: showIos ? onIos : 0 };
  });
  return {
    hasSplit: true,
    platform,
    plays: web + ios,
    web,
    ios,
    stationsPlayed: platforms.distinct[platform],
    perDay,
    stations,
  };
}

// ─── Day axis of the plays chart ────────────────────────────

/** Day-of-month under a bar. A short window labels every day; a long
 *  one labels the 1st and every fifth day, since thirty labels do not
 *  fit a phone. */
export function dayLabel(day: string, windowDays: number): string {
  const n = Number(day.slice(8, 10));
  if (!Number.isInteger(n) || n < 1) return '';
  if (windowDays <= 10) return String(n);
  return n === 1 || n % 5 === 0 ? String(n) : '';
}
