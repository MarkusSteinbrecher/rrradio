import type { Sport } from '../worker/src/strips/sports';

/** One line icon per sport for the sport card, 24×24, drawn in the
 *  current colour. Trusted SVG constants, never user data. */

const svg = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const BALL = '<circle cx="12" cy="12" r="9.5"/>';

export const SPORT_ICONS: Record<Sport, string> = {
  // The classic ball: a dark pentagon in the middle, a seam from each of
  // its corners, and a dark patch where each seam meets the edge.
  football: svg(
    `${BALL}<g fill="currentColor"><path d="M12 8.3 15.52 10.86 14.17 14.99H9.83L8.48 10.86z"/><path d="M12 5.7 8.6 3.13a9.5 9.5 0 0 1 6.8 0zM17.99 10.05l1.39-4.03a9.5 9.5 0 0 1 2.11 6.48zM15.7 17.1l4.27.07a9.5 9.5 0 0 1-5.51 4.01zM8.3 17.1l1.24 4.08a9.5 9.5 0 0 1-5.51-4.01zM6.01 10.05 2.51 12.5a9.5 9.5 0 0 1 2.11-6.48z"/></g><path d="M12 8.3V5.7M15.52 10.86l2.47-.81M14.17 14.99l1.53 2.11M9.83 14.99 8.3 17.1M8.48 10.86l-2.47-.81"/>`,
  ),
  cricket: svg('<path d="m14.5 3 6.5 6.5-9 9L5.5 12z"/><path d="m8.7 15.3-5.2 5.2"/><circle cx="18.5" cy="18.5" r="2"/>'),
  rugby: svg('<ellipse cx="12" cy="12" rx="10" ry="5.6" transform="rotate(-45 12 12)"/><path d="m9 15 6-6M10.2 11.2l2.6 2.6M11.9 9.5l2.6 2.6"/>'),
  motorsport: svg('<path d="M5 21V3.5"/><path d="M5 4.5c3-1.8 5 1.8 8 0s4-1 6 0v9c-2-1-3-1.8-6 0s-5-1.8-8 0"/><path d="M5 9c3-1.8 5 1.8 8 0s4-1 6 0M9 4.2v9M14 4v9"/>'),
  tennis: svg(`${BALL}<path d="M5.6 5.7c3.4 3.5 3.4 9.1 0 12.6M18.4 5.7c-3.4 3.5-3.4 9.1 0 12.6"/>`),
  golf: svg('<path d="M10 18V3l8 3.6-8 3.6"/><ellipse cx="12" cy="19" rx="8" ry="2.5"/>'),
  handball: svg(`${BALL}<path d="M12 3c-3.2 2.4-3.2 15.6 0 18M12 3c3.2 2.4 3.2 15.6 0 18M3.6 9h16.8M3.6 15h16.8"/>`),
  icehockey: svg('<path d="M16.5 3 11 16.5H4.5v3.5h7.8a2 2 0 0 0 1.9-1.3L19.5 4"/><ellipse cx="18.5" cy="19.5" rx="3" ry="1.5"/>'),
  winter: svg('<path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7"/><path d="m9.5 3.5 2.5 2 2.5-2M9.5 20.5l2.5-2 2.5 2M3 10.5l3-.9-.7-3M21 13.5l-3 .9.7 3M3 13.5l3 .9-.7 3M21 10.5l-3-.9.7-3"/>'),
  cycling: svg('<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="m6 16 4-7h5l3 7M10 9l4 7H6M9 6h3"/>'),
  athletics: svg('<circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.5M10 3h4M12 3v3M18.5 6.5l1.3-1.3"/>'),
  other: svg('<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>'),
};

/** The icon a strip names; the cup for one this version does not have. */
export function sportIcon(name: string | undefined): string {
  return (name !== undefined && Object.hasOwn(SPORT_ICONS, name) ? SPORT_ICONS[name as Sport] : undefined) ?? SPORT_ICONS.other;
}
