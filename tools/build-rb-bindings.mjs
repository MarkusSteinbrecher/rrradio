#!/usr/bin/env node
/**
 * Writes the Radio Browser bindings map (stationuuid → catalog id) that
 * the web search uses to prefer curated stations (#895).
 *
 *   npm run rb-bindings                    # → .cache/rb-bindings.json (gitignored)
 *   npm run rb-bindings -- --out <path>
 *   npm run rb-bindings -- --lookup <stationuuid>
 *
 * For inspection only. The deployed `rb-bindings.json` is produced by
 * the Vite build (see `rbBindingsPlugin` in vite.config.ts) from the same
 * library, so nothing here needs to be run or committed. No network.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRbBindings } from './lib/rb-bindings.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const arg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const bindings = loadRbBindings(ROOT);
const lookup = arg('--lookup');
if (lookup) {
  const id = bindings[lookup.trim().toLowerCase()];
  console.log(id ?? '(not bound to a published station)');
  process.exit(id ? 0 : 1);
}

const out = resolve(arg('--out') ?? join(ROOT, '.cache/rb-bindings.json'));
mkdirSync(dirname(out), { recursive: true });
const text = JSON.stringify(bindings);
writeFileSync(out, text);
console.log(
  `rb-bindings: ${Object.keys(bindings).length} bindings, ${(text.length / 1024).toFixed(0)} KB → ${out}`,
);
