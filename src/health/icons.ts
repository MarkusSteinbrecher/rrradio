/**
 * Icons for the station dashboard, in the app's line style (24×24,
 * 1.5 stroke, round caps; src/icons.ts). Built with createElementNS: the
 * page's CSP has no 'unsafe-inline' and the page writes no innerHTML.
 *
 * An icon is decoration next to a label, or carries a label of its own
 * (`title` + aria-label on the wrapper) where it stands alone.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Path data per icon; a leading "c:" entry is a circle "cx cy r", a
 *  leading "f:" entry a filled path with no stroke (the Apple mark). */
const PATHS = {
  // Checks
  stream: ['c:12 12 2', 'M7.8 16.2a6 6 0 0 1 0-8.4', 'M16.2 7.8a6 6 0 0 1 0 8.4', 'M4.9 19.1a10 10 0 0 1 0-14.2', 'M19.1 4.9a10 10 0 0 1 0 14.2'],
  np: ['M9 18V5l11-2v13', 'c:6 18 3', 'c:17 16 3'],
  logo: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'c:9 9 2', 'm21 15-4.6-4.6a1.4 1.4 0 0 0-2 0L5 20'],
  home: ['c:12 12 9', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
  // Features
  lyrics: ['M4 6h12', 'M4 11h9', 'M4 16h6', 'M17 19v-7.5l4-1v6.5', 'c:15 19 2'],
  program: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M3 10h18', 'M8 3v4', 'M16 3v4'],
  // Table and tabs
  plays: ['M7 4.5v15a.75.75 0 0 0 1.15.63l11.5-7.5a.75.75 0 0 0 0-1.26L8.15 3.87A.75.75 0 0 0 7 4.5z'],
  country: ['M4 21V4', 'M4 4.5c5-2.5 8 2.5 14 0v9c-6 2.5-9-2.5-14 0'],
  work: ['M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.1-.7-.7-2.1z'],
  all: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  chevron: ['m9 18 6-6-6-6'],
  expand: ['M15 3h6v6', 'M9 21H3v-6', 'm21 3-7 7', 'm3 21 7-7'],
  close: ['m6 6 12 12', 'M18 6 6 18'],
  info: ['c:12 12 9', 'M12 11v5', 'M12 7.5v.01'],
  external: ['M14 4h6v6', 'M10 14 20 4', 'M20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5'],
  // Top nav (the app's section icons)
  fav: ['M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z'],
  library: ['M4 7a2 2 0 0 1 2-2h3l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z'],
  dashboard: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M21 20H3'],
  phone: ['M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M11 18h2'],
  apple: ['f:M16.37 12.6c-.02-2.13 1.74-3.15 1.82-3.2-.99-1.45-2.53-1.65-3.08-1.67-1.31-.13-2.56.77-3.22.77-.67 0-1.69-.75-2.78-.73-1.43.02-2.75.83-3.48 2.11-1.49 2.58-.38 6.39 1.07 8.48.71 1.02 1.55 2.17 2.65 2.13 1.07-.04 1.47-.69 2.76-.69 1.28 0 1.65.69 2.77.67 1.15-.02 1.87-1.04 2.57-2.07.81-1.19 1.14-2.34 1.16-2.4-.03-.01-2.22-.85-2.24-3.4zM14.26 6.35c.59-.71.98-1.7.87-2.69-.85.03-1.87.57-2.48 1.28-.54.63-1.02 1.63-.89 2.6.94.07 1.91-.48 2.5-1.19z'],
  visits: ['c:9 8 3.5', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16 4.6a3.5 3.5 0 0 1 0 6.8', 'M18 14.2a6.5 6.5 0 0 1 3.5 5.8'],
  // States
  yes: ['M20 6 9 17l-5-5'],
  warn: ['M12 4 2.8 19.5h18.4z', 'M12 10v4', 'M12 17v.01'],
  bad: ['c:12 12 9', 'm9 9 6 6', 'm15 9-6 6'],
  none: ['M7 12h10'],
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, className = 'icon'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  for (const d of PATHS[name]) {
    if (d.startsWith('c:')) {
      const [cx, cy, r] = d.slice(2).split(' ');
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', cx);
      c.setAttribute('cy', cy);
      c.setAttribute('r', r);
      svg.append(c);
    } else {
      const filled = d.startsWith('f:');
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', filled ? d.slice(2) : d);
      if (filled) {
        p.setAttribute('fill', 'currentColor');
        p.setAttribute('stroke', 'none');
      }
      svg.append(p);
    }
  }
  return svg;
}
