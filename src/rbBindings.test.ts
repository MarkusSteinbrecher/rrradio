import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRbBindings, preferCurated, withoutListed } from './rbBindings';
import type { Station } from './types';

const RMF_UUID = '399b7c2a-6680-11e8-b15b-52543be04c81';

const raw = (id: string, name = id): Station => ({
  id,
  name,
  streamUrl: `https://raw.example/${id}`,
});

const rmf: Station = {
  id: 'pl-rmf-fm',
  name: 'RMF FM',
  streamUrl: 'https://rs202-krk.rmfstream.pl/rmf_fm',
  favicon: 'https://example.org/rmf.png',
};

describe('preferCurated', () => {
  const bindings = { [RMF_UUID]: 'pl-rmf-fm' };

  it('swaps a bound result for the catalog station', () => {
    const out = preferCurated([raw('a'), raw(RMF_UUID, 'RMF FM'), raw('b')], bindings, [rmf]);
    expect(out.map((s) => s.id)).toEqual(['a', 'pl-rmf-fm', 'b']);
    expect(out[1]).toBe(rmf);
  });

  it('lists the catalog station once when it is already in the list', () => {
    const before = preferCurated([rmf, raw(RMF_UUID)], bindings, [rmf]);
    expect(before).toEqual([rmf]);
    const after = preferCurated([raw(RMF_UUID), rmf], bindings, [rmf]);
    expect(after).toEqual([rmf]);
  });

  it('collapses two records bound to the same catalog station', () => {
    const out = preferCurated(
      [raw('u1'), raw('u2')],
      { u1: 'pl-rmf-fm', u2: 'pl-rmf-fm' },
      [rmf],
    );
    expect(out).toEqual([rmf]);
  });

  it('leaves unbound results unchanged', () => {
    const results = [raw('a'), raw('b')];
    expect(preferCurated(results, bindings, [rmf])).toEqual(results);
    expect(preferCurated(results, {}, [])).toEqual(results);
  });

  it('keeps the raw result when the bound station is not in the catalog', () => {
    const results = [raw(RMF_UUID)];
    expect(preferCurated(results, bindings, [])).toEqual(results);
  });

  it('does not treat object built-ins as bindings', () => {
    const results = [raw('constructor'), raw('toString')];
    expect(preferCurated(results, {}, [rmf])).toEqual(results);
  });
});

describe('withoutListed', () => {
  it('drops results already listed, by id', () => {
    expect(withoutListed([raw('a'), rmf, raw('b')], [rmf]).map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('returns everything when nothing is listed', () => {
    expect(withoutListed([raw('a')], [])).toEqual([raw('a')]);
  });
});

describe('loadRbBindings', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('falls back to an empty map on failure, retries, then caches a good load', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('nope', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([1, 2])))
      .mockResolvedValue(new Response(JSON.stringify({ [RMF_UUID]: 'pl-rmf-fm' })));
    vi.stubGlobal('fetch', fetchMock);

    expect(await loadRbBindings()).toEqual({});
    expect(await loadRbBindings()).toEqual({});
    expect(await loadRbBindings()).toEqual({ [RMF_UUID]: 'pl-rmf-fm' });
    expect(await loadRbBindings()).toEqual({ [RMF_UUID]: 'pl-rmf-fm' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^\/rb-bindings\.json$/);
  });
});
