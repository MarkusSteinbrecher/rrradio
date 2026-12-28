import type { Station } from './types';

/**
 * Stations without advertising: the `ads` label of the catalog
 * (docs/operations.md, "Advertising"), used by the "Without ads" filter and by
 * the /ad-free/ page, which opens Browse with that filter on.
 */

export function isAdFreePath(pathname: string): boolean {
  return /^\/ad-free\/?$/.test(pathname);
}

/** `sponsors` does not count: those stations may name sponsors on air. */
export function isAdFree(station: Station): boolean {
  return station.ads === 'none';
}

/** Heading and note above the ad-free station cards. /ad-free/ carries the
 *  same text pre-rendered (tools/lib/ad-free-page.mjs). */
export function adFreeIntro(): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'ad-free__intro';
  const title = document.createElement('h1');
  title.textContent = 'Radio without ads';
  const note = document.createElement('p');
  note.textContent =
    'Based on the broadcasters’ own statements, not on measured audio. The list is not complete.';
  wrap.append(title, note);
  return wrap;
}

/** The first `max` stations with a logo, one per broadcaster where the
 *  catalog names one, so the card does not show the same brand twice. */
export function adFreeLogoStations(ordered: Station[], max = 3): Station[] {
  const seen = new Set<string>();
  const out: Station[] = [];
  for (const s of ordered) {
    if (out.length >= max) break;
    if (!isAdFree(s) || !s.favicon) continue;
    const brand = s.broadcaster && s.broadcaster !== 'independent' ? s.broadcaster : s.id;
    if (seen.has(brand)) continue;
    seen.add(brand);
    out.push(s);
  }
  return out;
}
