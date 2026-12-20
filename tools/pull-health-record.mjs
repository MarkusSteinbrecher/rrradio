#!/usr/bin/env node
/**
 * Fetch the live health record from the `health-data` branch into
 * public/station-health.json (gitignored; `main` holds no copy, #687).
 *
 * deploy.yml runs this before the build; run it locally before working on
 * the tracker or on anything that reads the record. Exits non-zero when
 * the branch cannot be fetched, and leaves an existing local copy alone.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (args, opts = {}) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 256 * 1024 * 1024, ...opts });

// CI checks out one shallow ref, so fetch one commit there. A full clone
// stays full: a depth-limited fetch would mark it as a shallow repository.
const shallow = git(['rev-parse', '--is-shallow-repository']).toString().trim() === 'true';
git(['fetch', ...(shallow ? ['--depth', '1'] : []), 'origin', 'health-data'], { stdio: 'inherit' });
const record = git(['show', 'FETCH_HEAD:station-health.json']);
JSON.parse(record.toString('utf8')); // a truncated record must not be written
writeFileSync(join(ROOT, 'public/station-health.json'), record);
console.log(`health record: ${(record.length / 1e6).toFixed(1)} MB → public/station-health.json`);
