#!/usr/bin/env node
/**
 * The judging session's two commands for the logo-fill rule (ADR 002, rule 9;
 * runbook: docs/logo-fill-judge.md). The session is a scheduled Claude
 * session: two judges look at pictures and each names, per station, the tile
 * that should be its logo, "keep" or "none". Everything else — fetching,
 * numbering, validating, comparing the two, writing the file — is done here
 * so a judge cannot mislabel a station, invent a URL or hand-edit JSON.
 *
 *   node tools/logo-fill-judge.mjs sheets --data health-data --out <dir> [--max 60]
 *       Fetches every option of every station awaiting a verdict the way the
 *       app would, and writes contact sheets (<dir>/sheet-01.png …): one row
 *       per station — its current logo first when it has one, then the
 *       numbered options, on the app's dark background — plus
 *       <dir>/batch.json (the station and tile list) and two empty answer
 *       files, <dir>/answers-a.json and <dir>/answers-b.json.
 *
 *   node tools/logo-fill-judge.mjs record --data health-data --out <dir> [--single]
 *       Validates both answer files against <dir>/batch.json, compares them
 *       (same tile from both = yes; see tools/lib/logo-fill-queue.mjs) and
 *       merges the result into health-data/logo-fill/verdicts.json; what the
 *       judges disagreed on is appended to logo-fill/disagreements.json. The
 *       next decide-actions run turns each `yes` into a fill-logo or
 *       replace-logo action. `--single` takes answers-a.json alone.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { hamming } from './lib/logo-fill.mjs';
import { DARK_BG, fetchCapped, inspectImage, TILE } from './lib/logo-fill-fetch.mjs';
import { mergePicks, NONE, optionsOf, pendingCandidates } from './lib/logo-fill-queue.mjs';
import { dayOf } from './lib/observations.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fail = (msg) => { console.error(`logo-fill-judge: ${msg}`); process.exit(1); };

const [command, ...rest] = process.argv.slice(2);
const args = { data: null, out: null, max: 60, single: false, catalog: join(root, 'public/stations.json') };
for (let i = 0; i < rest.length; i += 1) {
  const a = rest[i];
  if (a === '--data') args.data = rest[++i];
  else if (a === '--out') args.out = rest[++i];
  else if (a === '--max') args.max = Math.max(1, Number(rest[++i]) || 60);
  else if (a === '--single') args.single = true;
  else if (a === '--catalog') args.catalog = rest[++i];
  else fail(`unknown argument "${a}"`);
}
if (!['sheets', 'record'].includes(command) || !args.data || !args.out) {
  fail('usage: logo-fill-judge <sheets|record> --data <health-data dir> --out <work dir> [--max 60] [--single]');
}
const fillDir = join(resolve(args.data), 'logo-fill');
const outDir = resolve(args.out);
const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback);
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 1) + '\n');

/** Stations per sheet, one row each. */
const ROWS = 6;
/** Tiles in a row: the current logo and up to five options. */
const COLS = 6;
const GAP = 10;
const HEAD = 34;
const CELL = TILE + GAP;
const ROW = HEAD + TILE + GAP;
const FONT = 'Helvetica, Arial, DejaVu Sans, Liberation Sans, sans-serif';
/** Two fetches of one logo hash alike; a replaced picture does not. */
const CHANGED_GAP = 10;
/** What is wrong with a current logo, in the judges' words. */
const DEFECT = { poor: 'too small', 'third-party': 'hosted by a directory, not the station', generic: 'looks generic' };

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function label(text) {
  const w = 14 + String(text).length * 11;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="26"><rect width="${w}" height="26" fill="#000"/>` +
      `<rect x="0.5" y="0.5" width="${w - 1}" height="25" fill="none" stroke="#fff"/>` +
      `<text x="${w / 2}" y="19" font-family="${FONT}" font-size="17" font-weight="700" fill="#fff" text-anchor="middle">${esc(text)}</text></svg>`,
  );
}

function heading(text, width) {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HEAD}"><rect width="${width}" height="${HEAD}" fill="#000"/>` +
      `<text x="8" y="24" font-family="${FONT}" font-size="19" font-weight="700" fill="#fff">${esc(text)}</text></svg>`,
  );
}

