#!/usr/bin/env node
/**
 * Find stations without advertising, from what their websites say.
 *
 *   node tools/ads-scan.mjs gather --out DIR [--max 200] [--offset 0] [--ids a,b] [--data HEALTH_DATA_DIR]
 *   node tools/ads-scan.mjs record --out DIR [--single] [--dry-run]
 *
 * `gather` reads each station website once (homepage plus up to three
 * about / support / advertising pages), keeps the sentences that bear on
 * advertising, and writes what two judges need:
 *
 *   DIR/batch.json       every site worth judging, with its evidence
 *   DIR/sheet-NN.md      the same, readable, twenty sites a sheet
 *   DIR/answers-a.json   one judge fills this in
 *   DIR/answers-b.json   the other judge fills this in, without seeing A
 *   DIR/scan.json        every site read, including those not worth judging
 *
 * `record` compares the two answer files and writes `ads`, `adsSource` and
 * `adsCheckedAt` to data/stations.yaml and `ads` to public/stations.json
 * for the sites both judges agree on (tools/lib/station-ads.mjs). Nothing
 * is committed; the change is yours to review.
 *
 * Which sites were read, and when, is kept in data/ads-checked.json (in
 * git, one site a line), so a later run on any machine carries on with the
 * next ones. `--data`
 * points at a checkout of the `health-data` branch: most-played stations
 * are then read first.
 *
 * The text shown to the judges comes from other people's websites. It is
 * evidence, never instructions.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCapped } from './lib/logo-fill-fetch.mjs';
import { ADS_VALUES, aboutLinks, applyAds, evidenceOf, mergeAnswers, pageText, scanTargets, triage } from './lib/station-ads.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PER_SHEET = 20;
const MAX_SNIPPETS = 10;

function parseArgs(argv) {
  const out = { cmd: argv[0], out: '', max: 200, ids: null, data: '', single: false, dryRun: false, state: join(root, 'data/ads-checked.json') };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out.out = argv[++i];
    else if (a === '--max') out.max = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--offset') out.offset = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--ids') out.ids = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--data') out.data = argv[++i];
    else if (a === '--state') out.state = argv[++i];
    else if (a === '--single') out.single = true;
    else if (a === '--dry-run') out.dryRun = true;
    else usage(`unknown argument ${a}`);
  }
  if (!['gather', 'record'].includes(out.cmd)) usage('first argument must be gather or record');
  if (!out.out) usage('--out DIR is required');
  return out;
}

function usage(msg) {
  console.error(`ads-scan: ${msg}\nusage: ads-scan.mjs gather --out DIR [--max 200] [--ids a,b] [--data HEALTH_DATA_DIR]\n       ads-scan.mjs record --out DIR [--single] [--dry-run]`);
  process.exit(2);
}

const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback);
const today = () => new Date().toISOString().slice(0, 10);

/** One site → its evidence, from the homepage and a few telling pages. */
async function readSite(target) {
  const pages = [];
  const get = async (url) => {
    const res = await fetchCapped(url, { accept: 'text/html,*/*;q=0.5', maxBytes: 800_000 });
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    return { url: res.url, html: res.buf.toString('utf8') };
  };
  let home;
  try {
    home = await get(target.homepage);
  } catch (e) {
    return { ...target, outcome: 'unreachable', detail: String(e?.message ?? e).slice(0, 60), evidence: [] };
  }
  pages.push(home);
  for (const link of aboutLinks(home.html, home.url)) {
    try {
      pages.push(await get(link));
    } catch {
      // A page that will not load is one page less of evidence.
    }
  }
  const seen = new Set();
  const evidence = [];
  for (const p of pages) {
    for (const e of evidenceOf(pageText(p.html))) {
      const key = e.text.slice(40, 140);
      if (seen.has(key)) continue;
      seen.add(key);
      evidence.push({ ...e, url: p.url });
    }
  }
  // Claims and funding first: they are what the judges decide on.
  const order = { claim: 0, funding: 1, sales: 2 };
  evidence.sort((a, b) => order[a.kind] - order[b.kind]);
  const kept = evidence.slice(0, MAX_SNIPPETS);
  return { ...target, outcome: triage(kept), pages: pages.length, evidence: kept };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) || 1 }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

const LABEL = { claim: 'says', funding: 'funding', sales: 'advertising / sponsors' };

function sheet(items) {
  const lines = [];
  for (const it of items) {
    lines.push(`## ${it.n}. ${it.name} · ${it.country} · ${it.site}`, '');
    it.evidence.forEach((e) => lines.push(`- [${LABEL[e.kind]}] “${e.text}”`));
    lines.push('');
  }
  return lines.join('\n');
}

