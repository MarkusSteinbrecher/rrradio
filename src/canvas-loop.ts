/** Runs a drawing on a canvas: sizes it for the screen, calls `draw` each
 *  frame, pauses while the tab is hidden, and re-measures when the canvas
 *  or the light / dark theme changes. Used by the seasonal decorations. */
export interface CanvasScene {
  /** The size or the theme changed; read colours from the canvas's CSS here. */
  measure(width: number, height: number): void;
  /** Draw one frame on a cleared canvas; `dt` is in seconds. */
  draw(ctx: CanvasRenderingContext2D, dt: number): void;
}

/** Start `scene` on `canvas`. Returns a function that stops it. */
export function runScene(canvas: HTMLCanvasElement, scene: CanvasScene): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => undefined;
  let width = 0;
  let height = 0;
  let frame = 0;
  let last = 0;

  const measure = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scene.measure(width, height);
  };

  const tick = (now: number): void => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min((now - last) / 1000, 0.05); // a long pause must not teleport things
    last = now;
    if (width === 0 || height === 0) return;
    ctx.clearRect(0, 0, width, height);
    scene.draw(ctx, dt);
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
  // The colours follow the theme; re-read them when the theme flips.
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
