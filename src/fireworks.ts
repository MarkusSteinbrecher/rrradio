/** New Year: slow fireworks behind the page, confetti across the mini
 *  player. Square sparks, to match the logo's blocks. The colours come from
 *  the canvas's CSS `--sparks` list, so the stylesheet owns light / dark.
 *  Bursts fade in and never flash: at most one starts every 1.4 seconds. */
import { runScene } from './canvas-loop';
import { flakeCount } from './snow';

interface Shell {
  x: number;
  y: number;
  burstY: number;
  vy: number; // px per second, upwards
  color: number;
}

export interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  age: number; // seconds
  life: number; // seconds
  color: number;
}

const GRAVITY = 34; // px per second²
const DRAG = 1.1; // share of speed lost per second

function sparkColors(canvas: HTMLCanvasElement): string[] {
  return getComputedStyle(canvas).getPropertyValue('--sparks').split(',').map((c) => c.trim());
}

/** A ring of sparks around (x, y); `reach` is roughly its final radius in px. */
export function makeBurst(x: number, y: number, reach: number, color: number): Spark[] {
  const count = 30;
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.15;
    const speed = reach * DRAG * (i % 3 === 0 ? 0.55 : 0.9 + Math.random() * 0.2);
    return {
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 2.5 + Math.random() * 1.5,
      age: 0,
      life: 1.7 + Math.random() * 0.9,
      color: i % 3 === 0 ? color + 1 : color, // the inner ring takes the next colour
    };
  });
}

/** Opacity over a spark's life: a short fade in, then a long fade out. */
export function sparkAlpha(age: number, life: number): number {
  if (age >= life) return 0;
  return Math.min(1, age / 0.15) * (1 - (age / life) ** 2);
}

export function startFireworks(canvas: HTMLCanvasElement): () => void {
  let width = 0;
  let height = 0;
  let colors = ['#fff'];
  let shells: Shell[] = [];
  let sparks: Spark[] = [];
  let wait = 0.4;

  return runScene(canvas, {
    measure(w, h) {
      width = w;
      height = h;
      colors = sparkColors(canvas);
    },
    draw(ctx, dt) {
      wait -= dt;
      if (wait <= 0) {
        wait = 1.4 + Math.random() * 1.6;
        const burstY = height * (0.1 + Math.random() * 0.45);
        shells.push({
          x: width * (0.1 + Math.random() * 0.8),
          y: height,
          burstY,
          vy: (height - burstY) / 1.3,
          color: Math.floor(Math.random() * colors.length),
        });
      }

      ctx.globalAlpha = 0.6;
      for (const s of shells) {
        s.y -= s.vy * dt;
        ctx.fillStyle = colors[s.color % colors.length];
        ctx.fillRect(s.x - 1, s.y, 2, 8);
        if (s.y <= s.burstY) {
          const reach = Math.min(150, Math.max(70, width * 0.16));
          sparks.push(...makeBurst(s.x, s.burstY, reach, s.color));
        }
      }
      shells = shells.filter((s) => s.y > s.burstY);

      const slow = Math.exp(-DRAG * dt);
      for (const p of sparks) {
        p.age += dt;
        p.vx *= slow;
        p.vy = p.vy * slow + GRAVITY * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        ctx.globalAlpha = sparkAlpha(p.age, p.life);
        ctx.fillStyle = colors[p.color % colors.length];
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
      sparks = sparks.filter((p) => p.age < p.life);
    },
  });
}

interface Confetto {
  x: number; // 0..1 of the width
  y: number; // px
  vy: number; // px per second
  phase: number; // turn, radians
  color: number;
}

function makeConfetto(height: number, anywhere: boolean): Confetto {
  return {
    x: Math.random(),
    y: anywhere ? Math.random() * height : -5,
    vy: 12 + Math.random() * 14,
    phase: Math.random() * Math.PI * 2,
    color: Math.floor(Math.random() * 12),
  };
}

/** Confetti falling across `canvas`; `areaPerPiece` is in px². */
export function startConfetti(canvas: HTMLCanvasElement, areaPerPiece: number): () => void {
  let width = 0;
  let height = 0;
  let colors = ['#fff'];
  const pieces: Confetto[] = [];

  return runScene(canvas, {
    measure(w, h) {
      width = w;
      height = h;
      colors = sparkColors(canvas);
      const want = flakeCount(w, h, areaPerPiece);
      while (pieces.length < want) pieces.push(makeConfetto(h, true));
      pieces.length = want;
    },
    draw(ctx, dt) {
      ctx.globalAlpha = 0.8;
      pieces.forEach((c, i) => {
        c.y += c.vy * dt;
        c.phase += dt * 1.6;
        if (c.y > height + 5) pieces[i] = makeConfetto(height, false);
        ctx.fillStyle = colors[c.color % colors.length];
        // A piece turning in the air: its height shrinks and grows.
        const h = 1 + 3 * Math.abs(Math.cos(c.phase));
        ctx.fillRect(c.x * width + Math.sin(c.phase) * 5, c.y - h / 2, 3, h);
      });
    },
  });
}
