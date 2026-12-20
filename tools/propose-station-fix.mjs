#!/usr/bin/env node
/**
 * Broken-station fix agent (issue #507, P3).
 *
 * The last phase of the report pipeline. P1 ingested reports + receipts,
 * P2 confirmed them and upserted one `broken-station` GitHub issue per
 * station. This turns each open issue into a **catalog-fix PR**:
 *
 *   - no-audio / interruptions → re-probe the stream; if dead, find a
 *     working https replacement (http→https upgrade, then Radio Browser
 *     by stationuuid / exact name) and swap `streamUrl`; if none, propose
 *     `status: broken` (drops it from the published catalog).
 *   - wrong-logo → probe the favicon; if dead (404/error), clear it so
 *     the app falls back to a monogram.
 *   - wrong-station / wrong-info → when Radio Browser disagrees on the
 *     country, correct it; otherwise leave a research comment.
 *
 * Every issue ends in ONE proposal the approver can act on:
 *
 *   - a catalog change → a PR, review requested from the approver;
 *     merging it is the approval.
 *   - nothing wrong found (stream plays now) → a comment proposing
 *     "close as not planned"; closing the issue is the approval.
 *   - no automatic proposal (favicon still loads, ambiguous metadata,
 *     free-form `other`) → a comment with the findings, asking the
 *     approver to decide.
 *
 * The approver is @-mentioned (comment) or asked for review (PR), so
 * GitHub's own notification email carries the proposal and the link.
 *
 * The PR body carries `Closes #<issue>`. Merging closes the issue, which
 * fires resolve-reports.yml → the Worker resolves the linked reports →
 * the apps' receipt polling notifies the reporters.
 *
 * Both data/stations.yaml (source) and public/stations.json (the shipped
 * artifact deploys serve as-is) are patched surgically — no full
 * `npm run catalog` rebuild — so each PR is a minimal, reviewable diff.
 * The weekly catalog-watch rebuild reconciles any derived-field drift.
 *
 * Pure logic is exported and unit-tested in propose-station-fix.test.mjs;
 * I/O (probe, Radio Browser, GitHub, git) lives in main().
 *
 *   GH_TOKEN            GitHub token: issues + pull-requests write (gh CLI)
 *   GITHUB_REPOSITORY   owner/repo (default MarkusSteinbrecher/rrradio)
 *   REPORT_APPROVER     GitHub login to notify (default: the repo owner)
 *   PROBE_ORIGIN        where the probes run from, for the evidence line
 *                       (default: the kind of machine this is)
 *   flags: --dry-run (plan only, no writes/PRs), --verbose,
 *          --limit N (max stations this run), --station <id> (target one),
 *          --data <dir> (a checkout of the health-data branch; its
 *          streaks.json holds the daily probe's verdict per station)
 *
 * A stream is only replaced or removed on more than this run's probe
 * (#829): the daily probe must have seen it fail on two days. And each run
 * probes the original stream of every open stream-fix PR again; one that
 * plays again closes its PR, so a recovered stream leaves no swap open.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { lenientProbe } from './playable-check.mjs';
import { fetchByUuid } from './rb-client.mjs';
import {
  sanitizeComment,
  faviconUrl,
  streamProbeFailed,
  faviconProbeFailed,
} from './triage-reports.mjs';
import { setStationScalar, setStationTags } from './lib/yaml-station-edit.mjs';
import { blockFavicons } from './lib/yaml-block-favicon.mjs';
import {
  findStation,
  patchStationFields,
  clearFaviconFields,
  removeStation,
} from './lib/catalog-json-patch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

export const KNOWN_CATEGORIES = [
  'no-audio',
  'interruptions',
  'wrong-station',
  'wrong-logo',
  'wrong-info',
  'other',
  'unspecified',
];

const STATION_MARKER_RE = /<!-- rrradio:station-id=([A-Za-z0-9._:-]+) -->/;
const FIX_LABEL = 'broken-station-fix';
const COMMENT_MARKER = '<!-- rrradio:fix-bot -->';
// On an issue whose proposal is a comment (no PR): the approval queue.
export const APPROVAL_LABEL = 'awaiting-approval';
const NOT_REPRODUCIBLE = 'resolved:not-reproducible';
// The workflow whose jobs are main's required checks. GitHub does not
// start `pull_request` workflows for a PR opened with GITHUB_TOKEN, so a
// fix PR would sit blocked with no checks; the agent starts this workflow
// on the fix branch itself (workflow_dispatch is exempt from that rule).
const CI_WORKFLOW = 'deploy.yml';
// Run before a fix branch is pushed; the cheap part of CI's catalog job.
// check-duplicates is the one that catches a replacement stream or uuid
// another station already has (#828).
const GATE_CHECKS = ['tools/check-catalog.mjs', 'tools/check-highlights.mjs', 'tools/check-duplicates.mjs'];
// check-duplicates rewrites these tracked reports; restore them after the
// gate so they cannot leak into the next station's branch.
const GATE_SIDE_EFFECTS = ['public/station-duplicates.json', 'public/station-health.json'];
const REMOVED_LABEL = 'resolved:removed';
// lenientProbe verdicts that mean "plays" — a replacement must hit one.
const STREAM_PASS = new Set(['ok', 'ok-hls', 'needs-playlist']);
const RB_BASE = 'https://de1.api.radio-browser.info';
const DEFAULT_MAX = 25;
const PROBE_TIMEOUT_MS = 8000;
const MAX_REPLACEMENT_PROBES = 6;

// ─── pure logic ──────────────────────────────────────────────────────

/** Station id from the issue body marker P2 writes, or null. */
export function parseStationId(issueBody) {
  const m = STATION_MARKER_RE.exec(issueBody || '');
  return m ? m[1] : null;
}

