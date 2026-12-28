/** Christmas snow: a few slow flakes on a canvas. When it shows is decided
 *  in `season.ts`. The flake colour comes from the canvas's CSS `color`, so
 *  the stylesheet owns the light / dark look. */
import { runScene } from './canvas-loop';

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
  let width = 0;
  let height = 0;
  let color = '#fff';
  const flakes: Flake[] = [];

  return runScene(canvas, {
    measure(w, h) {
      width = w;
      height = h;
      color = getComputedStyle(canvas).color;
      const want = flakeCount(w, h, areaPerFlake);
      while (flakes.length < want) flakes.push(makeFlake(h, true));
      flakes.length = want;
    },
    draw(ctx, dt) {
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
    },
  });
}
