/**
 * The index of GoatCounter paths the stats endpoints read
 * (rrradio-ios#226): built from `/paths`, kept in D1, and used to ask
 * `/stats/hits` for exactly those paths.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from './env';
import {
  type GcGet,
  fetchIndexedHits,
  loadEventPathIndex,
  syncEventPathIndex,
} from './event-paths';
import { FakeD1 } from './test-d1';

let db: FakeD1;
let ENV: Env;

beforeEach(() => {
  db = new FakeD1();
  ENV = {
    GOATCOUNTER_SITE: 'test.goatcounter.com',
    GOATCOUNTER_TOKEN: 'gc-token',
    ADMIN_TOKEN: 'admin-token',
    ALLOWED_ORIGIN: 'https://rrradio.org',
    DB: db.asD1(),
  };
});

interface FakePath {
  id: number;
  path: string;
}

/** A GoatCounter with `paths`, answering `/paths` and `/stats/hits`
 *  the way the real one does: ascending ids after a cursor, hits only
 *  for the ids asked for. */
function fakeGc(paths: FakePath[], counts: Record<number, number> = {}) {
  const calls: URL[] = [];
  const get = (async (path: string) => {
    const u = new URL(`https://gc.test${path}`);
    calls.push(u);
    if (u.pathname === '/paths') {
      const after = Number(u.searchParams.get('after') ?? 0);
      const limit = Number(u.searchParams.get('limit'));
      const rest = paths.filter((p) => p.id > after).sort((a, b) => a.id - b.id);
      return { paths: rest.slice(0, limit), more: rest.length > limit };
    }
    if (u.pathname === '/stats/hits') {
      const ids = (u.searchParams.get('include_paths') ?? '').split(',').map(Number);
      const hits = paths
        .filter((p) => ids.includes(p.id) && counts[p.id] !== undefined)
        .map((p) => ({ path_id: p.id, path: p.path, count: counts[p.id] }));
      return { hits, more: false };
    }
    throw new Error(`unexpected ${path}`);
  }) as GcGet;
  return { get, calls };
}

describe('syncEventPathIndex', () => {
  it('walks the path list and keeps only the paths the stats read', async () => {
    const paths: FakePath[] = [];
    for (let id = 1; id <= 450; id++) paths.push({ id, path: `/station/s${id}/` });
    paths[9] = { id: 10, path: 'play: FM4' };
    paths[249] = { id: 250, path: 'play-ios: SRF 1' };
    paths[399] = { id: 400, path: 'error: Dead FM' };
    paths[420] = { id: 421, path: 'playlist/not-a-play' };
    const gc = fakeGc(paths);

    const index = await syncEventPathIndex(ENV, gc.get);

    expect(index.complete).toBe(true);
    expect(index.after).toBe(450);
    expect(index.paths).toEqual([
      [10, 'play: FM4'],
      [250, 'play-ios: SRF 1'],
      [400, 'error: Dead FM'],
    ]);
    // Three pages of 200, each after the last id of the one before.
    expect(gc.calls.map((u) => u.searchParams.get('after'))).toEqual([null, '200', '400']);
    expect(gc.calls.every((u) => u.searchParams.get('limit') === '200')).toBe(true);
    expect(await loadEventPathIndex(ENV)).toEqual(index);
  });

  it('later asks only for the paths after the last id seen', async () => {
    const paths: FakePath[] = [{ id: 1, path: 'play: FM4' }];
    await syncEventPathIndex(ENV, fakeGc(paths).get);

    paths.push({ id: 2, path: '/about/' }, { id: 3, path: 'play-ios: FM4' });
    const gc = fakeGc(paths);
    const index = await syncEventPathIndex(ENV, gc.get);

    expect(gc.calls).toHaveLength(1);
    expect(gc.calls[0].searchParams.get('after')).toBe('1');
    expect(index.paths).toEqual([
      [1, 'play: FM4'],
      [3, 'play-ios: FM4'],
    ]);
    expect(index.after).toBe(3);
  });

  it('stays incomplete until the whole list is walked, then continues where it stopped', async () => {
    // 15 pages of 200 per sync: 3500 paths need two.
    const paths: FakePath[] = [];
    for (let id = 1; id <= 3500; id++) paths.push({ id, path: id % 500 === 0 ? `play: S${id}` : `/p/${id}` });

    const first = await syncEventPathIndex(ENV, fakeGc(paths).get);
    expect(first.complete).toBe(false);
    expect(first.after).toBe(3000);

    const gc = fakeGc(paths);
    const second = await syncEventPathIndex(ENV, gc.get);
    expect(gc.calls[0].searchParams.get('after')).toBe('3000');
    expect(second.complete).toBe(true);
    expect(second.paths.map(([id]) => id)).toEqual([500, 1000, 1500, 2000, 2500, 3000, 3500]);
  });

  it('does not call the index complete when the cursor is ignored', async () => {
    // Always the same first page with `more`: an upstream that does not
    // honour `after`.
    const get = (async () => ({ paths: [{ id: 1, path: 'play: FM4' }], more: true })) as GcGet;
    const index = await syncEventPathIndex(ENV, get);
    expect(index.complete).toBe(false);
  });

  it('leaves the index alone when the answer is not a path list', async () => {
    const get = (async () => ({ stats: [], total: 0 })) as GcGet;
    const index = await syncEventPathIndex(ENV, get);
    expect(index).toEqual({ after: 0, complete: false, paths: [] });
    expect(db.state.size).toBe(0);
  });
});

