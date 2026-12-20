import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLists, setLists } from './lists';
import { catalogLookup, hasUnmatched, refreshSaved, syncSavedStations } from './savedSync';
import { getFavorites, getRecents, setCustom, setFavorites, setRecents } from './storage';
import type { Station } from './types';

/** In-memory localStorage stub, same approach as storage.test.ts. */
const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
});

const st = (id: string, streamUrl: string, extra: Partial<Station> = {}): Station => ({
  id,
  name: id,
  streamUrl,
  ...extra,
});

const gds = st('ch-gds-fm', 'https://live.gds.fm/main.mp3', {
  favicon: 'https://gds.fm/icon.png',
  streams: [{ url: 'https://live.gds.fm/low.aac' } as NonNullable<Station['streams']>[number]],
});
const fm4 = st('fm4', 'https://orf.example/fm4.mp3');
const lookup = catalogLookup([gds, fm4]);
const none = new Set<string>();

describe('refreshSaved', () => {
  it('replaces a stale copy with the catalog record of the same id', () => {
    const stale = st('ch-gds-fm', 'https://dead.example/old.mp3');
    expect(refreshSaved([fm4, stale], lookup, none)).toEqual([fm4, gds]);
  });

  it('returns the same array when nothing changed', () => {
    const saved = [fm4, gds];
    expect(refreshSaved(saved, lookup, none)).toBe(saved);
  });

  it('swaps a Radio Browser record for the catalog station with its address', () => {
    const rb = st('fd35b7de', 'http://LIVE.gds.fm:80/main.mp3');
    expect(refreshSaved([rb], lookup, none)).toEqual([gds]);
    const variant = st('aaaa', 'https://live.gds.fm/low.aac');
    expect(refreshSaved([variant], lookup, none)).toEqual([gds]);
  });

  it('swaps a bound record whose address differs', () => {
    const rb = st('fd35b7de', 'https://elsewhere.example/gds');
    expect(refreshSaved([rb], lookup, none, { fd35b7de: 'ch-gds-fm' })).toEqual([gds]);
  });

  it('drops the copy when the catalog station is already saved', () => {
    const rb = st('fd35b7de', 'https://live.gds.fm/main.mp3');
    expect(refreshSaved([rb, fm4, gds], lookup, none)).toEqual([gds, fm4]);
  });

  it('leaves custom stations and stations the catalog does not carry', () => {
    const custom = st('custom-1', 'https://live.gds.fm/main.mp3');
    const other = st('zzzz', 'https://other.example/a.mp3');
    const saved = [custom, other];
    expect(refreshSaved(saved, lookup, new Set(['custom-1']))).toBe(saved);
  });
});

describe('hasUnmatched', () => {
  it('is true only for a saved station no rule can place', () => {
    expect(hasUnmatched([fm4, st('x', 'https://live.gds.fm/main.mp3')], lookup, none)).toBe(false);
    expect(hasUnmatched([st('x', 'https://other.example/a')], lookup, none)).toBe(true);
    expect(hasUnmatched([st('custom-1', 'https://other.example/a')], lookup, new Set(['custom-1']))).toBe(false);
  });
});

describe('syncSavedStations', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('rewrites favorites, recents and lists, and reports the change', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const stale = st('ch-gds-fm', 'https://dead.example/old.mp3');
    setFavorites([stale, fm4]);
    setRecents([st('fd35b7de', 'https://live.gds.fm/main.mp3')]);
    setLists([{ id: 'l1', name: 'Mine', stations: [stale], createdAt: 1 }]);

    expect(await syncSavedStations([gds, fm4])).toBe(true);
    expect(getFavorites()).toEqual([gds, fm4]);
    expect(getRecents()).toEqual([gds]);
    expect(getLists()[0].stations).toEqual([gds]);
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(await syncSavedStations([gds, fm4])).toBe(false);
  });

  it('fetches the bindings only for a station it cannot place otherwise', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ fd35b7de: 'ch-gds-fm' })));
    setCustom([st('custom-1', 'https://mine.example/a')]);
    setFavorites([st('custom-1', 'https://mine.example/a'), st('fd35b7de', 'https://moved.example/gds')]);

    expect(await syncSavedStations([gds, fm4])).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(getFavorites().map((s) => s.id)).toEqual(['custom-1', 'ch-gds-fm']);
  });

  it('does nothing before the catalog has loaded', async () => {
    setFavorites([st('ch-gds-fm', 'https://dead.example/old.mp3')]);
    expect(await syncSavedStations([])).toBe(false);
    expect(getFavorites()[0].streamUrl).toBe('https://dead.example/old.mp3');
  });
});
