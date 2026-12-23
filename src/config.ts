/**
 * Build-time config that ships to the browser.
 *
 * Single typed surface for the rrradio-stats Worker base URL. The
 * Worker hosts the GoatCounter proxy (admin + public stats) and the
 * broadcaster CORS proxies (Antenne, BR, HR, Radio Bremen, Radio Swiss,
 * BBC, SR). Both `src/main.ts` and `src/builtins.ts` need this URL
 * and used to hardcode it independently — audit #66 flagged the
 * drift risk.
 *
 * Override via `VITE_STATS_WORKER_BASE` in `.env.local` for a
 * locally-running `wrangler dev`: `/__stats`, which the Vite dev server
 * forwards to it (see `server.proxy` in vite.config.ts; `devhub run
 * rrradio-stats-dev` starts the Worker on the port it expects).
 * Production reads the literal default, so a fresh `vite build` with
 * no env file ships the same URL the dashboard expects.
 */

const DEFAULT_STATS_WORKER_BASE = 'https://stats.rrradio.org';

/** Base URL of the rrradio-stats Cloudflare Worker (no trailing slash). */
export const STATS_WORKER_BASE: string =
  import.meta.env.VITE_STATS_WORKER_BASE?.replace(/\/$/, '') ?? DEFAULT_STATS_WORKER_BASE;

/** Public proxy endpoint for broadcaster APIs that lack CORS. The
 *  Worker enforces a regex allowlist; see worker/src/index.ts. */
export const STATS_PROXY = `${STATS_WORKER_BASE}/api/public/proxy`;

/** Sportschau event channels: the games per channel, read off
 *  sportschau.de by the Worker (worker/src/sportschau.ts). */
export const STATS_SPORTSCHAU = `${STATS_WORKER_BASE}/api/public/sportschau`;

/** Live DJ shows on the independent stations, now and next, read off
 *  their schedules by the Worker (worker/src/djsets.ts). */
export const STATS_DJ_SETS = `${STATS_WORKER_BASE}/api/public/dj-sets`;

/** RAC1's football commentaries of the week, read off its schedule page
 *  by the Worker (worker/src/rac1.ts). */
export const STATS_RAC1 = `${STATS_WORKER_BASE}/api/public/rac1`;

/** BBC-specific proxy base (Origin-gated by upstream). Append
 *  `/schedule/<service>` or `/play/<service>`. */
export const STATS_BBC_PROXY = `${STATS_WORKER_BASE}/api/public/bbc`;
