/** Seasonal snow: a few slow flakes on a canvas, 1 December – 6 January.
 *  Decoration only — off with Reduce Motion, off via Settings, paused
 *  while the tab is hidden. The flake colour comes from the canvas's CSS
 *  `color`, so the stylesheet owns the light / dark look. */
import { getString, setString } from './storage';

const SNOW_KEY = 'rrradio.snow';

/** 1 December through 6 January (Epiphany), local time. */
export function isSnowSeason(d: Date): boolean {
  const month = d.getMonth();
  return month === 11 || (month === 0 && d.getDate() <= 6);
}

export function snowEnabled(): boolean {
  return getString(SNOW_KEY) !== '0';
}

export function setSnowEnabled(on: boolean): void {
  setString(SNOW_KEY, on ? '1' : '0');
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface Flake {
  x: number; // 0..1 of the width
  y: number; // px
  r: number; // radius, px
  vy: number; // px per second
  phase: number; // sway phase, radians
  alpha: number;
}

function makeFlake(height: number, anywhere: boolean): Flake {
  const r = 0.8 + Math.random() * 1.8;
  return {
    x: Math.random(),
    y: anywhere ? Math.random() * height : -r * 2,
    r,
    vy: 10 + r * 11 + Math.random() * 8, // bigger flakes read as nearer: faster
    phase: Math.random() * Math.PI * 2,
    alpha: 0.35 + Math.random() * 0.55,
  };
}

/** How many flakes for a canvas of this size; `areaPerFlake` is in px². */
export function flakeCount(width: number, height: number, areaPerFlake: number): number {
  if (width <= 0 || height <= 0) return 0;
  return Math.max(6, Math.min(90, Math.round((width * height) / areaPerFlake)));
}

/** Start snowing on `canvas`. Returns a function that stops it. */
export function startSnow(canvas: HTMLCanvasElement, areaPerFlake: number): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => undefined;
  let width = 0;
  let height = 0;
  let color = '#fff';
  let flakes: Flake[] = [];
  let frame = 0;
  let last = 0;

  const measure = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    color = getComputedStyle(canvas).color;
    const want = flakeCount(width, height, areaPerFlake);
    while (flakes.length < want) flakes.push(makeFlake(height, true));
    flakes.length = want;
  };

  const tick = (now: number): void => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min((now - last) / 1000, 0.05); // a long pause must not teleport flakes
    last = now;
    if (width === 0 || height === 0) return;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = color;
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      f.y += f.vy * dt;
      f.phase += dt * 0.8;
      if (f.y - f.r > height) flakes[i] = makeFlake(height, false);
      ctx.globalAlpha = f.alpha;
      ctx.beginPath();
      ctx.arc(f.x * width + Math.sin(f.phase) * 6 * f.r, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  const run = (): void => {
    cancelAnimationFrame(frame);
    if (document.hidden) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  };

  const resizes = new ResizeObserver(measure);
  resizes.observe(canvas);
  // The flake colour follows the theme; re-read it when the theme flips.
  const themes = new MutationObserver(measure);
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', run);
  measure();
  run();

  return () => {
    cancelAnimationFrame(frame);
    resizes.disconnect();
    themes.disconnect();
    document.removeEventListener('visibilitychange', run);
    ctx.clearRect(0, 0, width, height);
  };
}
