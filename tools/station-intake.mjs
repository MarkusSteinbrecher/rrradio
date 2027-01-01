#!/usr/bin/env node
/**
 * Station intake: find → check → review → prepare. See docs/station-intake.md.
 *
 *   npm run intake -- add leads.json    put new leads in the list
 *   npm run intake -- check             check stations never checked (--all, --id ID)
 *   npm run intake -- serve 5184        review page
 *   npm run intake -- prepare           write ticked stations to the catalog (--dry-run)
 *   npm run intake -- status            counts
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fetchByUuid } from './rb-client.mjs';
import { checkStation, loadCatalog } from './station-intake/check.mjs';
import { findMatches } from './station-intake/match.mjs';
import { blocker, toEntry, writeEntries } from './station-intake/prepare.mjs';
import { serve } from './station-intake/server.mjs';
import { mergeLeads, patchStation, readStore, ROOT, STORE, updateStore } from './station-intake/store.mjs';

const { positionals: [command, arg], values: opts } = parseArgs({
  allowPositionals: true,
  options: { all: { type: 'boolean' }, id: { type: 'string', multiple: true }, 'dry-run': { type: 'boolean' } },
});
const today = new Date().toISOString().slice(0, 10);
const CHECKS_AT_ONCE = 24;

function add(file) {
  const leads = JSON.parse(readFileSync(file, 'utf8'));
  const added = updateStore((data) => mergeLeads(data, leads, today));
  console.log(`${added.length} new, ${leads.length - added.length} already in the list`);
}

async function check() {
  const todo = readStore().stations.filter((s) => (opts.id ? opts.id.includes(s.id) : !s.addedAs && (opts.all || !s.check)));
  const index = loadCatalog();
  let next = 0;
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, async () => {
    while (next < todo.length) {
      const station = todo[next++];
      try {
        const result = await checkStation(station, index);
        patchStation(station.id, result);
        console.log(`${result.check.verdict.padEnd(11)} ${station.name}`);
      } catch (err) {
        console.log(`error       ${station.name}: ${err.message}`);
      }
    }
  }));
  status();
}

async function prepare() {
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (branch === 'main' && !opts['dry-run']) throw new Error('on main: switch to a branch or worktree first');
  const ticked = readStore().stations.filter((s) => s.decision === 'add' && !s.addedAs);
  const index = loadCatalog();
  const ids = new Set([...index.name.values(), ...index.domain.values(), ...index.stream.values()].flat().map((s) => s.id));
  const uuids = new Set([...readFileSync(`${ROOT}/data/stations.yaml`, 'utf8').matchAll(/^ {2}stationuuid: (\S+)/gm)].map((m) => m[1]));
  const wanted = [...new Set(ticked.map((s) => s.stationuuid).filter(Boolean))];
  // Own cache file: the shared one is the catalog build's, and is refetched whole.
  const records = wanted.length ? await fetchByUuid(wanted, { cacheFile: `${ROOT}/.cache/rb-intake.json`, maxAgeMs: 0 }) : [];
  const entries = [];
  for (const station of ticked) {
    const why = blocker(station, findMatches(index, station));
    if (why) {
      console.log(`left out    ${station.name}: ${why}`);
      continue;
    }
    const entry = toEntry(station, { ids, uuids, today, rb: records.find((r) => r.stationuuid === station.stationuuid) });
    ids.add(entry.id);
    if (entry.stationuuid) uuids.add(entry.stationuuid);
    entries.push({ entry, foundVia: station.foundVia, stationId: station.id });
    console.log(`${opts['dry-run'] ? 'would add' : 'added'}   ${entry.id}  ${entry.status}${entry.favicon ? '' : '  no logo'}`);
  }
  if (opts['dry-run'] || !entries.length) return;
  writeEntries(entries);
  for (const e of entries) patchStation(e.stationId, { addedAs: e.entry.id, addedAt: today });
}

function status() {
  const count = {};
  for (const s of readStore().stations) {
    const key = s.addedAs ? 'added' : s.decision || (s.check ? `to review: ${s.check.verdict}` : 'not checked');
    count[key] = (count[key] ?? 0) + 1;
  }
  console.log(STORE);
  for (const [key, n] of Object.entries(count).sort()) console.log(`${String(n).padStart(5)}  ${key}`);
}

const commands = { add: () => add(arg), check, prepare, status, serve: () => serve(Number(arg || process.env.PORT || 5184)) };
if (!commands[command] || (command === 'add' && !arg)) {
  console.error('usage: npm run intake -- add FILE | check [--all] [--id ID] | serve [PORT] | prepare [--dry-run] | status');
  process.exit(1);
}
await commands[command]();
