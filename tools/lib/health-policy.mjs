/**
 * Decide policy (ADR 002 — catalog quality loop, phase 2 "Decide").
 *
 * Turns streaks into an actions list. Pure: every input is already loaded
 * (streaks, tiers, YAML rows, edge answers), so the CLI
 * (`tools/decide-actions.mjs`) owns all I/O and the tests need no network.
 *
 * Rules, in order (the ADR's table — keep the numbering in sync):
 *   1 circuit breaker      too many bad today / too many *fresh* candidates
 *                          (streaks that crossed their threshold within the
 *                          last FRESH_DAYS probe days) → nothing is
 *                          automatic. The older backlog never trips it — it
 *                          drains at the cap
 *   2 hard streak ≥ 3      long tail: unpublish · curated: review
 *   3 soft streak ≥ 5      long tail: needs the edge to agree · curated: review
 *   3a soft streak on a     skipped — PROBE_BLOCKED_HOSTS refuse datacenter
 *      probe-blocked host   vantages, so neither runner nor edge can judge
 *   4 fold canonical       skipped (`fold-canonical`): no status flip can pass
 *                          check-catalog while variants fold into the row
 *     highlighted          the long-tail row uses the curated column
 *   5 ok streak ≥ 3 on a   republish, auto, whatever the tier
 *     bot-unpublished row
 *   6 RB swap              post-pass `applySwaps` — the CLI fetches RB + probes
 *   7 cap                  at most `caps.auto` auto actions, worst first;
 *                          upgrade-logo has its own `caps.upgrade`, fill-logo
 *                          its own `caps.fill`
 *   8 logo hard streak ≥ 3 long tail: clear-logo · curated: review (phase 3).
 *                          `missing` has nothing to clear; a non-structural
 *                          logo failure share > 15 % skips every logo action
 *                          (`logo-circuit-breaker`)
 *   8b logo `http` with a  long tail: upgrade-logo · curated: review (#701).
 *      verified https twin The CLI probes the twin (`logoUpgrades`); the
 *                          logo breaker does not apply — a twin that loads
 *                          today is positive evidence, not a guess
 *   9 logo `missing` and a  long tail: fill-logo · curated: review. The CLI finds
 *     judged find          an icon on the station's own site and guards it;
 *                          the judging session confirms it (`logoFills`,
 *                          docs/logo-fill-judge.md); only a `yes` acts. Own `caps.fill`. Never
 *                          replaces a logo, so there is nothing to undo but
 *                          the placeholder
 *
 * Every string in `reason` is built from the stable probe vocabulary, so the
 * same evidence always yields the same text (it is written into the YAML).
 *
 * @typedef {{o: string, c: string|null, n: number, first: string, last: string}} Streak
 * @typedef {{url?: string, s: number|null, ct: string|null, o: string, c: string|null, d: string, ms?: number}} EdgeAnswer
 * @typedef {{id: string, status?: string, brokenBy?: string, brokenFrom?: string,
 *            stationuuid?: string, streamUrl?: string, featured?: boolean}} YamlRow
 * @typedef {{id: string, action: string, auto: boolean, tier: string, reason: string,
 *            streak: Streak & {d: string|null}, [k: string]: unknown}} Action
 */

import { dayOf } from './observations.mjs';
import { tierOf } from './probe-plan.mjs';

export const HARD_DAYS = 3;
export const SOFT_DAYS = 5;
export const OK_DAYS = 3;
/** Rule 1: share of `bad` among the latest stream verdicts. */
export const BAD_SHARE_LIMIT = 0.15;
/** Rule 1: *fresh* unpublish candidates (see FRESH_DAYS) as a
 *  share of the published catalog. Live lesson 2026-09-11→26: counting the
 *  whole backlog (~1,600 escalated dead long-tail streams, 5 % of the
 *  catalog) tripped the breaker every day for 16 days while the 200/day
 *  cap could have drained it in a week. A runner failure shows up as a
 *  spike of fresh candidates; a backlog is just work. */
