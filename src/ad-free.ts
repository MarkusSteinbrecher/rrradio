import type { Station } from './types';

/**
 * The /ad-free/ page: the app opened on the channels without advertising.
 *
 * `tools/build-station-pages.mjs` writes the list into `#content` as plain
 * links (`#ad-free`), for search engines and for the moments before the
 * catalog loads. The app takes the page's intro and station ids from it, so
 * both show the same channels.
 */

export function isAdFreePath(pathname: string): boolean {
  return /^\/ad-free\/?$/.test(pathname);
}

export interface AdFreePage {
  /** The pre-rendered list, shown until the catalog has loaded. */
  list: HTMLElement | null;
  /** Heading and note, kept above the station cards. */
  intro: HTMLElement | null;
  has: (station: Station) => boolean;
}

/** Read the pre-rendered page. Without one (`npm run dev`), the station's own
 *  label decides. */
export function readAdFreePage(root: ParentNode): AdFreePage {
  const list = root.querySelector<HTMLElement>('#ad-free');
  if (!list) return { list: null, intro: null, has: (s) => s.ads === 'none' };
  const ids = new Set(
    [...list.querySelectorAll<HTMLElement>('[data-station-id]')].map((el) => el.dataset.stationId),
  );
  const intro = list.querySelector<HTMLElement>('.ad-free__intro');
  return {
    list,
    intro: intro ? (intro.cloneNode(true) as HTMLElement) : null,
    has: (s) => ids.has(s.id),
  };
}
