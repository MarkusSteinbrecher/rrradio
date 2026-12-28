/// <reference lib="dom" />
import { describe, expect, it } from 'vitest';
import { renderAdFreePage } from '../tools/lib/ad-free-page.mjs';
import { adFreeIntro, adFreeLogoStations, isAdFree, isAdFreePath } from './ad-free';
import type { Station } from './types';

const st = (id: string, extra: Partial<Station> = {}): Station => ({
  id,
  name: id,
  streamUrl: 'https://x/',
  ads: 'none',
  favicon: 'f',
  ...extra,
});

describe('ad-free', () => {
  it('matches only the page itself', () => {
    expect(isAdFreePath('/ad-free/')).toBe(true);
    expect(isAdFreePath('/ad-free')).toBe(true);
    expect(isAdFreePath('/')).toBe(false);
    expect(isAdFreePath('/station/ad-free/')).toBe(false);
  });

  it('counts only stations labelled as carrying no advertising', () => {
    expect(isAdFree(st('a'))).toBe(true);
    expect(isAdFree(st('b', { ads: 'sponsors' }))).toBe(false);
    expect(isAdFree(st('c', { ads: undefined }))).toBe(false);
  });

  it('shows the same intro as the pre-rendered page', () => {
    const root = document.createElement('main');
    root.innerHTML = renderAdFreePage({ groups: [], total: 0 }, { site: 'https://rrradio.org' }).html;
    const text = (el: Element | null): string[] => [...(el?.children ?? [])].map((c) => c.textContent ?? '');
    expect(text(adFreeIntro())).toEqual(text(root.querySelector('.ad-free__intro')));
  });

  it('picks logos of different broadcasters', () => {
    const picks = adFreeLogoStations([
      st('cbc-1', { broadcaster: 'cbc' }),
      st('cbc-2', { broadcaster: 'cbc' }),
      st('no-logo', { favicon: undefined }),
      st('ads', { ads: undefined }),
      st('x', { broadcaster: 'independent' }),
      st('y', { broadcaster: 'independent' }),
    ]);
    expect(picks.map((s) => s.id)).toEqual(['cbc-1', 'x', 'y']);
  });
});