describe('fetchIndexedHits', () => {
  it('returns null while the index is incomplete', async () => {
    const get = (async () => ({ paths: [{ id: 1, path: 'play: FM4' }], more: true })) as GcGet;
    expect(await fetchIndexedHits('2026-11-01', ['play: '], ENV, get)).toBeNull();
  });

  it('asks for the indexed paths of the prefixes in chunks of 100', async () => {
    const paths: FakePath[] = [];
    const counts: Record<number, number> = {};
    for (let id = 1; id <= 250; id++) {
      paths.push({ id, path: `play: Station ${id}` });
      counts[id] = id === 250 ? 1 : 0;
    }
    paths.push({ id: 251, path: 'play-ios: Station 250' }, { id: 252, path: 'error: Dead FM' });
    counts[251] = 1;
    counts[252] = 7;
    counts[3] = 40;
    const gc = fakeGc(paths, counts);

    const hits = await fetchIndexedHits('2026-11-01', ['play: ', 'play-ios: '], ENV, gc.get);

    const hitCalls = gc.calls.filter((u) => u.pathname === '/stats/hits');
    // 251 play paths: three chunks; the error path is not asked for.
    expect(hitCalls.map((u) => u.searchParams.get('include_paths')!.split(',').length)).toEqual([100, 100, 51]);
    expect(hitCalls.every((u) => u.searchParams.get('limit') === '100')).toBe(true);
    expect(hitCalls.every((u) => u.searchParams.get('start') === '2026-11-01')).toBe(true);
    expect(hitCalls.some((u) => u.searchParams.get('include_paths')!.split(',').includes('252'))).toBe(false);
    // Counted paths only, most-counted first.
    expect(hits).toEqual([
      { path_id: 3, path: 'play: Station 3', count: 40 },
      { path_id: 250, path: 'play: Station 250', count: 1 },
      { path_id: 251, path: 'play-ios: Station 250', count: 1 },
    ]);
  });

  it('is empty, not a fallback, when nothing is indexed for the prefix', async () => {
    const gc = fakeGc([{ id: 1, path: 'play: FM4' }], { 1: 3 });
    expect(await fetchIndexedHits('2026-11-01', ['favorite: '], ENV, gc.get)).toEqual([]);
    expect(gc.calls.filter((u) => u.pathname === '/stats/hits')).toHaveLength(0);
  });

  it('tries a failed chunk once more, and fails the read if it fails again', async () => {
    const base = fakeGc([{ id: 1, path: 'play: FM4' }], { 1: 3 });
    let failures = 1;
    const flaky = (async (path: string, env: Env) => {
      if (path.startsWith('/stats/hits') && failures-- > 0) throw new Error('gc 429');
      return base.get(path, env);
    }) as GcGet;
    expect(await fetchIndexedHits('2026-11-01', ['play: '], ENV, flaky)).toHaveLength(1);

    const dead = (async (path: string, env: Env) => {
      if (path.startsWith('/stats/hits')) throw new Error('gc 500');
      return base.get(path, env);
    }) as GcGet;
    await expect(fetchIndexedHits('2026-11-01', ['play: '], ENV, dead)).rejects.toThrow('gc 500');
  }, 10_000);
});
