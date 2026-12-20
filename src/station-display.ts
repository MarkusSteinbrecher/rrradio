/**
 * Pure display helpers for a Station — initials block fallback when
 * no favicon loads, deterministic favicon class for color tinting.
 * Extracted from `src/main.ts` (audit #77).
 */

/** Up-to-2-letter initials from the station name; falls back to "··". */
export function stationInitials(name: string): string {
  const parts = name
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const letters = parts.slice(0, 2).map((w) => w[0]).join('').toUpperCase().slice(0, 2);
  return letters || '··';
}

/** Deterministic CSS class for the favicon block. Hashes the id to
 *  pick one of four broadcaster-tinted classes so identical ids get
 *  the same color across renders. Empty / unknown id → "fav". */
export function faviconClass(id: string): string {
  if (!id) return 'fav';
  const sum = id.charCodeAt(0) + id.charCodeAt(id.length - 1);
  return ['fav', 'fav fav-bbc', 'fav fav-soma', 'fav fav-fip'][sum % 4];
}

/** ISO 3166-1 alpha-2 → flag emoji via regional indicator code points.
 *  Renders as a real flag on Apple / Linux; Windows shows the two-letter
 *  code (Windows ships no flag font for political reasons). Returns
 *  empty string for unknown / blank codes so the caller can no-op. */
export function flagEmoji(country: string | undefined): string {
  if (!country || country.length !== 2) return '';
  const A = 0x1f1e6 - 'A'.charCodeAt(0);
  const cc = country.toUpperCase();
  return String.fromCodePoint(cc.charCodeAt(0) + A, cc.charCodeAt(1) + A);
}

/** What activating a station row does right now. */
export type RowAction = 'play' | 'pause' | 'select';

const ROW_ACTION_VERB: Record<RowAction, string> = {
  play: 'Play',
  pause: 'Pause',
  select: 'Select',
};

/** Accessible name of a station row (`div.row[role=button]`), e.g.
 *  "Play FM4, Austria". Without it the row is an anonymous button to a
 *  screen reader or a browser-driving agent (#964). The country is left
 *  out when unknown. The web app is English-only, so the wording lives
 *  here until the web draws strings from `i18n/`. */
export function stationRowLabel(
  name: string,
  country: string | undefined,
  action: RowAction = 'play',
): string {
  const station = name.trim() || 'station';
  const place = country?.trim();
  return `${ROW_ACTION_VERB[action]} ${place ? `${station}, ${place}` : station}`;
}

/** Tab title: the playing station while audio plays ("FM4 · rrradio"),
 *  otherwise the title the page was served with (the homepage's, or a
 *  `/station/<id>/` landing page's own SEO title). Paused, loading and
 *  failed streams keep the page's title, so the title is a cheap,
 *  truthful check that something is on air (#964). */
export function documentTitle(
  np: { state: string; station: { name: string } },
  pageTitle: string,
): string {
  const name = np.station.name.trim();
  return np.state === 'playing' && name ? `${name} · rrradio` : pageTitle;
}