/** The known report categories carried as issue labels (drops the
 *  `broken-station` umbrella label and anything unrelated). */
export function categoriesFromLabels(labels) {
  const known = new Set(KNOWN_CATEGORIES);
  return [...new Set(labels || [])].filter((l) => known.has(l));
}

/** Stable per-station branch name → also the dedup key against open PRs. */
export function branchName(stationId) {
  return `bot/broken-fix/${String(stationId).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 100)}`;
}

/** A probe verdict that means the stream actually plays. */
export function streamProbePassed(verdict) {
  return verdict != null && STREAM_PASS.has(verdict);
}

/** Radio Browser's comma/semicolon tag string → a small clean tag list. */
export function normaliseTags(rbTags) {
  if (!rbTags) return [];
  return String(rbTags)
    .split(/[,;]/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .filter((t, i, a) => a.indexOf(t) === i)
    .slice(0, 6);
}

const ACTION_PHRASE = {
  'stream-swap': 'replace the stream URL',
  'mark-broken': 'remove the station',
  'favicon-clear': 'clear the dead logo',
  metadata: 'correct the country',
};

/** Failing days the daily probe must have seen before a stream is replaced
 *  or the station removed. */
export const STREAM_FAIL_DAYS = 2;
/** A daily-probe verdict older than this says nothing about today. */
const STREAK_FRESH_DAYS = 7;

/**
 * May a failed probe in this run lead to a stream change? One probe from
 * one machine is not enough (#829): the stream may reject the runner's
 * address or be down for an hour. `streak` is the station's `stream` entry
 * in health-data/streaks.json: `{ o, n, first, last }`, days the daily
 * probe saw the same verdict in a row.
 *
 *   - bad on STREAM_FAIL_DAYS days or more → go.
 *   - bad on fewer days, or seen playing within STREAK_FRESH_DAYS → wait
 *     for the next run; nothing is proposed yet.
 *   - no verdict, or only an old one → go on this run's probe alone, and
 *     say so.
 *
 * @returns {{go: boolean, note: string}}
 */
export function streamChangeGate(streak, today) {
  if (!streak || !streak.last) return { go: true, note: 'no daily-probe history for this station' };
  const ageDays = Math.round((Date.parse(today) - Date.parse(streak.last)) / 86_400_000);
  if (streak.o === 'bad') {
    const span = `${streak.n} day(s), ${streak.first} to ${streak.last}`;
    return streak.n >= STREAM_FAIL_DAYS
      ? { go: true, note: `daily probe: failing on ${span}` }
      : { go: false, note: `daily probe: failing on ${span}; needs ${STREAM_FAIL_DAYS}` };
  }
  if (ageDays > STREAK_FRESH_DAYS) {
    return { go: true, note: `daily probe last ran for this station on ${streak.last}, when it played` };
  }
  return { go: false, note: `daily probe saw it playing on ${streak.last}` };
}

/** Where this run's probes come from, for the evidence line: a stream may
 *  answer one network and refuse another. */
export function probeOrigin(env = process.env) {
  if (env.PROBE_ORIGIN) return String(env.PROBE_ORIGIN).slice(0, 80);
  if (env.GITHUB_ACTIONS) return `a ${env.RUNNER_ENVIRONMENT || 'github-hosted'} GitHub runner`;
  return 'a local machine';
}

/** Open fix PRs whose stream fix should be checked again: one per station
 *  with an open report issue that names a stream problem. `issues` carry
 *  `{stationId, categories}`, `prs` `{number, headRefName}`. */
export function streamFixPrsToRecheck(issues, prs) {
  const byHead = new Map((prs || []).map((p) => [p.headRefName, p]));
  const out = [];
  for (const issue of issues || []) {
    if (!issue.stationId) continue;
    if (!(issue.categories || []).some((c) => c === 'no-audio' || c === 'interruptions')) continue;
    const pr = byHead.get(branchName(issue.stationId));
    if (pr?.number) out.push({ stationId: issue.stationId, number: pr.number, headRefName: pr.headRefName });
  }
  return out;
}

/** Short plain phrase for what a set of fixes does ("replace the stream
 *  URL, clear the dead logo"). */
export function summariseFixes(fixes) {
  const phrases = (fixes || []).map((f) => ACTION_PHRASE[f.action] ?? f.action);
  return phrases.filter((p, i, a) => p && a.indexOf(p) === i).join(', ');
}

/** The PR title is the subject of the notification email, so it leads
 *  with the station and the proposed action. */
export function buildPrTitle(stationName, stationId, fixes) {
  const what = summariseFixes(fixes);
  const title = what
    ? `Report: ${stationName} — ${what} (${stationId})`
    : `Fix broken station: ${stationName} (${stationId})`;
  return title.slice(0, 120);
}

/**
 * What kind of proposal a plan is:
 *   'change'    — at least one catalog fix → a PR.
 *   'no-change' — every finding says the station works now → propose
 *                 closing as not reproducible.
 *   'decide'    — findings automation cannot judge → the approver decides.
 */
export function proposalKind(fixes, unfixable) {
  if ((fixes || []).length) return 'change';
  const list = unfixable || [];
  if (list.length && list.every((u) => u.suggest === NOT_REPRODUCIBLE)) return 'no-change';
  return 'decide';
}

/** Head branches of open fix PRs that have no check at all yet — CI was
 *  never started for them (opened before the agent started it, or the
 *  start failed). `prs` is `gh pr list --json headRefName,labels,statusCheckRollup`. */
export function fixPrsWithoutChecks(prs) {
  return (prs || [])
    .filter((p) => (p.labels || []).some((l) => l.name === FIX_LABEL))
    .filter((p) => String(p.headRefName || '').startsWith('bot/broken-fix/'))
    .filter((p) => (p.statusCheckRollup || []).length === 0)
    .map((p) => p.headRefName);
}

/** The first line of a failed check's output that names the problem
 *  (skips the "N validation error(s):" header), trimmed for a comment.
 *  check-duplicates prints its summary and review-tier groups first, so
 *  its blocking `[stationuuid]` / `[streamUrl]` group line wins when present. */
export function gateFailureLine(output) {
  const lines = String(output || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const collision = lines.find((l) => /^\[(stationuuid|streamUrl)\]/.test(l));
  if (collision) return `duplicate ${collision}`.slice(0, 240);
  const detail = lines.find((l) => !/validation error\(s\):?$/.test(l) && !/^>/.test(l));
  return (detail ?? lines[0] ?? '').slice(0, 240);
}

/** Comparable form of a stream URL: no scheme, lower-case, no trailing
 *  slash. `http://A.b/x/` and `https://a.b/x` are the same stream. */
export function normaliseStreamUrl(url) {
  return String(url || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/** Stream URLs of every OTHER catalog station. A replacement must not be
 *  one of these: an exact-name search also hits sibling stations (a
 *  regional or sister channel), and proposing a sibling's stream turns
 *  one station into a copy of another. */
export function streamsOfOtherStations(entries, stationId) {
  const taken = new Set();
  for (const e of entries || []) {
    if (!e || e.id === stationId || !e.streamUrl) continue;
    taken.add(normaliseStreamUrl(e.streamUrl));
  }
  return taken;
}

function fixLine(fx) {
  const cats = fx.categories.join(', ');
  switch (fx.action) {
    case 'stream-swap':
      return `- **${cats}** — swap dead stream → \`${fx.url}\`${
        fx.codec ? ` (${fx.codec}${fx.bitrate ? ` ${fx.bitrate}kbps` : ''})` : ''
      }`;
    case 'mark-broken':
      return `- **${cats}** — \`status: broken\` (removed from the published catalog)`;
    case 'favicon-clear':
      return `- **${cats}** — clear dead favicon (app falls back to a monogram)`;
    case 'metadata':
      return `- **${cats}** — set \`country: ${fx.country}\``;
    default:
      return `- **${cats}** — ${fx.action}`;
  }
}

function footer({ generatedAt, runUrl }) {
  const stamp = [
    generatedAt ? `Generated ${generatedAt}` : null,
    runUrl ? `[workflow run](${runUrl})` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return stamp ? ['', '---', stamp] : [];
}

export function buildPrBody(station, fixes, unfixable, { issue, generatedAt, runUrl } = {}) {
  const lines = [];
  if (issue) lines.push(`Closes #${issue}`, '');
  lines.push(
    `Proposed for the broken-station report on **${station.name}** (\`${station.id}\`): **${summariseFixes(fixes) || 'catalog fix'}**.`,
  );
  lines.push('', '## To approve');
  lines.push(
    `Merge this pull request once the checks are green. That deploys the change${issue ? `, closes #${issue}` : ''} and tells the reporters their report is resolved.`,
  );
  lines.push('', 'To reject, close it without merging; the report issue stays open.');
  lines.push('', '## Changes');
  for (const fx of fixes) {
    lines.push(fixLine(fx));
    if (fx.evidence) lines.push(`  - ${fx.evidence}`);
  }
  if (unfixable.length) {
    lines.push('', '## Needs human follow-up (not auto-fixed)');
    for (const u of unfixable) {
      lines.push(`- **${u.categories.join(', ')}** — ${u.reason}`);
      if (u.evidence) lines.push(`  - ${u.evidence}`);
    }
  }
  if (fixes.some((f) => f.action === 'mark-broken')) {
    lines.push(
      '',
      `> The report issue carries the \`${REMOVED_LABEL}\` label, so reporters see "removed" rather than "fixed". Remove that label if you close this without merging.`,
    );
  }
  lines.push(...footer({ generatedAt, runUrl }));
  return lines.join('\n');
}

/**
 * The proposal for an issue that gets no PR, posted as one comment. It
 * opens with the @-mention so the notification email leads with the
 * proposal. `kind` is 'no-change' or 'decide' (see proposalKind).
 */
export function buildProposalComment(station, unfixable, { kind, approver, generatedAt, runUrl } = {}) {
  const who = approver ? `@${approver} ` : '';
  const lines = [COMMENT_MARKER, ''];
  if (kind === 'no-change') {
    lines.push(`${who}**Proposed: close as not reproducible** — ${station.name} (\`${station.id}\`) works in our checks.`);
  } else {
    lines.push(`${who}**No automatic proposal — your decision is needed** for ${station.name} (\`${station.id}\`).`);
  }
  lines.push('', '### What was checked');
  for (const u of unfixable) {
    lines.push(`- **${u.categories.join(', ')}** — ${u.reason}`);
    if (u.evidence) lines.push(`  - ${u.evidence}`);
  }
  lines.push('', '### To approve');
  if (kind === 'no-change') {
    lines.push(
      'Close this issue as **not planned**. Reporters then see that the problem could not be reproduced.',
      '',
      'If the station really is broken, leave the issue open and say what is wrong in a comment.',
    );
  } else {
    lines.push(
      'The checks cannot tell whether the report is right. Either:',
      '- nothing is wrong: close this issue as **not planned**, or',
      '- something is wrong: fix it in the catalog with `Closes` pointing at this issue, or leave a comment saying what should change.',
    );
  }
  lines.push(...footer({ generatedAt, runUrl }));
  return lines.join('\n');
}

// ─── I/O ─────────────────────────────────────────────────────────────

function loadYamlText() {
  return readFileSync(join(ROOT, 'data/stations.yaml'), 'utf8');
}

function parseCatalog(yamlText) {
  const list = parseYaml(yamlText);
  const byId = new Map();
  for (const s of Array.isArray(list) ? list : []) if (s && s.id) byId.set(s.id, s);
  return byId;
}

function loadJsonPayload() {
  return JSON.parse(readFileSync(join(ROOT, 'public/stations.json'), 'utf8'));
}

/** The daily probe's streaks (`<data>/streaks.json` on health-data), or
 *  null when no checkout was given or the file is unreadable. */
function loadStreaks(dataDir) {
  if (!dataDir) return null;
  const path = join(dataDir, 'streaks.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function withTimeout(ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, done: () => clearTimeout(timer) };
}

async function probeStreamUrl(url) {
  try {
    const res = await lenientProbe(url, { allowHttp: true });
    const verdict = res?.verdict ?? null;
    return {
      failed: streamProbeFailed({ verdict, errored: false }),
      verdict,
      reason: res?.reason ?? 'inconclusive (redirect/mixed-content)',
    };
  } catch (err) {
    return { failed: true, verdict: null, reason: `connection failed: ${String(err?.message ?? err).slice(0, 160)}` };
  }
}

async function probeFaviconUrl(url) {
  const t = withTimeout(PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: t.signal,
      headers: { 'User-Agent': 'rrradio-fix/1.0 (+https://rrradio.org)' },
    });
    return {
      failed: faviconProbeFailed({ status: res.status, errored: false }),
      evidence: `HTTP ${res.status} ${res.headers.get('content-type') ?? ''}`.trim().slice(0, 120),
    };
  } catch (err) {
    return { failed: true, evidence: `fetch failed: ${String(err?.message ?? err).slice(0, 120)}` };
  } finally {
    t.done();
  }
}

async function rbSearchByName(name) {
  const params = new URLSearchParams({
    name,
    name_exact: 'true',
    hidebroken: 'true',
    order: 'clickcount',
    reverse: 'true',
    limit: '5',
  });
  const t = withTimeout(PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${RB_BASE}/json/stations/search?${params}`, {
      headers: { 'User-Agent': 'rrradio-fix/1.0' },
      signal: t.signal,
    });
    if (!res.ok) return [];
    return (await res.json()) ?? [];
  } catch {
    return [];
  } finally {
    t.done();
  }
}

/** The single best Radio Browser record for a catalog station: prefer
 *  the bound stationuuid, else the top exact-name hit. Null on miss. */
async function rbRecord(entry) {
  if (entry.stationuuid) {
    try {
      const recs = await fetchByUuid([entry.stationuuid]);
      if (recs?.[0]) return recs[0];
    } catch {
      /* fall through to name search */
    }
  }
  const list = await rbSearchByName(entry.name);
  return list[0] ?? null;
}

/** Find a working https replacement stream for a dead station. Tries an
 *  http→https upgrade of the current URL, then Radio Browser (by uuid,
 *  then exact name), probing https candidates until one plays. */
async function findReplacement(entry, taken = new Set()) {
  const seen = new Set([entry.streamUrl]);
  const candidates = [];
  const add = (url, extra = {}) => {
    if (!url || seen.has(url) || !/^https:\/\//i.test(url)) return;
    // Never propose a stream another catalog station already uses.
    if (taken.has(normaliseStreamUrl(url))) return;
    seen.add(url);
    candidates.push({ url, ...extra });
  };

  if (typeof entry.streamUrl === 'string' && entry.streamUrl.startsWith('http://')) {
    add('https://' + entry.streamUrl.slice('http://'.length), { source: 'https-upgrade' });
  }
  if (entry.stationuuid) {
    try {
      const recs = await fetchByUuid([entry.stationuuid]);
      const rb = recs?.[0];
      if (rb) add(rb.url_resolved || rb.url, { codec: rb.codec, bitrate: rb.bitrate, source: 'rb-uuid' });
    } catch {
      /* ignore RB errors */
    }
  }
  const named = (await rbSearchByName(entry.name))
    .filter((s) => /^https:\/\//i.test(s.url_resolved || s.url))
    .sort((a, b) => (b.lastcheckok ?? 0) - (a.lastcheckok ?? 0) || (b.clickcount ?? 0) - (a.clickcount ?? 0));
  for (const s of named) add(s.url_resolved || s.url, { codec: s.codec, bitrate: s.bitrate, source: 'rb-name' });

  for (const c of candidates.slice(0, MAX_REPLACEMENT_PROBES)) {
    const p = await probeStreamUrl(c.url);
    if (streamProbePassed(p.verdict)) {
      return {
        url: c.url,
        codec: c.codec ? String(c.codec).toUpperCase() : undefined,
        bitrate: c.bitrate && c.bitrate > 0 ? c.bitrate : undefined,
        verdict: p.verdict,
        source: c.source,
      };
    }
  }
  return null;
}

/**
 * Inspect one station against its reported categories and return the
 * planned { fixes, unfixable }. All probing/RB I/O happens here.
 */
async function inspectStation(entry, categories, { verbose, taken, streak, today, origin } = {}) {
  const catSet = new Set(categories);
  const fixes = [];
  const unfixable = [];

  // ── stream (no-audio / interruptions) ──
  const streamCats = [...catSet].filter((c) => c === 'no-audio' || c === 'interruptions');
  if (streamCats.length) {
    const sp = await probeStreamUrl(entry.streamUrl);
    if (verbose) console.log(`    stream ${entry.streamUrl} → ${sp.failed ? 'DEAD' : 'ok'} (${sp.verdict ?? 'n/a'})`);
    const gate = sp.failed ? streamChangeGate(streak, today) : null;
    const seen = gate ? `; probed from ${origin}; ${gate.note}` : '';
    if (sp.failed && !gate.go) {
      // Not enough to act on yet: the next run looks again.
      if (verbose) console.log(`    waiting: ${gate.note}`);
    } else if (sp.failed) {
      const repl = await findReplacement(entry, taken);
      if (repl) {
        fixes.push({
          categories: streamCats,
          action: 'stream-swap',
          url: repl.url,
          codec: repl.codec,
          bitrate: repl.bitrate,
          evidence: `current stream ${sp.verdict ?? 'failed'} (${sp.reason}); replacement via ${repl.source} probes ${repl.verdict}${seen}`,
        });
      } else {
        fixes.push({
          categories: streamCats,
          action: 'mark-broken',
          evidence: `current stream ${sp.verdict ?? 'failed'} (${sp.reason}); no working https replacement found via http-upgrade or Radio Browser (streams of other catalog stations are not used)${seen}`,
        });
      }
    } else {
      unfixable.push({
        categories: streamCats,
        reason: 'stream probes OK now — likely transient or already fixed',
        evidence: `probe: ${sp.verdict} (${sp.reason}); probed from ${origin}`,
        suggest: NOT_REPRODUCIBLE,
      });
    }
  }

  // ── favicon (wrong-logo) ──
  if (catSet.has('wrong-logo')) {
    const fav = faviconUrl(entry.favicon);
    if (!fav) {
      unfixable.push({
        categories: ['wrong-logo'],
        reason: 'no favicon set in the catalog — a logo needs sourcing (curate-logos)',
        evidence: 'favicon is empty',
      });
    } else {
      const fp = await probeFaviconUrl(fav);
      if (verbose) console.log(`    favicon ${fav} → ${fp.failed ? 'DEAD' : 'ok'} (${fp.evidence})`);
      if (fp.failed) {
        fixes.push({
          categories: ['wrong-logo'],
          action: 'favicon-clear',
          evidence: `favicon ${fav} → ${fp.evidence}; clearing so the app falls back to a monogram`,
        });
      } else {
        unfixable.push({
          categories: ['wrong-logo'],
          reason: "favicon loads — can't auto-verify it's the right image",
          evidence: `favicon ${fav} → ${fp.evidence}`,
          suggest: 'curate-logos',
        });
      }
    }
  }

  // ── metadata (wrong-station / wrong-info) ──
  const metaCats = [...catSet].filter((c) => c === 'wrong-station' || c === 'wrong-info');
  if (metaCats.length) {
    const rb = await rbRecord(entry);
    const catCountry = entry.country ? String(entry.country).toUpperCase() : '';
    const rbCountry = rb?.countrycode ? String(rb.countrycode).toUpperCase() : '';
    if (rbCountry && catCountry && rbCountry !== catCountry) {
      fixes.push({
        categories: metaCats,
        action: 'metadata',
        country: rbCountry,
        evidence: `Radio Browser lists country ${rbCountry}; catalog has ${catCountry}`,
      });
    } else {
      unfixable.push({
        categories: metaCats,
        reason: 'metadata correction needs human judgement (name / tags / country)',
        evidence: rb
          ? `RB: name=${JSON.stringify(rb.name)} country=${rbCountry || '?'} tags=${rb.tags || '?'}; catalog: name=${JSON.stringify(entry.name)} country=${catCountry || '?'}`
          : 'no Radio Browser record matched this station',
      });
    }
  }

  // ── free-form ──
  const otherCats = [...catSet].filter((c) => c === 'other' || c === 'unspecified');
  if (otherCats.length) {
    unfixable.push({
      categories: otherCats,
      reason: 'free-form report — needs human review',
      evidence: 'see the reporter comments in the issue body',
    });
  }

  return { fixes, unfixable };
}

/** Apply the planned fixes to in-memory YAML text + JSON payload copies.
 *  Returns { yaml, json } ready to write. Pure (exported for tests). */
export function applyFixes(yamlText, jsonPayload, stationId, fixes) {
  let yaml = yamlText;
  const json = structuredClone(jsonPayload);
  const jsonChanges = {};
  let unpublish = false;
  let clearFavicon = false;

  for (const fx of fixes) {
    if (fx.action === 'stream-swap') {
      yaml = setStationScalar(yaml, stationId, 'streamUrl', fx.url).text;
      jsonChanges.streamUrl = fx.url;
      if (fx.codec) {
        yaml = setStationScalar(yaml, stationId, 'codec', fx.codec).text;
        jsonChanges.codec = fx.codec;
      }
      if (fx.bitrate) {
        yaml = setStationScalar(yaml, stationId, 'bitrate', fx.bitrate).text;
        jsonChanges.bitrate = fx.bitrate;
      }
    } else if (fx.action === 'mark-broken') {
      yaml = setStationScalar(yaml, stationId, 'status', 'broken').text;
      unpublish = true;
    } else if (fx.action === 'favicon-clear') {
      yaml = blockFavicons(yaml, [stationId]).text;
      clearFavicon = true;
    } else if (fx.action === 'metadata') {
      if (fx.country) {
        yaml = setStationScalar(yaml, stationId, 'country', fx.country).text;
        jsonChanges.country = fx.country;
      }
      if (fx.tags) {
        yaml = setStationTags(yaml, stationId, fx.tags).text;
        jsonChanges.tags = fx.tags;
      }
    }
  }

  if (unpublish) {
    json.stations = removeStation(json.stations, stationId).stations;
  } else {
    patchStationFields(json.stations, stationId, jsonChanges);
    if (clearFavicon) clearFaviconFields(json.stations, stationId);
  }
  return { yaml, json };
}

// ── git / gh shells (only invoked when not in dry-run) ──
function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}
function gh(args, input) {
  return execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', input, maxBuffer: 1 << 26 });
}
function ghJson(args) {
  return JSON.parse(gh(args));
}

function issueHasFixBotComment(repo, number) {
  try {
    const comments = ghJson(['api', `repos/${repo}/issues/${number}/comments`, '--paginate']);
    return comments.some((c) => (c.body || '').includes(COMMENT_MARKER));
  } catch {
    return false;
  }
}

/** Start CI on a fix branch so the PR gets main's required checks.
 *  Best effort: needs `actions: write`; a failure leaves the PR open and
 *  the next run retries (fixPrsWithoutChecks). */
function startCi(repo, branch) {
  try {
    gh(['workflow', 'run', CI_WORKFLOW, '--repo', repo, '--ref', branch]);
    return true;
  } catch (err) {
    console.warn(`  could not start CI on ${branch} (${String(err?.message ?? err).slice(0, 160)})`);
    return false;
  }
}

/** Post the no-PR proposal on an issue and put it in the approval queue. */
function postProposal(repo, number, body) {
  gh(['issue', 'comment', String(number), '--repo', repo, '--body-file', '-'], body);
  try {
    gh(['issue', 'edit', String(number), '--repo', repo, '--add-label', APPROVAL_LABEL]);
  } catch (err) {
    console.warn(`  #${number}: could not add the ${APPROVAL_LABEL} label (${String(err?.message ?? err).slice(0, 120)})`);
  }
}

function parseArgs(argv) {
  const out = { dryRun: false, verbose: false, limit: DEFAULT_MAX, station: null, data: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '-n') out.dryRun = true;
    else if (a === '--verbose' || a === '-v') out.verbose = true;
    else if (a === '--limit') out.limit = Math.max(1, Number(argv[++i]) || DEFAULT_MAX);
    else if (a === '--station') out.station = argv[++i] || null;
    else if (a === '--data') out.data = argv[++i] || null;
    else if (a === '--help' || a === '-h') {
      console.log('usage: propose-station-fix [--dry-run] [--verbose] [--limit N] [--station <id>] [--data <health-data dir>]');
      process.exit(0);
    } else {
      console.error(`propose-station-fix: unknown argument "${a}"`);
      process.exit(1);
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dryRun = args.dryRun || process.env.DRY_RUN === '1';
  const repo = process.env.GITHUB_REPOSITORY || 'MarkusSteinbrecher/rrradio';
  const approver = (process.env.REPORT_APPROVER || process.env.GITHUB_REPOSITORY_OWNER || repo.split('/')[0] || '')
    .trim()
    .replace(/^@/, '');
  const generatedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const runUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null;

  // Open broken-station issues = the confirmed work queue (P2 upserts them).
  const issues = ghJson([
    'issue',
    'list',
    '--repo',
    repo,
    '--label',
    'broken-station',
    '--state',
    'open',
    '--json',
    'number,title,body,labels',
    '--limit',
    '200',
  ]);

  // Dedup: skip stations that already have an open fix PR.
  const openPrs = ghJson([
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--json',
    'number,headRefName,labels,statusCheckRollup',
    '--limit',
    '200',
  ]);
  const openPrHeads = new Set(openPrs.map((p) => p.headRefName));

  // Catch-up: open fix PRs that never got CI cannot be merged.
  for (const branch of fixPrsWithoutChecks(openPrs)) {
    if (dryRun) console.log(`  [dry-run] would start CI on ${branch} (open fix PR without checks)`);
    else if (startCi(repo, branch)) console.log(`  started CI on ${branch} (open fix PR without checks)`);
  }

  const yamlText = loadYamlText();
  const catalog = parseCatalog(yamlText);
  const jsonPayload = loadJsonPayload();
  const base = dryRun ? null : git(['rev-parse', 'HEAD']).trim();
  // Where to return between stations. On a `schedule` run actions/checkout
  // leaves a detached HEAD (abbrev-ref → "HEAD"), so fall back to the base
  // commit rather than trying to check out a ref literally named "HEAD".
  let startRef = null;
  if (!dryRun) {
    const abbrev = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    startRef = abbrev && abbrev !== 'HEAD' ? abbrev : base;
  }

  const today = generatedAt.slice(0, 10);
  const origin = probeOrigin();
  const streaks = loadStreaks(args.data);
  if (!streaks) console.warn('propose-fix: no daily-probe streaks (--data); stream changes rest on this run\'s probe alone');

  // A stream that plays again must not leave its swap PR open (#829):
  // probe the original stream of every open stream-fix PR, and close the
  // PR when it answers. The loop below then proposes "not reproducible".
  const recheck = streamFixPrsToRecheck(
    issues.map((i) => ({
      stationId: parseStationId(i.body),
      categories: categoriesFromLabels((i.labels || []).map((l) => l.name)),
    })),
    openPrs,
  );
  for (const pr of recheck) {
    if (args.station && pr.stationId !== args.station) continue;
    const entry = catalog.get(pr.stationId);
    if (!entry) continue;
    const sp = await probeStreamUrl(entry.streamUrl);
    if (sp.failed || !streamProbePassed(sp.verdict)) continue;
    const why = `The station's current stream plays again: \`${entry.streamUrl}\` probes ${sp.verdict} (${sp.reason}), from ${origin}, on ${today}. Closing this proposal; the report issue gets a "not reproducible" proposal in its place.`;
    if (dryRun) {
      console.log(`  [dry-run] would close PR #${pr.number} (${pr.stationId}): original stream plays again`);
    } else {
      try {
        gh(['pr', 'close', String(pr.number), '--repo', repo, '--delete-branch', '--comment', why]);
        console.log(`  closed PR #${pr.number} (${pr.stationId}): original stream plays again`);
      } catch (err) {
        console.warn(`  could not close PR #${pr.number} (${String(err?.message ?? err).slice(0, 120)})`);
        continue;
      }
    }
    openPrHeads.delete(pr.headRefName);
  }

  console.log(
    `propose-fix: ${issues.length} open broken-station issue(s) · ${openPrHeads.size} open PR(s)${dryRun ? ' · DRY RUN' : ''}`,
  );

  let prs = 0;
  let comments = 0;
  let processed = 0;

  for (const issue of issues) {
    if (processed >= args.limit) {
      console.warn(`propose-fix: hit --limit ${args.limit}; ${issues.length - processed} issue(s) deferred`);
      break;
    }
    const stationId = parseStationId(issue.body);
    if (!stationId) {
      if (args.verbose) console.log(`  #${issue.number}: no station-id marker — skipping`);
      continue;
    }
    if (args.station && stationId !== args.station) continue;
    const cats = categoriesFromLabels((issue.labels || []).map((l) => l.name));
    const branch = branchName(stationId);
    if (openPrHeads.has(branch)) {
      if (args.verbose) console.log(`  #${issue.number} ${stationId}: open fix PR exists — skipping`);
      continue;
    }
    const entry = catalog.get(stationId);
    processed += 1;

    if (!entry) {
      console.log(`  #${issue.number} ${stationId}: not in the bundled catalog (custom/unknown id)`);
      if (!dryRun && !issueHasFixBotComment(repo, issue.number)) {
        const body = buildProposalComment(
          { id: stationId, name: stationId },
          [{ categories: cats.length ? cats : ['unspecified'], reason: 'station id not found in data/stations.yaml — a station the reporter added themself, or one already removed', evidence: 'nothing to patch in the catalog' }],
          { kind: 'decide', approver, generatedAt, runUrl },
        );
        postProposal(repo, issue.number, body);
        comments += 1;
      }
      continue;
    }

    const { fixes, unfixable } = await inspectStation(entry, cats, {
      verbose: args.verbose,
      taken: streamsOfOtherStations(catalog.values(), stationId),
      streak: streaks?.[stationId]?.stream,
      today,
      origin,
    });
    const kind = proposalKind(fixes, unfixable);
    console.log(
      `  #${issue.number} ${stationId} [${cats.join(',') || 'none'}] → ${fixes.length} fix(es), ${unfixable.length} for human`,
    );

    if (fixes.length === 0) {
      // No catalog change — post the proposal once, as a comment.
      if (unfixable.length === 0) continue;
      if (dryRun) {
        console.log(
          `  [dry-run] would propose on #${issue.number} (${kind === 'no-change' ? 'close as not reproducible' : 'approver decides'}): ${unfixable.map((u) => u.reason).join(' | ')}`,
        );
        comments += 1;
        continue;
      }
      if (issueHasFixBotComment(repo, issue.number)) {
        if (args.verbose) console.log(`  #${issue.number}: fix-bot comment already present — skipping`);
        continue;
      }
      const body = buildProposalComment(entry, unfixable, { kind, approver, generatedAt, runUrl });
      postProposal(repo, issue.number, body);
      comments += 1;
      continue;
    }

    const title = buildPrTitle(entry.name, stationId, fixes);
    const body = buildPrBody(entry, fixes, unfixable, { issue: issue.number, generatedAt, runUrl });

    if (dryRun) {
      console.log(`  [dry-run] would open PR "${title}" (head ${branch})`);
      for (const fx of fixes) console.log(`            ${fixLine(fx).replace(/^- /, '')}`);
      prs += 1;
      continue;
    }

    // Build the change on a fresh branch off the base commit.
    git(['checkout', '-B', branch, base]);
    const { yaml, json } = applyFixes(yamlText, jsonPayload, stationId, fixes);
    writeFileSync(join(ROOT, 'data/stations.yaml'), yaml);
    writeFileSync(join(ROOT, 'public/stations.json'), JSON.stringify(json, null, 2) + '\n');

    // Gate the change before pushing — never open a PR that CI's catalog
    // job would fail. check-highlights matters for removals: a station
    // featured in data/highlights.yaml cannot be unpublished.
    let gateFailure = null;
    for (const check of GATE_CHECKS) {
      try {
        execFileSync('node', [check], { cwd: ROOT, stdio: 'pipe' });
      } catch (err) {
        gateFailure = { check, output: String(err.stdout || '') + String(err.stderr || '') };
        break;
      }
    }
    try {
      git(['checkout', '--', ...GATE_SIDE_EFFECTS]);
    } catch {
      // Not rewritten (an earlier gate failed first) — nothing to restore.
    }
    if (gateFailure) {
      console.error(`  #${issue.number} ${stationId}: ${gateFailure.check} failed — no PR, asking the approver`);
      console.error(gateFailure.output);
      git(['checkout', '-f', startRef]);
      git(['branch', '-D', branch]);
      // The plan is still worth a decision: say what was found and why it
      // could not become a PR, once.
      if (!issueHasFixBotComment(repo, issue.number)) {
        const blocked = fixes.map((fx) => ({
          categories: fx.categories,
          reason: `would ${ACTION_PHRASE[fx.action] ?? fx.action}, but that change fails \`${gateFailure.check}\``,
          evidence: [fx.evidence, gateFailureLine(gateFailure.output)].filter(Boolean).join(' · '),
        }));
        const comment = buildProposalComment(entry, [...blocked, ...unfixable], {
          kind: 'decide',
          approver,
          generatedAt,
          runUrl,
        });
        postProposal(repo, issue.number, comment);
        comments += 1;
      }
      continue;
    }

    git(['add', 'data/stations.yaml', 'public/stations.json']);
    git(['commit', '-m', `fix(catalog): ${title}\n\nCloses #${issue.number}`]);
    // Force-push: the branch name is stable per station, so a re-run after
    // a previous (closed-unmerged) PR overwrites its stale bot branch. Bot
    // namespace only — never main; the workflow serializes runs.
    git(['push', '--force', '-u', 'origin', branch]);
    gh([
      'pr',
      'create',
      '--repo',
      repo,
      '--head',
      branch,
      '--base',
      'main',
      '--title',
      title,
      '--body-file',
      '-',
      '--label',
      FIX_LABEL,
    ], body);
    prs += 1;
    console.log(`  #${issue.number} ${stationId}: opened PR on ${branch}`);
    startCi(repo, branch);
    // The review request is the notification: GitHub mails the approver
    // the PR, whose body says what merging does. Best effort — the PR
    // exists either way.
    if (approver) {
      try {
        gh(['pr', 'edit', branch, '--repo', repo, '--add-reviewer', approver]);
      } catch (err) {
        console.warn(`  #${issue.number}: could not request review from ${approver} (${String(err?.message ?? err).slice(0, 120)})`);
      }
    }
    // A removal should reach reporters as "removed", not "fixed".
    if (fixes.some((f) => f.action === 'mark-broken')) {
      try {
        gh(['issue', 'edit', String(issue.number), '--repo', repo, '--add-label', REMOVED_LABEL]);
      } catch (err) {
        console.warn(`  #${issue.number}: could not add ${REMOVED_LABEL} (${String(err?.message ?? err).slice(0, 120)})`);
      }
    }

    // Restore the working tree for the next iteration.
    git(['checkout', '-f', startRef]);
  }

  console.log(
    `propose-fix done: ${prs} PR(s)${dryRun ? ' (planned)' : ''}, ${comments} proposal comment(s), ${processed} issue(s) processed`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('propose-station-fix failed:', err?.stack ?? err);
    process.exit(1);
  });
}
