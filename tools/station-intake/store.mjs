/**
 * The intake list: one local JSON file, never committed. It lives in the
 * main checkout's notes/ folder, so every worktree sees the same decisions.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownDomain, slugify, streamKey } from './match.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Main checkout, also when this runs from a worktree. */
export const HOME = dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim());
export const STORE = process.env.STATION_INTAKE_FILE || join(HOME, 'notes/station-intake/stations.json');

export const DECISIONS = ['', 'add', 'later', 'skip'];

export function readStore(path = STORE) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { stations: [] };
}

function writeStore(data, path = STORE) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`);
  renameSync(tmp, path);
}

/** Read, change, write in one step, so a slow check never overwrites a tick. */
export function updateStore(change, path = STORE) {
  const data = readStore(path);
  const result = change(data);
  writeStore(data, path);
  return result;
}

export function patchStation(id, patch, path = STORE) {
  return updateStore((data) => {
    const station = data.stations.find((s) => s.id === id);
    return station ? Object.assign(station, patch) : null;
  }, path);
}

/** Instagram handle, or '' for placeholders such as a dash. */
const handle = (s) => /^@?([\w.]+)$/.exec(String(s.instagram ?? '').trim())?.[1].toLowerCase() ?? '';

/** Add leads that are not in the list yet, whatever was decided about them. */
export function mergeLeads(data, leads, today) {
  const keys = (s) => [ownDomain(s.website) && `d:${ownDomain(s.website)}`, handle(s) && `i:${handle(s)}`, s.stream && `s:${streamKey(s.stream)}`].filter(Boolean);
  const known = new Set(data.stations.flatMap(keys));
  const ids = new Set(data.stations.map((s) => s.id));
  const added = [];
  for (const lead of leads) {
    if (!lead?.name || keys(lead).some((k) => known.has(k))) continue;
    const base = slugify(`${lead.country || 'xx'}-${lead.name}`);
    // A lead without site, handle or stream can only be told apart by name.
    if (!keys(lead).length && ids.has(base)) continue;
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    const station = {
      id, name: lead.name.trim(), place: '', country: '', plays: '', tags: [], website: '', instagram: '', stream: '', streamFrom: '', logo: '',
      foundVia: '', ...lead, foundAt: today, decision: '', note: lead.note ?? '', check: null, ...{ id },
    };
    station.instagram = handle(station);
    data.stations.push(station);
    ids.add(id);
    keys(station).forEach((k) => known.add(k));
    added.push(station);
  }
  return added;
}
