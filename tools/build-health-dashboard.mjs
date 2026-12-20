#!/usr/bin/env node
/**
 * Build the public catalog-health dashboard artifact (docs/station-health.md,
 * "Public dashboard") from the health-data branch + the published catalog.
 *
 *   node tools/build-health-dashboard.mjs --data health-data \
 *        [--catalog public/stations.json] [--out health-data/dashboard.json]
 *
 * In CI the station-probe merge job runs this right after derive-health and
 * commits the result onto health-data, where the page fetches it directly
 * (raw.githubusercontent.com) so a reader sees today's probe without waiting
 * for a site deploy. Locally, point --out at public/catalog-health.json
 * (gitignored) to feed `npm run dev`.
 *
 * Next to the artifact it writes each station's logo, website, stream
 * address and format as `<out>-stations.json` (dashboard-stations.json),
 * which the page loads after it has drawn.
 *
 * Plays come from the stats Worker (GET /api/public/station-plays): plays
 * per station and listener countries, last 30 days. `--plays <file>` reads
 * a saved answer instead, `--offline` skips it.
 *
 * Every input except the catalog is optional — a missing streaks/plan/metrics/actions
 * file or an unreachable Worker degrades the artifact, it never fails the build.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildDashboard, buildStationDetails, serialiseDashboard, serialiseStationDetails } from './lib/health-dashboard.mjs';

function parseArgs(argv) {
  const out = { data: 'health-data', catalog: 'public/stations.json', out: null, plays: null, offline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--data') out.data = argv[++i];
    else if (a === '--catalog') out.catalog = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--plays') out.plays = argv[++i];
    else if (a === '--offline') out.offline = true;
    else if (a === '--help' || a === '-h') {
      console.log('usage: build-health-dashboard --data <dir> [--catalog <stations.json>] [--out <file>] [--plays <file> | --offline]');
      process.exit(0);
    } else {
      console.error(`build-health-dashboard: unknown argument ${a}`);
      process.exit(1);
    }
  }
  if (!out.out) out.out = join(out.data, 'dashboard.json');
  return out;
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readNdjson(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

/** The last 40 days of catalog-actions audit files (the page shows 30). */
function readActions(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .slice(-40)
    .map((f) => readJson(join(dir, f), null))
    .filter(Boolean);
}

const STATS = 'https://stats.rrradio.org/api/public';
const PLAY_DAYS = 30;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Plays per station. Falls back to the older top-50 list (no per-station
 *  countries) while the Worker route is not deployed; null when neither answers. */
async function fetchPlays() {
  try {
    return await getJson(`${STATS}/station-plays?days=${PLAY_DAYS}`);
  } catch (err) {
    console.error(`build-health-dashboard: station-plays failed (${err.message}), trying top-stations`);
  }
  try {
    const [top, loc] = await Promise.all([
      getJson(`${STATS}/top-stations?days=${PLAY_DAYS}&limit=50`),
      getJson(`${STATS}/locations?days=${PLAY_DAYS}&limit=50`).catch(() => null),
    ]);
    return {
      generated_at: new Date().toISOString(),
      range_days: PLAY_DAYS,
      total: top.total,
      capped: true,
      stations: (top.items ?? []).map((i) => ({ name: i.name, count: i.count })),
      locations: loc?.items?.map((i) => ({ code: i.code, count: i.count })) ?? null,
    };
  } catch (err) {
    console.error(`build-health-dashboard: no play data (${err.message})`);
    return null;
  }
}

const args = parseArgs(process.argv.slice(2));
const data = resolve(args.data);

const catalogRaw = readJson(resolve(args.catalog), null);
if (!catalogRaw) {
  console.error(`build-health-dashboard: catalog not found at ${args.catalog}`);
  process.exit(1);
}
const catalog = Array.isArray(catalogRaw) ? catalogRaw : catalogRaw.stations ?? [];

const plays = args.plays ? readJson(resolve(args.plays), null) : args.offline ? null : await fetchPlays();

const dashboard = buildDashboard({
  catalog,
  record: readJson(join(data, 'station-health.json'), null),
  streaks: readJson(join(data, 'streaks.json'), {}),
  plan: readJson(join(data, 'plan.json'), {}),
  metrics: readJson(join(data, 'metrics.json'), null),
  history: readNdjson(join(data, 'metrics-history.ndjson')),
  actions: readActions(join(data, 'actions')),
  plays,
  fillQueue: {
    candidates: readJson(join(data, 'logo-fill', 'candidates.json'), {}),
    verdicts: readJson(join(data, 'logo-fill', 'verdicts.json'), {}),
  },
});

const outPath = resolve(args.out);
mkdirSync(dirname(outPath), { recursive: true });
const text = serialiseDashboard(dashboard);
writeFileSync(outPath, text, 'utf8');
const details = buildStationDetails(catalog);
writeFileSync(outPath.replace(/(\.json)?$/, '-stations.json'), serialiseStationDetails(details), 'utf8');
console.log(
  `build-health-dashboard: ${dashboard.rows.length} rows (${dashboard.counts.curated} curated), ` +
    `${dashboard.plays ? `${dashboard.plays.matched}/${dashboard.plays.total} plays matched` : 'no play data'}, ` +
    `${dashboard.history.length} history points, ${(text.length / 1024 / 1024).toFixed(1)} MB → ${args.out}`,
);
