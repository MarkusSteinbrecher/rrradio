#!/usr/bin/env node
/**
 * Find out for which stations the web player can show in-stream titles.
 *
 * Browsers refuse to read titles from many streams the native apps read
 * fine (no CORS, or the server rejects the Icy-MetaData header). Header
 * checks only approximate that, so this runs the web app's own reader
 * (src/icyMetadata.ts) in Chrome on the https://rrradio.org origin, against
 * every station whose metadataStrategy is `icy`. A stream counts once it
 * has returned a non-empty title.
 *
 * Writes data/web-title-streams.json: the stream URLs that passed. Keyed by
 * URL so a changed stream drops out until it is checked again.
 *
 *   npm run check-web-titles                 # check streams not listed yet
 *   npm run check-web-titles -- --all        # re-check everything (~5 min)
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import ts from 'typescript';
import { buildStationCapabilities } from './station-capabilities.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(ROOT, 'data/web-title-streams.json');
const PAGE = 'https://rrradio.org/robots.txt';
const PASSES = 3;
const CONCURRENCY = 128;
const PER_HOST = 6;
const TIMEOUT_MS = 20_000;

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const { stations } = readJson(join(ROOT, 'public/stations.json'));
const caps = buildStationCapabilities(stations, readJson(join(ROOT, 'src/fetchers.json')));
const icyIds = new Set(caps.stations.filter((c) => c.metadataStrategy === 'icy').map((c) => c.id));
const urls = [...new Set(stations.filter((s) => icyIds.has(s.id)).map((s) => s.streamUrl))];

const known = !process.argv.includes('--all') && existsSync(OUT) ? readJson(OUT).streams : [];
const passed = new Set(known.filter((url) => urls.includes(url)));

const reader = ts.transpileModule(readFileSync(join(ROOT, 'src/icyMetadata.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

// The installed Chrome, headless with its own empty profile.
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['Desktop Chrome'] });
const page = await context.newPage();
// No page.route() here: while interception is on, Playwright answers every
// CORS preflight with a yes and blocked streams look readable.
await page.addInitScript({ content: `${reader.replace(/^export /gm, '')}\nwindow.fetchIcyOnce = fetchIcyOnce;` });
await page.goto(PAGE);

/** 'title' | 'empty' (readable, no title right now) | 'blocked' | 'timeout' */
const check = (url) =>
  page.evaluate(
    async ([streamUrl, timeoutMs]) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const raw = await window.fetchIcyOnce(streamUrl, ctrl.signal);
        if (raw) return 'title';
        if (ctrl.signal.aborted) return 'timeout';
        return raw === null ? 'blocked' : 'empty';
      } catch {
        return 'timeout';
      } finally {
        clearTimeout(timer);
        ctrl.abort();
      }
    },
    [url, TIMEOUT_MS],
  );

/** Run every URL, at most CONCURRENCY at once and PER_HOST per host. */
async function runPass(list) {
  const queue = [...list];
  const busy = new Map();
  const outcomes = {};
  let done = 0;
  const worker = async () => {
    while (queue.length) {
      const i = queue.findIndex((u) => (busy.get(new URL(u).host) ?? 0) < PER_HOST);
      if (i < 0) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const [url] = queue.splice(i, 1);
      const { host } = new URL(url);
      busy.set(host, (busy.get(host) ?? 0) + 1);
      const outcome = await check(url);
      busy.set(host, busy.get(host) - 1);
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      if (outcome === 'title') passed.add(url);
      if (++done % 500 === 0) console.log(`  ${done}/${list.length}`, outcomes);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return outcomes;
}

for (let pass = 1; pass <= PASSES; pass++) {
  const todo = urls.filter((url) => !passed.has(url));
  console.log(`pass ${pass}: ${todo.length} stream(s)`);
  console.log(`  done`, await runPass(todo));
}
await browser.close();

const payload = {
  $schema: 'stream URLs whose in-stream titles the web player can read; written by tools/check-web-titles.mjs',
  checkedAt: new Date().toISOString().slice(0, 10),
  streams: [...passed].sort(),
};
writeFileSync(OUT, `${JSON.stringify(payload, null, 1)}\n`);
console.log(`check-web-titles: ${passed.size} of ${urls.length} in-stream title stream(s) readable on the web`);