export const CANDIDATE_SHARE_LIMIT = 0.02;
/** Rule 1: a candidate stays fresh for this many probe days after its streak
 *  crosses the threshold, so a runner-failure spike holds the breaker for
 *  days 3–5, not just the crossing day (exactly-today let the spike drain at
 *  the cap from day 4). Live 2026-10-02: 68 of 1,739 candidates fresh, the
 *  trigger sits at 616. */
export const FRESH_DAYS = 3;
/** `auto` caps the status flips, URL swaps and logo clears together;
 *  `upgrade` caps rule 8b on its own. A verified http→https favicon rewrite
 *  is the least risky edit the bot makes, and sharing the stream cap would
 *  starve it behind any unpublish backlog (live 2026-10-03: 3,149 auto
 *  candidates against a cap of 200). */
export const DEFAULT_CAPS = Object.freeze({ auto: 200, upgrade: 200, fill: 100 });
/** The `brokenBy` marker that makes a YAML row bot-managed. */
export const BOT = 'station-probe';
/** Status restored by a republish when the row carries no `brokenFrom`. */
export const DEFAULT_RESTORE_STATUS = 'stream-only';
/** Rule 3a: stream hosts that refuse datacenter vantages. Both the runner
 *  and the Cloudflare edge get HTTP 403 while home connections play fine
 *  (somafm.com, checked 2026-11-22), so a soft streak there is the probe's
 *  problem, not the station's, and never acts. Hard failures still do. */
export const PROBE_BLOCKED_HOSTS = Object.freeze(['somafm.com']);

