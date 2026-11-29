/**
 * Index of the GoatCounter paths the stats endpoints read.
 *
 * GoatCounter's `/stats/hits` returns at most 100 paths per call,
 * ordered by count, and counts every page of rrradio.org as a path.
 * Over 30 days that is more than a thousand paths, and a station with
 * one play sits at the very end: paging through all of them is slow and
 * was still cut off (rrradio-ios#226).
 *
 * So the Worker keeps the ids of the paths it cares about (plays,
 * errors, reports, tabs, genres, favorites) and asks for exactly those
 * with `include_paths`. The cost of a read then depends on how many
 * such paths exist, not on the window.
 *
 * The index lives in D1 as one JSON row. `/api/v0/paths` lists paths by
 * ascending id, so keeping it current is one request for "everything
 * after the last id seen". The first build walks the whole list, a
 * bounded number of pages per read; until it is complete, callers fall
 * back to the paged read.
 */
import type { Env } from './env';
import { NATIVE_PLATFORMS, PLAY_PREFIX, platformPlayPrefix } from './platforms';

/** Every prefix a stats endpoint filters on. A path outside these is
 *  not indexed. */
export const INDEXED_PREFIXES: readonly string[] = [
  PLAY_PREFIX,
  ...NATIVE_PLATFORMS.map(platformPlayPrefix),
  'error: ',
  'report-broken: ',
  'favorite: ',
  'tab/',
  'genre/',
];

export const EVENT_PATHS_SQL = {
  select: 'SELECT value FROM gc_state WHERE key = ?',
  upsert:
    'INSERT INTO gc_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
} as const;

const STATE_KEY = 'event-paths-v1';
/** `/api/v0/paths` caps a call at 200 paths. */
const PATHS_PAGE_SIZE = 200;
/** Pages of the path list walked per read: enough to finish a first
 *  build in a few reads, few enough to stay inside one request's
 *  subrequest budget next to the hits calls. */
const PATHS_MAX_PAGES_PER_SYNC = 15;
/** `/stats/hits` caps a call at 100 paths. */
const HITS_CHUNK_SIZE = 100;
/** Hits calls in flight at once; GoatCounter allows 4 requests/second
 *  and a dashboard read makes two other calls alongside. */
const HITS_CONCURRENCY = 2;
const HITS_RETRY_PAUSE_MS = 1_000;

export interface EventPathIndex {
  /** Highest path id seen, indexed or not: the next sync starts after it. */
  after: number;
  /** False until the whole path list has been walked once. */
  complete: boolean;
  /** Indexed paths as [id, path]. */
  paths: Array<[number, string]>;
}

interface GcPathList {
  paths?: Array<{ id?: number; path?: string }>;
  more?: boolean;
}

export interface IndexedHit {
  path_id?: number;
  path: string;
  count: number;
}

interface GcHitList<H> {
  hits?: H[];
}

export type GcGet = <T>(path: string, env: Env) => Promise<T>;