/** One picture as the app would load it: a tile, or why not. */
async function tileOf(url, hash) {
  try {
    const res = await fetchCapped(url, { maxBytes: 3_000_000, accept: 'image/*,*/*;q=0.8', referer: 'https://rrradio.org/' });
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    const info = await inspectImage(res.buf);
    if (hash && hamming(info.hash, hash) > CHANGED_GAP) throw new Error('picture changed since it was found');
    return { tile: info.tile };
  } catch (err) {
    return { error: String(err?.message ?? err).slice(0, 80) };
  }
}

async function sheets() {
  const catalogRaw = readJson(resolve(args.catalog), null) ?? fail(`catalog not found at ${args.catalog}`);
  const byId = new Map((Array.isArray(catalogRaw) ? catalogRaw : catalogRaw.stations ?? []).map((s) => [s.id, s]));
  const pending = pendingCandidates(readJson(join(fillDir, 'candidates.json'), {}), readJson(join(fillDir, 'verdicts.json'), {})).slice(0, args.max);
  mkdirSync(outDir, { recursive: true });
  const day = dayOf(new Date().toISOString());
  if (pending.length === 0) {
    writeJson(join(outDir, 'batch.json'), { day, items: [], unusable: [] });
    console.log('logo-fill-judge: nothing awaits a verdict.');
    return;
  }

  // Fetch as the app will (foreign Referer). An option that no longer loads,
  // or is no longer the picture the finder hashed, is left off the sheet; a
  // station with no option left is answered `no` without bothering a judge.
  const fetched = new Array(pending.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < pending.length) {
      const i = next++;
      const c = pending[i];
      const options = [];
      let why = 'no option';
      for (const o of optionsOf(c).slice(0, COLS - 1)) {
        const t = await tileOf(o.url, o.hash);
        if (t.error) why = t.error;
        else options.push({ ...o, tile: t.tile });
      }
      // A current logo that no longer loads still counts as "has one": the
      // row says so, and "keep" stays a valid answer.
      const current = c.current?.url ? { ...c.current, ...(await tileOf(c.current.url, null)) } : null;
      fetched[i] = { options, current, why };
    }
  }));

  const items = [];
  const unusable = [];
  pending.forEach((c, i) => {
    const s = byId.get(c.id);
    const base = { id: c.id, url: c.url, name: String(s?.name ?? c.id).replace(/\s+/g, ' ').trim(), country: s?.country ?? '', site: c.site };
    const f = fetched[i];
    if (f.options.length === 0) { unusable.push({ ...base, current: null, options: [], why: f.why }); return; }
    items.push({
      n: items.length + 1,
      ...base,
      current: f.current ? { url: f.current.url, detail: f.current.detail ?? '', tile: f.current.tile ?? null } : null,
      options: f.options.map((o, k) => ({ n: k + 1, url: o.url, kind: o.kind ?? '', size: o.size ?? '', hash: o.hash ?? '', tile: o.tile })),
    });
  });

  const width = GAP + COLS * CELL;
  const files = [];
  for (let start = 0; start < items.length; start += ROWS) {
    const page = items.slice(start, start + ROWS);
    const composite = [];
    page.forEach((item, r) => {
      const top = GAP + r * ROW;
      const defect = item.current ? ` — current logo: ${DEFECT[item.current.detail] ?? item.current.detail}` : ' — no logo today';
      composite.push({ input: heading(`${item.n}. ${item.name} · ${item.country || '??'} · ${item.site}${defect}`, width - 2 * GAP), left: GAP, top });
      let col = 0;
      if (item.current) {
        if (item.current.tile) composite.push({ input: item.current.tile, left: GAP, top: top + HEAD });
        composite.push({ input: label(item.current.tile ? 'current' : 'current: gone'), left: GAP, top: top + HEAD });
        col = 1;
      }
      for (const o of item.options) {
        const left = GAP + col * CELL;
        composite.push({ input: o.tile, left, top: top + HEAD }, { input: label(o.n), left, top: top + HEAD });
        col += 1;
      }
    });
    const file = `sheet-${String(files.length + 1).padStart(2, '0')}.png`;
    await sharp({ create: { width, height: GAP + page.length * ROW, channels: 3, background: '#6a6a6a' } }).composite(composite).png().toFile(join(outDir, file));
    for (const item of page) item.sheet = file;
    files.push(file);
  }

  const listed = items.map((item) => ({
    ...item,
    current: item.current ? { url: item.current.url, detail: item.current.detail } : null,
    options: item.options.map(({ tile, ...o }) => o),
  }));
  writeJson(join(outDir, 'batch.json'), { day, items: listed, unusable });
  const blank = listed.map((i) => ({ n: i.n, id: i.id, pick: '', why: '' }));
  writeJson(join(outDir, 'answers-a.json'), blank);
  writeJson(join(outDir, 'answers-b.json'), blank);
  console.log(`logo-fill-judge: ${items.length} station(s) on ${files.length} sheet(s) in ${outDir} (tiles are on ${DARK_BG}); ${unusable.length} have no option that still loads and will be recorded as "no".`);
  for (const file of files) {
    console.log(`\n${file}`);
    for (const i of listed.filter((x) => x.sheet === file)) {
      console.log(`  ${String(i.n).padStart(3)}  ${i.name} · ${i.country || '??'} · ${i.site} · ${i.current ? `current: ${i.current.detail}` : 'no logo'} · tiles ${i.options.map((o) => `${o.n} ${o.kind} ${o.size}`).join(', ')}`);
    }
  }
  console.log(
    `\nEach judge fills in one answer file — ${join(outDir, 'answers-a.json')} and ${join(outDir, 'answers-b.json')} — without seeing the other ` +
      `(pick: a tile number | "keep" where the row has a current logo | "none"; "generic": [tile numbers] for platform / framework default icons), ` +
      `then run: node tools/logo-fill-judge.mjs record --data ${args.data} --out ${args.out}`,
  );
}