/** True when `url`'s host is (a subdomain of) a PROBE_BLOCKED_HOSTS entry. */
export function isProbeBlockedHost(url) {
  let host;
  try {
    host = new URL(String(url)).hostname.toLowerCase();
  } catch {
    return false;
  }
  return PROBE_BLOCKED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Map or plain-object lookup — plan.json gives objects, the CLI builds Maps. */
function get(coll, id) {
  if (!coll) return undefined;
  return coll instanceof Map ? coll.get(id) : coll[id];
}

function keysOf(coll) {
  if (!coll) return [];
  return coll instanceof Map ? coll.keys() : Object.keys(coll);
}

/** @param {YamlRow|null|undefined} y */
export function isBotUnpublished(y) {
  return !!y && y.status === 'broken' && y.brokenBy === BOT;
}

/**
 * Tier for a published station. plan.json is authoritative; a station the
 * plan does not know (catalog grew since the plan) falls back to the same
 * rule the planner uses, so it can never be *less* protected than it would
 * be tomorrow.
 */
function tierFor(id, tiers, y, highlightIds) {
  const planned = get(tiers, id);
  if (planned === 'curated' || planned === 'long-tail') return planned;
  return tierOf({ id, status: y?.status, featured: y?.featured }, { highlightIds });
}

/** `HTTP 404 ×3 · 2026-09-04→2026-09-06` (+ edge verdict, + reroute note). */
export function reasonFor(streak, edge, notes = []) {
  const head = `${streak.d ?? streak.c ?? streak.o} ×${streak.n} · ${streak.first}→${streak.last}`;
  const parts = [head];
  if (edge) parts.push(edge.o === 'bad' ? 'edge agrees' : 'edge disagrees');
  parts.push(...notes);
  return parts.join(' · ');
}

/**
 * Ids that need an edge second opinion: published, soft streak past the
 * threshold. Curated rows are included because their review proposal
 * attaches the edge answer when there is one. Oldest streak first so a
 * `--max-edge` cut keeps the stations that have been failing longest.
 *
 * @param {Record<string, Record<string, Streak>>} streaks
 * @param {Record<string, string>} tiers unused for now — the signature is the ADR's
 * @param {Map<string, YamlRow>|Record<string, YamlRow>} yamlById
 * @param {Set<string>} publishedIds
 * @returns {string[]}
 */
export function candidateEdgeIds(streaks, tiers, yamlById, publishedIds) {
  const out = [];
  for (const id of Object.keys(streaks ?? {})) {
    const s = streaks[id]?.stream;
    if (!s || s.o !== 'bad' || s.c !== 'soft' || s.n < SOFT_DAYS) continue;
    if (!publishedIds.has(id) || isBotUnpublished(get(yamlById, id))) continue;
    out.push({ id, first: s.first });
  }
  return out.sort((a, b) => a.first.localeCompare(b.first) || a.id.localeCompare(b.id)).map((c) => c.id);
}

/**
 * Rule 8b: published stations whose latest logo verdict is `http` — the
 * listing is plain http, so the app cannot show it. The CLI probes each
 * one's https twin and hands the ones that load to `decide` as
 * `logoUpgrades`. Oldest streak first so a `--max-logo` cut keeps the
 * longest-standing ones.
 *
 * @param {Record<string, Record<string, Streak>>} streaks
 * @param {Map<string, string|null>|Record<string, string|null>} latestLogoDetail
 * @param {Map<string, YamlRow>|Record<string, YamlRow>} yamlById
 * @param {Set<string>} publishedIds
 * @returns {string[]}
 */
export function candidateLogoUpgradeIds(streaks, latestLogoDetail, yamlById, publishedIds) {
  const out = [];
  for (const id of Object.keys(streaks ?? {})) {
    const l = streaks[id]?.logo;
    if (!l || l.o !== 'bad' || get(latestLogoDetail, id) !== 'http') continue;
    if (!publishedIds.has(id) || isBotUnpublished(get(yamlById, id))) continue;
    out.push({ id, first: l.first });
  }
  return out.sort((a, b) => a.first.localeCompare(b.first) || a.id.localeCompare(b.id)).map((c) => c.id);
}

/** Ids whose action rule 6 may turn into a URL swap (order preserved). */
export function candidateSwapIds(actions) {
  return actions
    .filter((a) => a.action === 'unpublish' || (a.action === 'review' && a.proposed === 'unpublish'))
    .map((a) => a.id);
}

/**
 * Rule 1. Either trigger means "the runner, not the internet, is probably
 * broken": act on nothing, but say why. `freshCount` is the number of
 * candidates whose streak crossed its threshold recently, not the backlog.
 * @returns {string|null} a reason when tripped
 */
export function circuitBreakerReason(metrics, freshCount, published) {
  const s = metrics?.stream;
  const total = (s?.ok ?? 0) + (s?.warn ?? 0) + (s?.bad ?? 0);
  if (s && total > 0 && s.bad / total > BAD_SHARE_LIMIT) {
    return `bad share ${(100 * s.bad / total).toFixed(1)}% > ${BAD_SHARE_LIMIT * 100}%`;
  }
  if (published > 0 && freshCount / published > CANDIDATE_SHARE_LIMIT) {
    return `${freshCount} fresh candidates > ${CANDIDATE_SHARE_LIMIT * 100}% of ${published} published`;
  }
  return null;
}

/**
 * A streak that crossed its threshold within the last FRESH_DAYS probe days
 * (`n` counts distinct probed days) and was still observed yesterday or
 * later — a station that has dropped out of the probe plan is stale evidence,
 * not a spike. Yesterday counts so a late 05:00 probe cannot disarm the
 * 06:00 breaker.
 */
function isFresh(s, day) {
  const since = s.n - (s.c === 'hard' ? HARD_DAYS : SOFT_DAYS);
  return since < FRESH_DAYS && daysBetween(s.last, day) <= 1;
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

/**
 * Rule 8's own breaker: when most logos fail on the same day the runner
 * (or a CDN) is the problem, not the catalog. Independent of rule 1 so a
 * bad logo day never blocks stream actions and vice versa. Structural
 * failures (`missing`, plain `http`) are a quarter of the catalog and say
 * nothing about today, so they are left out of the share.
 * @returns {string|null}
 */
export function logoCircuitBreakerReason(metrics) {
  const l = metrics?.logo;
  const total = (l?.ok ?? 0) + (l?.warn ?? 0) + (l?.bad ?? 0);
  const failing = (l?.bad ?? 0) - (l?.structural ?? 0);
  if (l && total > 0 && failing / total > BAD_SHARE_LIMIT) {
    return `logo failure share ${(100 * failing / total).toFixed(1)}% > ${BAD_SHARE_LIMIT * 100}% (missing/http excluded)`;
  }
  return null;
}

/** Logo verdicts a judged pick may replace (rule 9b): it has a logo, a weak one. */
const REPLACEABLE = new Set(['poor', 'third-party', 'generic']);

/** Worst first: hard, then soft, then republish, then logo clears, then logo
 *  upgrades, then logo fills; older streaks first; id last. */
function rank(a) {
  const kind = a.action === 'review' ? a.proposed : a.action;
  const cls = kind === 'fill-logo' || kind === 'replace-logo' ? 5 : kind === 'upgrade-logo' ? 4 : kind === 'clear-logo' ? 3 : kind === 'republish' ? 2 : a.streak.c === 'hard' ? 0 : 1;
  return [cls, a.streak.first, a.id];
}
function byRank(a, b) {
  const [ca, fa, ia] = rank(a);
  const [cb, fb, ib] = rank(b);
  return ca - cb || fa.localeCompare(fb) || ia.localeCompare(ib);
}

/**
 * @param {{streaks: Record<string, Record<string, Streak>>,
 *          latestDetail?: Map<string, string|null>|Record<string, string|null>,
 *          latestLogoDetail?: Map<string, string|null>|Record<string, string|null>,
 *          tiers?: Record<string, string>,
 *          yamlById?: Map<string, YamlRow>|Record<string, YamlRow>,
 *          publishedIds: Set<string>, foldCanonicals?: Set<string>, highlightIds?: Set<string>,
 *          edge?: Map<string, EdgeAnswer|null>,
 *          logoUpgrades?: Map<string, {favicon: string, newFavicon: string}>,
 *          logoFills?: Map<string, {newFavicon: string, sourceUrl: string, kind: string, replaces?: string, judge: {verdict: string, why?: string}|null}>,
 *          metrics?: object|null, now: string,
 *          caps?: {auto?: number, upgrade?: number, fill?: number}}} input
 * @returns {{generatedAt: string, day: string, circuitBreaker: boolean,
 *            circuitBreakerReason: string|null, actions: Action[],
 *            skipped: Array<{id: string, why: string}>}}
 */
export function decide({
  streaks = {},
  latestDetail,
  latestLogoDetail,
  tiers = {},
  yamlById,
  publishedIds = new Set(),
  foldCanonicals = new Set(),
  highlightIds = new Set(),
  edge,
  logoUpgrades,
  logoFills,
  metrics = null,
  now,
  caps,
}) {
  const autoCap = Math.max(0, Math.floor(caps?.auto ?? DEFAULT_CAPS.auto));
  const upgradeCap = Math.max(0, Math.floor(caps?.upgrade ?? DEFAULT_CAPS.upgrade));
  const fillCap = Math.max(0, Math.floor(caps?.fill ?? DEFAULT_CAPS.fill));
  const generatedAt = new Date(now).toISOString();
  const day = dayOf(now);

  // ─── candidates (rules 2, 3, 5 — thresholds only) ─────────────────
  const unpublishCandidates = [];
  const republishCandidates = [];
  for (const id of Object.keys(streaks).sort()) {
    const s = streaks[id]?.stream;
    if (!s) continue;
    const y = get(yamlById, id) ?? null;
    const streak = { o: s.o, c: s.c ?? null, n: s.n, first: s.first, last: s.last, d: get(latestDetail, id) ?? null };

    if (isBotUnpublished(y)) {
      // Rule 5. Only rows the bot itself demoted; a curator's `broken` is
      // never touched, however healthy the stream looks.
      if (s.o === 'ok' && s.n >= OK_DAYS) republishCandidates.push({ id, y, streak });
      continue;
    }
    if (!publishedIds.has(id) || s.o !== 'bad') continue;
    const past = (s.c === 'hard' && s.n >= HARD_DAYS) || (s.c === 'soft' && s.n >= SOFT_DAYS);
    if (!past) continue;
    unpublishCandidates.push({ id, y, streak, tier: tierFor(id, tiers, y, highlightIds), fresh: isFresh(s, day) });
  }

  // ─── rule 8 candidates (phase 3) — thresholds only ────────────────
  // Only hard logo failures ever act: a 403 from a CDN that dislikes the
  // runner is what a soft logo failure looks like, and there is no edge
  // second opinion for images. `missing` is bad-hard by vocabulary but has
  // nothing to clear.
  const logoCandidates = [];
  for (const id of Object.keys(streaks).sort()) {
    const l = streaks[id]?.logo;
    if (!l || l.o !== 'bad' || l.c !== 'hard' || l.n < HARD_DAYS) continue;
    if (!publishedIds.has(id)) continue;
    const y = get(yamlById, id) ?? null;
    if (isBotUnpublished(y)) continue;
    const d = get(latestLogoDetail, id) ?? null;
    // `http` is soft by vocabulary, but rows written before 2026-09-26
    // classed it hard and their streaks are still on file: never clear an
    // http favicon — rule 8b upgrades it, or its https twin's own failure
    // starts a fresh streak.
    if (d === 'missing' || d === 'http') continue;
    logoCandidates.push({ id, y, streak: { o: l.o, c: l.c ?? null, n: l.n, first: l.first, last: l.last, d }, tier: tierFor(id, tiers, y, highlightIds) });
  }

  // ─── rule 8b candidates (#701) — the CLI already verified the twin ──
  const upgradeCandidates = [];
  const clearing = new Set(logoCandidates.map((c) => c.id));
  for (const id of Object.keys(streaks).sort()) {
    const up = get(logoUpgrades, id);
    const l = streaks[id]?.logo;
    if (!up || !l || l.o !== 'bad' || clearing.has(id)) continue;
    if (typeof up.newFavicon !== 'string' || !/^https:\/\//i.test(up.newFavicon)) continue;
    if (!publishedIds.has(id)) continue;
    const y = get(yamlById, id) ?? null;
    if (isBotUnpublished(y)) continue;
    const streak = { o: l.o, c: l.c ?? null, n: l.n, first: l.first, last: l.last, d: get(latestLogoDetail, id) ?? null };
    upgradeCandidates.push({ id, up, streak, tier: tierFor(id, tiers, y, highlightIds) });
  }

  // ─── rule 9 candidates — the CLI already found and vetted the logo ──
  // A fill lands on a station the record says has no logo. With `replaces`
  // (rule 9b) it swaps a weak logo for the picture two judges picked over
  // it, and only while the record still grades the old one weak.
  const fillCandidates = [];
  for (const id of [...keysOf(logoFills)].sort()) {
    const fill = get(logoFills, id);
    if (!fill || typeof fill.newFavicon !== 'string' || !/^https:\/\//i.test(fill.newFavicon)) continue;
    const detail = get(latestLogoDetail, id) ?? null;
    if (!publishedIds.has(id)) continue;
    if (fill.replaces ? !REPLACEABLE.has(detail) || fill.replaces === fill.newFavicon : detail !== 'missing') continue;
    const y = get(yamlById, id) ?? null;
    if (isBotUnpublished(y)) continue;
    const l = streaks[id]?.logo;
    const streak = l
      ? { o: l.o, c: l.c ?? null, n: l.n, first: l.first, last: l.last, d: detail }
      : { o: fill.replaces ? 'warn' : 'bad', c: fill.replaces ? null : 'hard', n: 0, first: day, last: day, d: detail };
    fillCandidates.push({ id, fill, streak, tier: tierFor(id, tiers, y, highlightIds) });
  }

  // ─── rule 1 ───────────────────────────────────────────────────────
  const published = publishedIds.size || metrics?.published || 0;
  const breaker = circuitBreakerReason(metrics, unpublishCandidates.filter((c) => c.fresh).length, published);
  if (breaker) {
    const skipped = [...unpublishCandidates, ...republishCandidates, ...logoCandidates, ...upgradeCandidates, ...fillCandidates]
      .map(({ id }) => ({ id, why: 'circuit-breaker' }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { generatedAt, day, circuitBreaker: true, circuitBreakerReason: breaker, actions: [], skipped };
  }

  // ─── rules 2–4 ────────────────────────────────────────────────────
  /** @type {Action[]} */
  const auto = [];
  /** @type {Action[]} */
  const review = [];
  /** @type {Array<{id: string, why: string}>} */
  const skipped = [];

  for (const { id, y, streak, tier } of unpublishCandidates) {
    const edgeAnswer = get(edge, id) ?? null;
    // Rule 4a: a fold canonical cannot be unpublished by a status flip at
    // all — its collapsed variants would lose the row they fold into and
    // check-catalog rejects the tree (rehearsed 2026-09-03). Not even a
    // review PR can be green, so it is skipped and named in the digest;
    // the curator re-points the fold or drops the variants first.
    if (foldCanonicals.has(id)) {
      skipped.push({ id, why: 'fold-canonical' });
      continue;
    }
    // Rule 3a: a soft streak on a host that blocks datacenter probes says
    // nothing about the station; skip before it reaches review or the edge.
    if (streak.c === 'soft' && isProbeBlockedHost(y?.streamUrl)) {
      skipped.push({ id, why: 'probe-blocked-host' });
      continue;
    }
    // Rule 4b: a highlighted long-tail row is decided like a curated one —
    // a human resolves the highlight along with it.
    const notes = [];
    if (highlightIds.has(id)) notes.push('highlighted');
    const reviewOnly = tier === 'curated' || notes.length > 0;
    const base = { id, tier, from: y?.status ?? null, streak, edge: edgeAnswer };

    if (reviewOnly) {
      review.push({ ...base, action: 'review', auto: false, proposed: 'unpublish', reason: reasonFor(streak, edgeAnswer, notes) });
      continue;
    }
    if (streak.c === 'hard') {
      auto.push({ ...base, action: 'unpublish', auto: true, reason: reasonFor(streak, edgeAnswer) });
      continue;
    }
    // Rule 3: soft failures are what geo-blocks and flaky hosts look like
    // from one ASN; a second vantage has to agree before anything is automatic.
    if (!edgeAnswer) skipped.push({ id, why: 'no-edge-opinion' });
    else if (edgeAnswer.o !== 'bad') skipped.push({ id, why: 'edge-disagrees' });
    else auto.push({ ...base, action: 'unpublish', auto: true, reason: reasonFor(streak, edgeAnswer) });
  }

  // ─── rule 5 ───────────────────────────────────────────────────────
  for (const { id, y, streak } of republishCandidates) {
    auto.push({
      id,
      action: 'republish',
      auto: true,
      tier: 'unpublished',
      to: y.brokenFrom ?? DEFAULT_RESTORE_STATUS,
      streak,
      reason: reasonFor(streak, null),
    });
  }

  // ─── rule 8 ───────────────────────────────────────────────────────
  const logoBreaker = logoCircuitBreakerReason(metrics);
  for (const { id, streak, tier } of logoCandidates) {
    if (logoBreaker) {
      skipped.push({ id, why: 'logo-circuit-breaker' });
      continue;
    }
    const base = { id, tier, streak, reason: reasonFor(streak, null) };
    if (tier === 'curated' || highlightIds.has(id)) {
      review.push({ ...base, action: 'review', auto: false, proposed: 'clear-logo' });
    } else {
      auto.push({ ...base, action: 'clear-logo', auto: true });
    }
  }

  // ─── rule 8b ──────────────────────────────────────────────────────
  // No logo breaker here: the twin loaded and decoded this run, so a bad
  // logo day cannot fake an upgrade the way it can fake a clear.
  for (const { id, up, streak, tier } of upgradeCandidates) {
    const base = { id, tier, favicon: up.favicon ?? null, newFavicon: up.newFavicon, streak, reason: reasonFor(streak, null, ['https twin loads']) };
    if (tier === 'curated' || highlightIds.has(id)) {
      review.push({ ...base, action: 'review', auto: false, proposed: 'upgrade-logo' });
    } else {
      auto.push({ ...base, action: 'upgrade-logo', auto: true });
    }
  }

  // ─── rule 9 ───────────────────────────────────────────────────────
  // No logo breaker here either: the image loaded, decoded and passed the
  // probe's own grading this run. Only a judge `yes` acts — `no`, `unsure`
  // and an unjudged find all mean "leave the placeholder".
  for (const { id, fill, streak, tier } of fillCandidates) {
    if (fill.judge?.verdict !== 'yes') {
      skipped.push({ id, why: fill.judge ? `fill-judge-${fill.judge.verdict}` : 'fill-unjudged' });
      continue;
    }
    const kind = fill.replaces ? 'replace-logo' : 'fill-logo';
    const base = {
      id,
      tier,
      ...(fill.replaces ? { favicon: fill.replaces } : {}),
      newFavicon: fill.newFavicon,
      sourceUrl: fill.sourceUrl ?? null,
      kind: fill.kind ?? null,
      streak,
      judge: fill.judge.why ?? '',
      reason: `${fill.replaces ? `weak logo (${streak.d})` : 'no logo'} · ${fill.kind ?? 'icon'} on the station's site · judge yes`,
    };
    if (tier === 'curated' || highlightIds.has(id)) {
      review.push({ ...base, action: 'review', auto: false, proposed: kind });
    } else {
      auto.push({ ...base, action: kind, auto: true });
    }
  }

  // ─── rule 7 ───────────────────────────────────────────────────────
  auto.sort(byRank);
  review.sort(byRank);
  const isFill = (a) => a.action === 'fill-logo' || a.action === 'replace-logo';
  const flips = auto.filter((a) => a.action !== 'upgrade-logo' && !isFill(a));
  const upgrades = auto.filter((a) => a.action === 'upgrade-logo');
  const fills = auto.filter(isFill);
  const kept = [...flips.slice(0, autoCap), ...upgrades.slice(0, upgradeCap), ...fills.slice(0, fillCap)];
  for (const a of [...flips.slice(autoCap), ...upgrades.slice(upgradeCap), ...fills.slice(fillCap)]) skipped.push({ id: a.id, why: 'cap' });
  skipped.sort((a, b) => a.id.localeCompare(b.id) || a.why.localeCompare(b.why));

  return {
    generatedAt,
    day,
    circuitBreaker: false,
    circuitBreakerReason: null,
    actions: orderKeys([...kept, ...review]),
    skipped,
  };
}

/**
 * Rule 6 post-pass. `swaps` holds the RB URLs the CLI already verified
 * (https, different from the current URL, `lenientProbe` ok). An automatic
 * unpublish becomes an automatic swap; a review proposal keeps its review
 * status and proposes the swap instead. Returns a new array.
 *
 * @param {Action[]} actions
 * @param {Map<string, {newUrl: string, newCodec?: string|null}>} swaps
 * @returns {Action[]}
 */
export function applySwaps(actions, swaps) {
  return orderKeys(
    actions.map((a) => {
      const swap = swaps?.get(a.id);
      if (!swap) return a;
      const note = 'RB url_resolved probes ok';
      const patch = { newUrl: swap.newUrl, newCodec: swap.newCodec ?? null, reason: `${a.reason} · ${note}` };
      if (a.action === 'unpublish') return { ...a, ...patch, action: 'swap-url' };
      if (a.action === 'review' && a.proposed === 'unpublish') return { ...a, ...patch, proposed: 'swap-url' };
      return a;
    }),
  );
}

/** Fixed key order so the audit file diffs stay readable. */
function orderKeys(actions) {
  const ORDER = ['id', 'action', 'auto', 'tier', 'proposed', 'from', 'to', 'newUrl', 'newCodec', 'favicon', 'newFavicon', 'sourceUrl', 'kind', 'judge', 'streak', 'edge', 'reason'];
  return actions.map((a) => {
    const out = {};
    for (const k of ORDER) if (k in a) out[k] = a[k];
    for (const k of Object.keys(a)) if (!(k in out)) out[k] = a[k];
    return out;
  });
}
