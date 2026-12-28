/// <reference lib="dom" />
import { describe, expect, it } from 'vitest';
import { isAdFreePath, readAdFreePage } from './ad-free';
import type { Station } from './types';

const st = (id: string, ads?: Station['ads']): Station => ({ id, name: id, streamUrl: 'https://x/', ads });

describe('isAdFreePath', () => {
  it('matches only the page itself', () => {
    expect(isAdFreePath('/ad-free/')).toBe(true);
    expect(isAdFreePath('/ad-free')).toBe(true);
    expect(isAdFreePath('/')).toBe(false);
    expect(isAdFreePath('/station/ad-free/')).toBe(false);
  });
});

describe('readAdFreePage', () => {
  it('takes the channels and the intro from the pre-rendered list', () => {
    const root = document.createElement('main');
    root.innerHTML =
      '<section id="ad-free"><div class="ad-free__intro"><h1>T</h1></div><ul><li data-station-id="a"></li></ul></section>';
    const page = readAdFreePage(root);
    expect(page.has(st('a'))).toBe(true);
    // Labelled, but left off the page (its stream is down).
    expect(page.has(st('b', 'none'))).toBe(false);
    expect(page.intro?.textContent).toBe('T');
    // The list keeps its own intro for as long as it is shown.
    expect(page.list?.querySelector('h1')).not.toBeNull();
  });

  it('falls back to the label without a pre-rendered list', () => {
    const page = readAdFreePage(document.createElement('main'));
    expect(page.list).toBeNull();
    expect(page.has(st('a', 'none'))).toBe(true);
    expect(page.has(st('b', 'sponsors'))).toBe(false);
    expect(page.has(st('c'))).toBe(false);
  });
});