function record() {
  const batch = readJson(join(outDir, 'batch.json'), null) ?? fail(`no batch.json in ${outDir} — run "sheets" first`);
  const answersA = readJson(join(outDir, 'answers-a.json'), null) ?? fail(`no answers-a.json in ${outDir}`);
  const answersB = args.single ? null : readJson(join(outDir, 'answers-b.json'), null) ?? fail(`no answers-b.json in ${outDir} (use --single to record one judge alone)`);
  const day = dayOf(new Date().toISOString());
  const auto = (batch.unusable ?? []).map((u) => ({ id: u.id, pick: NONE, why: `not judged: ${u.why}` }));
  const merged = mergePicks({
    batch: [...(batch.items ?? []), ...(batch.unusable ?? [])],
    answersA: [...answersA, ...auto],
    answersB: answersB === null ? null : [...answersB, ...auto],
    existing: readJson(join(fillDir, 'verdicts.json'), {}),
    day,
  });
  if (merged.errors.length) {
    for (const e of merged.errors) console.error(`  ${e}`);
    fail(`${merged.errors.length} answer(s) rejected — nothing written. Fix the answer file and run "record" again.`);
  }
  mkdirSync(fillDir, { recursive: true });
  writeJson(join(fillDir, 'verdicts.json'), merged.verdicts);
  if (merged.disagreements.length) {
    const byId = new Map((batch.items ?? []).map((i) => [i.id, i]));
    const urlOf = (id, pick) => (Number.isInteger(pick) ? byId.get(id)?.options.find((o) => o.n === pick)?.url ?? null : pick);
    const path = join(fillDir, 'disagreements.json');
    const rows = merged.disagreements.map((d) => ({
      id: d.id, day, current: byId.get(d.id)?.current?.url ?? null,
      a: urlOf(d.id, d.a), whyA: d.whyA, b: urlOf(d.id, d.b), whyB: d.whyB,
    }));
    // The newest 300: a list for a person to skim, not an archive.
    writeJson(path, [...readJson(path, []).filter((r) => !rows.some((n) => n.id === r.id)), ...rows].slice(-300));
  }
  console.log(
    `logo-fill-judge: recorded ${merged.accepted} verdict(s) — yes ${merged.tally.yes}, no ${merged.tally.no} (${auto.length} without a loading option), ` +
      `unsure ${merged.tally.unsure} (${merged.disagreements.length} where the judges disagreed); ` +
      `${merged.missing.length} left unanswered (they stay in the queue) → ${join(fillDir, 'verdicts.json')}`,
  );
}

if (command === 'sheets') await sheets();
else record();
