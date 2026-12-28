/** Which seasonal decorations are on, by the visitor's own calendar.
 *  Christmas: 1–30 December. New Year: 31 December – 6 January. The page
 *  switches by itself; no deploy is needed on the day. */
import { getString, setString } from './storage';

export type Season = 'christmas' | 'newyear';

/** The key predates New Year ("snow"); kept so an earlier "off" still holds. */
const DECORATIONS_KEY = 'rrradio.snow';

export function seasonOn(d: Date): Season | null {
  const month = d.getMonth();
  const day = d.getDate();
  if (month === 11) return day === 31 ? 'newyear' : 'christmas';
  if (month === 0 && day <= 6) return 'newyear';
  return null;
}

/** `?snow` and `?newyear` in the URL force a season, for a look at any date. */
export function currentSeason(d: Date, search: string): Season | null {
  const params = new URLSearchParams(search);
  if (params.has('newyear')) return 'newyear';
  if (params.has('snow')) return 'christmas';
  return seasonOn(d);
}

/** The year being welcomed: the next one in December, else this one. */
export function yearWelcomed(d: Date): number {
  return d.getFullYear() + (d.getMonth() === 11 ? 1 : 0);
}

/** Digits 0–9 as five rows of three pixels, one bit per pixel. */
const DIGITS = [
  [7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 1, 1], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7],
];

/** SVG path for a number in 3×5 pixel digits, one unit apart, at (0, 0). */
export function pixelNumberPath(value: number): string {
  let path = '';
  [...String(value)].forEach((char, i) => {
    DIGITS[Number(char)].forEach((bits, y) => {
      for (let x = 0; x < 3; x++) {
        if (bits & (4 >> x)) path += `M${i * 4 + x} ${y}h1v1h-1z`;
      }
    });
  });
  return path;
}

export function decorationsEnabled(): boolean {
  return getString(DECORATIONS_KEY) !== '0';
}

export function setDecorationsEnabled(on: boolean): void {
  setString(DECORATIONS_KEY, on ? '1' : '0');
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
