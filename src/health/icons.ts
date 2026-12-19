/**
 * Icons for the station dashboard, in the app's line style (24×24,
 * 1.5 stroke, round caps; src/icons.ts). Built with createElementNS: the
 * page's CSP has no 'unsafe-inline' and the page writes no innerHTML.
 *
 * An icon is decoration next to a label, or carries a label of its own
 * (`title` + aria-label on the wrapper) where it stands alone.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Path data per icon; a leading "c:" entry is a circle "cx cy r". */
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
  info: ['c:12 12 9', 'M12 11v5', 'M12 7.5v.01'],
  external: ['M14 4h6v6', 'M10 14 20 4', 'M20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5'],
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
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
  }
  return svg;
}
