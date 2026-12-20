import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchByUuid } from './rb-client.mjs';

// Upstream as the fake mirror sees it: uuid → record. Deleting a key is
// Radio Browser deleting the record.
let upstream;
let byuuidCalls;
let dir;
let cacheFile;
// Passed explicitly so the test never writes the shared .cache/rb-server.
const server = 'https://mirror.example';

const rec = (uuid, extra = {}) => ({ stationuuid: uuid, name: uuid, url: `https://s.example/${uuid}`, ...extra });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rb-client-'));
  cacheFile = join(dir, 'rb-byuuid.json');
  upstream = { a: rec('a'), b: rec('b', { favicon: 'https://s.example/b.png' }) };
  byuuidCalls = 0;
  vi.stubGlobal('fetch', async (url) => {
    const u = String(url);
    byuuidCalls += 1;
    const uuids = new URL(u).searchParams.get('uuids').split(',');
    return { ok: true, json: async () => uuids.map((id) => upstream[id]).filter(Boolean) };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

/** Make the cache look older than the freshness window. */
function ageCache() {
  const cache = JSON.parse(readFileSync(cacheFile, 'utf8'));
  cache.fetchedAt = 1;
  writeFileSync(cacheFile, JSON.stringify(cache));
}

describe('fetchByUuid and deleted uuids (#815)', () => {
  it('does not refetch on a fresh cache when the only misses are known deleted uuids', async () => {
    delete upstream.b;
    expect((await fetchByUuid(['a', 'b'], { cacheFile, server })).map((r) => r.stationuuid)).toEqual(['a']);
    expect(byuuidCalls).toBe(1);
    expect((await fetchByUuid(['a', 'b'], { cacheFile, server })).map((r) => r.stationuuid)).toEqual(['a']);
    expect(byuuidCalls).toBe(1);
  });

  it('still refetches for a uuid it has never asked about', async () => {
    await fetchByUuid(['a'], { cacheFile, server });
    await fetchByUuid(['a', 'b'], { cacheFile, server });
    expect(byuuidCalls).toBe(2);
  });

  it('keeps the last known record of a uuid deleted between refreshes', async () => {
    await fetchByUuid(['a', 'b'], { cacheFile, server });
    delete upstream.b;
    ageCache();
    const live = await fetchByUuid(['a', 'b'], { cacheFile, server });
    expect(live.map((r) => r.stationuuid)).toEqual(['a']);

    const all = await fetchByUuid(['a', 'b'], { cacheFile, server, includeGone: true });
    expect(all.map((r) => r.stationuuid)).toEqual(['a', 'b']);
    expect(all[1].favicon).toBe('https://s.example/b.png');
    expect(all[1]._goneSince).toBeGreaterThan(1);
    expect(all[0]._goneSince).toBeUndefined();
  });

  it('keeps the first deletion date and the record across later refreshes', async () => {
    await fetchByUuid(['a', 'b'], { cacheFile, server });
    delete upstream.b;
    ageCache();
    const [, first] = await fetchByUuid(['a', 'b'], { cacheFile, server, includeGone: true });
    ageCache();
    const [, second] = await fetchByUuid(['a', 'b'], { cacheFile, server, includeGone: true });
    expect(second._goneSince).toBe(first._goneSince);
    expect(second.favicon).toBe('https://s.example/b.png');
  });

  it('returns nothing for a deleted uuid it never had a record for', async () => {
    delete upstream.b;
    const all = await fetchByUuid(['a', 'b'], { cacheFile, server, includeGone: true });
    expect(all.map((r) => r.stationuuid)).toEqual(['a']);
  });

  it('treats a uuid that comes back upstream as live again', async () => {
    delete upstream.b;
    await fetchByUuid(['a', 'b'], { cacheFile, server });
    upstream.b = rec('b');
    ageCache();
    const all = await fetchByUuid(['a', 'b'], { cacheFile, server, includeGone: true });
    expect(all.map((r) => r._goneSince)).toEqual([undefined, undefined]);
    expect(JSON.parse(readFileSync(cacheFile, 'utf8')).gone).toEqual({});
  });

  it('offline: a known deleted uuid is not a cache miss', async () => {
    delete upstream.b;
    await fetchByUuid(['a', 'b'], { cacheFile, server });
    const out = await fetchByUuid(['a', 'b'], { cacheFile, server, offline: true });
    expect(out.map((r) => r.stationuuid)).toEqual(['a']);
  });
});
