/**
 * Catalog-health page model: parse the dashboard artifact into typed rows,
 * plus the display labels shared by the table and charts. Pure — no DOM.
 *
 * Grades live in score.ts, filters and sort in filters.ts, chart counts in
 * aggregate.ts.
 *
 * Artifact contract: tools/lib/health-dashboard.mjs (COLS). Rows are read
 * by column name via the `cols` header, never by position.
 */

export type Verdict = 'ok' | 'warn' | 'bad' | 'na' | '';
export type Tier = 'curated' | 'long-tail';
export type NowPlaying = 'api' | 'icy' | 'silent' | 'hls' | 'none' | '';

export interface HealthRow {
  id: string;
  name: string;
  cc: string;
  tier: Tier;
  status: string;
  stream: Verdict;
  streamDetail: string;
  streamSince: string;
  streakDays: number;
  streakClass: 'hard' | 'soft' | '';
  checked: string;
  np: NowPlaying;
  logo: Verdict;
  logoDetail: string;
  home: Verdict;
  /** Programme schedule: ok = the app can show it, warn = a now-playing
   *  source without one, na = no source to ask, '' = not derived yet. */
  program: Verdict;
  /** Plays in the stats window (dash.plays.days); 0 when none or unknown. */
  plays: number;
  /** Listener countries, busiest first. Only the most-played stations have them. */
  listeners: [string, number][];
  /** Lower-cased search haystack, built once. */
  haystack: string;
}

export interface HistoryPoint {
  day: string;
  published: number | null;
  availability: number | null;
  freshness: number | null;
  ok: number | null;
  warn: number | null;
  bad: number | null;
  hard: number | null;
  soft: number | null;
  hotBad: number | null;
  /** Logo verdict counts and most-played coverage; absent on points built before logo-fill. */
  logoOk?: number | null;
  logoWarn?: number | null;
  logoBad?: number | null;
  hotSize?: number | null;
  hotLogoOk?: number | null;
}

export interface DashboardMetrics {
  at?: string;
  published?: number;
  observed7d?: number;
  freshness?: number | null;
  plays7d?: number;
  availability?: number | null;
  stream?: { ok: number; warn: number; bad: number; hard: number; soft: number };
  hotSet?: { size: number; bad: number };
}

/** One day of the catalog-actions loop (tools/lib/health-dashboard.mjs). */
export interface AutomationPoint {
  day: string;
  retired: number;
  recovered: number;
  urlSwapped: number;
  logoCleared: number;
  logoUpgraded: number;
  /** Absent on artifacts built before the logo-fill rule. */
  logoFilled?: number;
  review: number;
  held: boolean;
}

/** How the logos the loop added held up (tools/lib/health-dashboard.mjs, summariseLogoFills). */
export interface LogoFillSummary {
  proposed: number;
  landed: number;
  graded: number;
  ok: number;
  survival: number | null;
  /** Candidates the judging session has not looked at yet, and since when. */
  pending?: number;
  oldestPending?: string | null;
}

/** Play counts from the stats Worker (tools/lib/health-dashboard.mjs, joinPlays). */
export interface PlaysSummary {
  /** Length of the window, in days. */
  days: number;
  at: string | null;
  /** Every play in the window, and the part on a station of this catalog. */
  total: number;
  matched: number;
  unmatched: number;
  /** The Worker could not read every station; counts are a lower bound. */
  capped: boolean;
  /** Site-wide listener countries (visits and plays), busiest first. */
  countries: [string, number][];
}

export interface Dashboard {
  version: number;
  generatedAt: string;
  counts: { published: number; curated: number; longTail: number; countries: number };
  runs: Record<string, string>;
  metrics: DashboardMetrics | null;
  history: HistoryPoint[];
  automation: AutomationPoint[];
  logoFill: LogoFillSummary | null;
  /** Null when the build had no play data. */
  plays: PlaysSummary | null;
  rows: HealthRow[];
}