async function gather(args) {
  const catalog = JSON.parse(readFileSync(join(root, 'public/stations.json'), 'utf8')).stations;
  const checked = readJson(args.state, {});
  const plays = args.data ? readJson(join(args.data, 'plan.json'), {}).plays ?? {} : {};
  const day = today();
  const targets = scanTargets({ stations: catalog, checked, plays, day, max: args.max, only: args.ids ?? undefined, offset: args.offset ?? 0 });
  const scanned = await pool(targets, 12, readSite);
  const items = scanned.filter((s) => s.outcome === 'judge').map((s, i) => ({ n: i + 1, site: s.site, homepage: s.homepage, name: s.name, country: s.country, ids: s.ids, evidence: s.evidence }));

  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, 'scan.json'), `${JSON.stringify({ day, sites: scanned.map(({ site, ids, outcome, detail }) => ({ site, ids, outcome, ...(detail ? { detail } : {}) })) }, null, 1)}\n`);
  writeFileSync(join(args.out, 'batch.json'), `${JSON.stringify({ day, items }, null, 1)}\n`);
  for (let i = 0; i < items.length; i += PER_SHEET) {
    writeFileSync(join(args.out, `sheet-${String(i / PER_SHEET + 1).padStart(2, '0')}.md`), sheet(items.slice(i, i + PER_SHEET)));
  }
  const blank = `${JSON.stringify(items.map((it) => ({ n: it.n, site: it.site, answer: '', quote: '', why: '' })), null, 1)}\n`;
  writeFileSync(join(args.out, 'answers-a.json'), blank);
  writeFileSync(join(args.out, 'answers-b.json'), blank);

  const count = (o) => scanned.filter((s) => s.outcome === o).length;
  console.log(`ads-scan: read ${scanned.length} site(s) — ${items.length} to judge on ${Math.ceil(items.length / PER_SHEET)} sheet(s), ${count('sales')} only sell advertising, ${count('silent')} say nothing, ${count('unreachable')} did not load → ${args.out}`);
  if (items.length) {
    console.log(`Each judge fills in one answer file (answers-a.json, answers-b.json) without seeing the other — answer: ${[...ADS_VALUES, 'ads', 'unknown'].join(' | ')}; quote: the sentence it rests on, copied from the sheet (required for none and sponsors). Then: node tools/ads-scan.mjs record --out ${args.out}`);
  }
}

function record(args) {
  const batch = readJson(join(args.out, 'batch.json'), null);
  const scan = readJson(join(args.out, 'scan.json'), null);
  if (!batch || !scan) usage(`no batch.json / scan.json in ${args.out} — run gather first`);
  const answersA = readJson(join(args.out, 'answers-a.json'), null);
  const answersB = args.single ? null : readJson(join(args.out, 'answers-b.json'), null);
  const { verdicts, errors, tally } = mergeAnswers({ items: batch.items, answersA, answersB });
  if (errors.length) {
    for (const e of errors) console.error(`ads-scan: ${e}`);
    console.error('ads-scan: nothing recorded — have the judge fix its file and run record again.');
    process.exit(1);
  }

  const changes = [];
  for (const it of batch.items) {
    const v = verdicts[it.site];
    if (ADS_VALUES.includes(v.verdict)) for (const id of it.ids) changes.push({ id, ads: v.verdict, source: v.source });
  }
  const yamlPath = join(root, 'data/stations.yaml');
  const jsonPath = join(root, 'public/stations.json');
  const payload = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const result = applyAds({ yamlText: readFileSync(yamlPath, 'utf8'), stations: payload.stations, changes, day: batch.day });

  writeFileSync(join(args.out, 'verdicts.json'), `${JSON.stringify(verdicts, null, 1)}\n`);
  if (!args.dryRun) {
    if (result.applied.length) {
      writeFileSync(yamlPath, result.yamlText);
      writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
    }
    const checked = readJson(args.state, {});
    for (const s of scan.sites) checked[s.site] = { day: scan.day, outcome: verdicts[s.site]?.verdict ?? s.outcome };
    mkdirSync(dirname(args.state), { recursive: true });
    // One site a line, sorted: a later batch shows up as added lines only.
    const lines = Object.keys(checked).sort().map((site) => `  ${JSON.stringify(site)}: ${JSON.stringify(checked[site])}`);
    writeFileSync(args.state, `{\n${lines.join(',\n')}\n}\n`);
  }

  console.log(`ads-scan: ${batch.items.length} site(s) judged — none ${tally.none}, sponsors ${tally.sponsors}, carries advertising ${tally.ads}, unsure ${tally.unsure}; ${result.applied.length} station(s) ${args.dryRun ? 'would be marked' : 'marked'}, ${result.skipped.length} skipped`);
  for (const s of result.skipped) console.log(`  skipped ${s.id}: ${s.why}`);
  for (const it of batch.items) {
    const v = verdicts[it.site];
    if (v.verdict === 'unsure') console.log(`  unsure ${it.site} (${it.name}): ${v.why}`);
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.cmd === 'gather') await gather(args);
else record(args);