function isIndexed(path: string): boolean {
  return INDEXED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function emptyIndex(): EventPathIndex {
  return { after: 0, complete: false, paths: [] };
}

function parseIndex(raw: string | null | undefined): EventPathIndex {
  if (!raw) return emptyIndex();
  try {
    const v = JSON.parse(raw) as Partial<EventPathIndex>;
    if (typeof v.after !== 'number' || !Array.isArray(v.paths)) return emptyIndex();
    const paths = v.paths.filter(
      (p): p is [number, string] =>
        Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'string',
    );
    return { after: v.after, complete: v.complete === true, paths };
  } catch {
    return emptyIndex();
  }
}

export async function loadEventPathIndex(env: Env): Promise<EventPathIndex> {
  const row = await env.DB.prepare(EVENT_PATHS_SQL.select)
    .bind(STATE_KEY)
    .first<{ value: string }>();
  return parseIndex(row?.value);
}

async function saveEventPathIndex(index: EventPathIndex, env: Env): Promise<void> {
  await env.DB.prepare(EVENT_PATHS_SQL.upsert)
    .bind(STATE_KEY, JSON.stringify(index), new Date().toISOString())
    .run();
}

/**
 * Bring the index up to date: read the paths after the last id seen and
 * keep the ones the stats endpoints read. Stops after
 * `PATHS_MAX_PAGES_PER_SYNC` pages; `complete` says whether the end of
 * the list was reached. Saved only when something changed.
 */
export async function syncEventPathIndex(env: Env, gcGet: GcGet): Promise<EventPathIndex> {
  const stored = await loadEventPathIndex(env);
  const index: EventPathIndex = { ...stored, paths: [...stored.paths] };
  const known = new Set(index.paths.map(([id]) => id));
  let reachedEnd = false;

  for (let page = 0; page < PATHS_MAX_PAGES_PER_SYNC; page++) {
    const params = new URLSearchParams({ limit: String(PATHS_PAGE_SIZE) });
    if (index.after > 0) params.set('after', String(index.after));
    const data = await gcGet<GcPathList>(`/paths?${params}`, env);
    // Not a path list at all: leave the index as it is.
    if (!Array.isArray(data.paths)) break;
    let advanced = false;
    for (const p of data.paths) {
      if (typeof p.id !== 'number' || typeof p.path !== 'string') continue;
      if (p.id > index.after) {
        index.after = p.id;
        advanced = true;
      }
      if (isIndexed(p.path) && !known.has(p.id)) {
        known.add(p.id);
        index.paths.push([p.id, p.path]);
      }
    }
    if (!data.more) {
      reachedEnd = true;
      break;
    }
    // `more` without a higher id: the cursor is not being honoured.
    // Stop without calling the index complete, so reads keep using the
    // paged fallback instead of trusting a partial list.
    if (!advanced) break;
  }

  // Once complete it stays complete: later syncs only append.
  index.complete = stored.complete || reachedEnd;
  const changed =
    index.after !== stored.after ||
    index.complete !== stored.complete ||
    index.paths.length !== stored.paths.length;
  if (changed) await saveEventPathIndex(index, env);
  return index;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Hits of the window for every indexed path under one of `prefixes`,
 * sorted by count like GoatCounter's own list. Returns null when the
 * index is not complete yet, so the caller can use the paged read.
 *
 * A chunk that fails is tried once more after a pause (a 429 from the
 * rate limit clears within a second); a second failure fails the read,
 * because a silent gap here would not be "the less-played paths" but an
 * arbitrary hundred.
 */
export async function fetchIndexedHits<H extends IndexedHit>(
  start: string,
  prefixes: readonly string[],
  env: Env,
  gcGet: GcGet,
  opts: { daily?: boolean } = {},
): Promise<H[] | null> {
  const index = await syncEventPathIndex(env, gcGet);
  if (!index.complete) return null;

  const ids = index.paths
    .filter(([, path]) => prefixes.some((prefix) => path.startsWith(prefix)))
    .map(([id]) => id);
  if (ids.length === 0) return [];

  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += HITS_CHUNK_SIZE) {
    chunks.push(ids.slice(i, i + HITS_CHUNK_SIZE));
  }

  const readChunk = async (chunk: number[]): Promise<H[]> => {
    const params = new URLSearchParams({
      start,
      limit: String(HITS_CHUNK_SIZE),
      daily: opts.daily === false ? 'false' : 'true',
      include_paths: chunk.join(','),
    });
    const path = `/stats/hits?${params}`;
    try {
      return (await gcGet<GcHitList<H>>(path, env)).hits ?? [];
    } catch {
      await sleep(HITS_RETRY_PAUSE_MS);
      return (await gcGet<GcHitList<H>>(path, env)).hits ?? [];
    }
  };

  const hits: H[] = [];
  for (let i = 0; i < chunks.length; i += HITS_CONCURRENCY) {
    const round = await Promise.all(chunks.slice(i, i + HITS_CONCURRENCY).map(readChunk));
    for (const list of round) hits.push(...list);
  }

  // Only what was asked for and actually counted in the window.
  const wanted = hits.filter(
    (h) => h.count > 0 && prefixes.some((prefix) => h.path.startsWith(prefix)),
  );
  wanted.sort((a, b) => b.count - a.count);
  return wanted;
}