interface RawDashboard {
  version?: number;
  generatedAt?: string;
  counts?: Partial<Dashboard['counts']>;
  runs?: Record<string, string>;
  metrics?: DashboardMetrics | null;
  history?: HistoryPoint[];
  automation?: AutomationPoint[];
  logoFill?: LogoFillSummary | null;
  plays?: (Partial<Omit<PlaysSummary, 'countries'>> & { countries?: unknown; listeners?: Record<string, unknown> }) | null;
  cols?: string[];
  rows?: unknown[][];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
/** [["DE", 12], …] with anything malformed dropped. */
function countryPairs(v: unknown): [string, number][] {
  if (!Array.isArray(v)) return [];
  const out: [string, number][] = [];
  for (const pair of v) {
    if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'number' && pair[1] > 0) {
      out.push([pair[0].toUpperCase(), pair[1]]);
    }
  }
  return out;
}
function verdict(v: unknown): Verdict {
  return v === 'ok' || v === 'warn' || v === 'bad' || v === 'na' ? v : '';
}

/** Parse the fetched JSON into typed rows. Unknown columns are ignored,
 *  missing ones read as empty — an older cached page survives a newer
 *  artifact and vice versa. */
export function parseDashboard(raw: RawDashboard): Dashboard {
  const cols = raw.cols ?? [];
  const at = (name: string): number => cols.indexOf(name);
  const ix = {
    id: at('id'), name: at('name'), cc: at('cc'), tier: at('tier'), status: at('status'),
    stream: at('stream'), streamDetail: at('streamDetail'), streamSince: at('streamSince'),
    streakDays: at('streakDays'), streakClass: at('streakClass'), checked: at('checked'),
    np: at('np'), logo: at('logo'), logoDetail: at('logoDetail'), home: at('home'), plays: at('plays'), program: at('program'),
  };
  const get = (r: unknown[], i: number): unknown => (i < 0 ? undefined : r[i]);
  const listeners = raw.plays?.listeners ?? {};
  const rows: HealthRow[] = [];
  for (const r of raw.rows ?? []) {
    if (!Array.isArray(r)) continue;
    const id = str(get(r, ix.id));
    if (!id) continue;
    const name = str(get(r, ix.name)).replace(/\s+/g, ' ').trim() || id;
    const cc = str(get(r, ix.cc)).toUpperCase();
    const tierRaw = get(r, ix.tier);
    const npRaw = get(r, ix.np);
    const streakRaw = get(r, ix.streakClass);
    const days = get(r, ix.streakDays);
    const plays = get(r, ix.plays);
    rows.push({
      id,
      name,
      cc,
      tier: tierRaw === 'curated' ? 'curated' : 'long-tail',
      status: str(get(r, ix.status)),
      stream: verdict(get(r, ix.stream)),
      streamDetail: str(get(r, ix.streamDetail)),
      streamSince: str(get(r, ix.streamSince)),
      streakDays: typeof days === 'number' && days > 0 ? days : 0,
      streakClass: streakRaw === 'hard' || streakRaw === 'soft' ? streakRaw : '',
      checked: str(get(r, ix.checked)),
      np: npRaw === 'api' || npRaw === 'icy' || npRaw === 'silent' || npRaw === 'hls' || npRaw === 'none' ? npRaw : '',
      logo: verdict(get(r, ix.logo)),
      logoDetail: str(get(r, ix.logoDetail)),
      home: verdict(get(r, ix.home)),
      program: verdict(get(r, ix.program)),
      plays: typeof plays === 'number' && plays > 0 ? plays : 0,
      listeners: countryPairs(listeners[id]),
      haystack: `${name} ${id} ${cc}`.toLowerCase(),
    });
  }
  return {
    version: raw.version ?? 0,
    generatedAt: raw.generatedAt ?? '',
    counts: {
      published: raw.counts?.published ?? rows.length,
      curated: raw.counts?.curated ?? rows.filter((r) => r.tier === 'curated').length,
      longTail: raw.counts?.longTail ?? rows.filter((r) => r.tier === 'long-tail').length,
      countries: raw.counts?.countries ?? new Set(rows.map((r) => r.cc).filter(Boolean)).size,
    },
    runs: raw.runs ?? {},
    metrics: raw.metrics ?? null,
    history: Array.isArray(raw.history) ? raw.history : [],
    automation: Array.isArray(raw.automation) ? raw.automation : [],
    logoFill: raw.logoFill ?? null,
    plays: raw.plays
      ? {
          days: raw.plays.days ?? 30,
          at: raw.plays.at ?? null,
          total: raw.plays.total ?? 0,
          matched: raw.plays.matched ?? 0,
          unmatched: raw.plays.unmatched ?? 0,
          capped: raw.plays.capped === true,
          countries: countryPairs(raw.plays.countries),
        }
      : null,
    rows,
  };
}

/* ── Labels (shared by table cells, selects, legend) ─────────────── */

export const NP_LABEL: Record<NowPlaying, string> = {
  api: 'Broadcaster API',
  icy: 'Stream titles',
  silent: 'Titles advertised, none seen',
  hls: 'HLS manifest',
  none: 'None',
  '': 'Not checked',
};

/** Short, plain-language stream detail for the table. Content types read
 *  as the codec family; failures keep the probe's stable vocabulary. */
export function streamDetailLabel(row: HealthRow): string {
  const d = row.streamDetail;
  if (row.stream === 'ok') {
    if (/mpegurl/.test(d)) return 'HLS';
    if (/aac/.test(d)) return 'AAC';
    if (/mpeg|mp3/.test(d)) return 'MP3';
    if (/ogg|opus/.test(d)) return 'Ogg';
    if (/flac/.test(d)) return 'FLAC';
    return d ? d.split(';')[0] : 'Playing';
  }
  if (row.stream === 'warn') return d.replace(/^content-type\s*/i, '').replace(/"/g, '') || 'Unexpected reply';
  if (row.stream === 'bad') return d || 'Failing';
  if (row.stream === 'na') return 'n/a';
  return 'Not checked yet';
}

export function logoDetailLabel(row: HealthRow): string {
  const map: Record<string, string> = {
    curated: 'Curated',
    'good-remote': 'Good',
    remote: 'Remote',
    'poor-quality': 'Low quality',
    weak: 'Weak',
    'third-party': 'Third-party',
    'unknown-quality': 'Unverified',
    'non-free-wiki': 'Non-free',
    missing: 'Missing',
    http: 'HTTP only',
    'probe-error': 'Unreachable',
    generic: 'Generic',
    dead: 'Dead',
    // Phase 3 probe vocabulary (tools/lib/logo-probe.mjs).
    good: 'Good',
    acceptable: 'Good',
    vector: 'Vector',
    poor: 'Too small',
    unknown: 'Unreadable',
    'not-image': 'Not an image',
    'unsupported-scheme': 'Bad URL',
    timeout: 'Timeout',
    dns: 'DNS failure',
    refused: 'Refused',
    reset: 'Connection reset',
    tls: 'TLS error',
    network: 'Network error',
  };
  if (row.logo === '') return 'Not checked';
  return map[row.logoDetail] ?? row.logoDetail ?? row.logo;
}

/* ── Station details (the lazy second file) ──────────────────────── */

/** tools/lib/health-dashboard.mjs, buildStationDetails. */
export interface StationDetail {
  /** https or site-relative address; '' when the station has no logo. */
  logo: string;
  home: string;
  stream: string;
  codec: string;
  /** kbps; 0 when unknown. */
  bitrate: number;
}

interface RawStationDetails {
  cols?: string[];
  stations?: Record<string, unknown>;
}

/** Read by column name, like the rows of the main artifact. */
export function parseStationDetails(raw: RawStationDetails | null | undefined): Map<string, StationDetail> {
  const out = new Map<string, StationDetail>();
  if (!raw || typeof raw !== 'object' || !raw.stations) return out;
  const cols = raw.cols ?? [];
  const at = (name: string): number => cols.indexOf(name);
  const ix = { logo: at('logo'), home: at('home'), stream: at('stream'), codec: at('codec'), bitrate: at('bitrate') };
  for (const [id, row] of Object.entries(raw.stations)) {
    if (!Array.isArray(row)) continue;
    const get = (i: number): unknown => (i < 0 ? undefined : row[i]);
    const bitrate = get(ix.bitrate);
    out.set(id, {
      logo: str(get(ix.logo)),
      home: str(get(ix.home)),
      stream: str(get(ix.stream)),
      codec: str(get(ix.codec)),
      bitrate: typeof bitrate === 'number' && bitrate > 0 ? bitrate : 0,
    });
  }
  return out;
}

/** The address if it is a web link, else null: catalog data is never
 *  trusted as an href (no javascript:, no data:). */
export function webLink(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** "www.fip.fr" → "fip.fr". */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** "AAC · 128 kbps", as the app's station info shows it. */
export function formatLabel(d: StationDetail): string {
  return [d.codec, d.bitrate ? `${d.bitrate} kbps` : ''].filter(Boolean).join(' · ');
}
