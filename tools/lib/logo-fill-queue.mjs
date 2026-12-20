/**
 * The judging queue of the logo-fill rule (ADR 002, rule 9). Pure.
 *
 * Finding and guarding a logo is free and runs in CI every morning; saying
 * "yes, that is this station's logo" needs eyes. So the two halves meet in
 * two files on `health-data/logo-fill/`:
 *
 *   candidates.json  written by decide-actions — per station, every picture
 *                    the finder vetted (`options`) and, for a station whose
 *                    logo is weak, that logo (`current`); nobody has judged
 *                    them yet
 *   verdicts.json    written by the judging session (a scheduled Claude
 *                    session, docs/logo-fill-judge.md) via
 *                    tools/logo-fill-judge.mjs — yes (with the picked
 *                    option) / no / unsure per id
 *
 * Two judges look at each station independently and name a tile, "keep" or
 * "none" (`mergePicks`): the same tile from both is a `yes`, no tile from
 * either is a `no`, anything else is `unsure` and listed as a disagreement.
 *
 * The next decide run settles the two: a `yes` becomes a fill-logo action
 * (replace-logo when the station had a weak logo), a `no` / `unsure` waits
 * out the retry window, and both leave the queue. No API key, no model call
 * from CI. If the session never runs, the queue fills to PENDING_MAX, the
 * finder stops, and nothing else changes.
 *
 * `url` / `kind` / `hash` / `size` of a candidate are those of its first
 * option; `url` is also the key a verdict is tied to. A candidate written
 * before options existed has only those and counts as one option.
 *
 * @typedef {{url: string, kind: string, hash: string, size: string}} Option
 * @typedef {{url: string, sourceUrl: string, kind: string, site: string, hash: string, size: string, day: string,
 *            options?: Option[], current?: {url: string, detail: string, size?: string, hash?: string}}} Candidate
 * @typedef {{url: string, verdict: 'yes'|'no'|'unsure', pick?: string, why: string, generic?: boolean|string[], day: string}} Verdict
 */

/** The finder stops queueing when this many candidates await a verdict. */
export const PENDING_MAX = 900;
/** An unjudged candidate older than this is dropped (the icon may have moved); the station is found again later. */
export const CANDIDATE_TTL_DAYS = 21;
export const VERDICTS = Object.freeze(['yes', 'no', 'unsure']);

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);

/** The pictures a candidate offers; one for a candidate from before options. */
export function optionsOf(c) {
  if (Array.isArray(c?.options) && c.options.length) return c.options;
  return c?.url ? [{ url: c.url, kind: c.kind, hash: c.hash, size: c.size }] : [];
}

/** A verdict counts only for the exact URL it was given for. */
export function verdictFor(id, candidates, verdicts) {
  const c = candidates?.[id];
  const v = verdicts?.[id];
  return c && v && v.url === c.url && VERDICTS.includes(v.verdict) ? v : null;
}

/** Candidates nobody has judged yet, oldest first — what the session looks at. */
export function pendingCandidates(candidates, verdicts) {
  return Object.entries(candidates ?? {})
    .filter(([id]) => !verdictFor(id, candidates, verdicts))
    .sort(([a, ca], [b, cb]) => String(ca.day).localeCompare(String(cb.day)) || a.localeCompare(b))
    .map(([id, c]) => ({ id, ...c }));
}

/**
 * Read the queue at the start of a decide run.
 * @param {{candidates: Record<string, Candidate>, verdicts: Record<string, Verdict>, day: string}} input
 * @returns {{fills: Map<string, {newFavicon: string, sourceUrl: string, kind: string, replaces?: string, was?: string|null, judge: {verdict: string, why: string}}>,
 *            outcomes: Map<string, {o: string, d?: string}>, generic: string[], expired: string[], pending: number}}
 */
export function settleQueue({ candidates = {}, verdicts = {}, day }) {
  const fills = new Map();
  const outcomes = new Map();
  const generic = [];
  const expired = [];
  let pending = 0;
  for (const id of Object.keys(candidates).sort()) {
    const c = candidates[id];
    const v = verdictFor(id, candidates, verdicts);
    if (!v) {
      if (daysBetween(c.day, day) > CANDIDATE_TTL_DAYS) expired.push(id);
      else pending += 1;
      continue;
    }
    const picked = v.verdict === 'yes' ? optionsOf(c).find((o) => o.url === (v.pick ?? c.url)) : null;
    if (picked) {
      const fill = { newFavicon: picked.url, sourceUrl: c.sourceUrl, kind: picked.kind ?? c.kind, judge: { verdict: 'yes', why: clean(v.why) } };
      // The logo this pick was judged against: the fill replaces that one only.
      if (c.current?.url) Object.assign(fill, { replaces: c.current.url, was: c.current.detail ?? null });
      fills.set(id, fill);
    } else if (v.verdict === 'yes') {
      outcomes.set(id, { o: 'judge-unsure', d: 'the picked picture is not among the options' });
    } else {
      outcomes.set(id, { o: `judge-${v.verdict}`, d: clean(v.why) });
    }
    if (v.generic === true && v.verdict !== 'yes' && c.hash) generic.push(c.hash);
    else if (Array.isArray(v.generic)) generic.push(...v.generic.filter((h) => typeof h === 'string' && h));
  }
  return { fills, outcomes, generic, expired, pending };
}

/**
 * The queue files after the policy has had its say. A judged candidate
 * leaves the queue — unless it was a `yes` that the cap or a circuit breaker
 * held back, which keeps its verdict and goes again tomorrow.
 *
 * @param {{candidates: Record<string, Candidate>, verdicts: Record<string, Verdict>,
 *          settled: ReturnType<typeof settleQueue>, added?: Record<string, Candidate>,
 *          result: {actions: Array<{id: string, action: string, proposed?: string}>, skipped: Array<{id: string, why: string}>}}} input
 * @returns {{candidates: Record<string, Candidate>, verdicts: Record<string, Verdict>, proposed: string[], held: string[]}}
 */
export function closeQueue({ candidates = {}, verdicts = {}, settled, added = {}, result }) {
  const acted = new Set(
    (result?.actions ?? []).filter((a) => ['fill-logo', 'replace-logo'].includes(a.action === 'review' ? a.proposed : a.action)).map((a) => a.id),
  );
  const waiting = new Set(
    (result?.skipped ?? []).filter((s) => s.why === 'cap' || s.why === 'circuit-breaker').map((s) => s.id),
  );
  const drop = new Set([...settled.outcomes.keys(), ...settled.expired]);
  const proposed = [];
  const held = [];
  for (const id of settled.fills.keys()) {
    if (acted.has(id)) proposed.push(id);
    else if (waiting.has(id)) held.push(id);
    // Anything else: the station got a logo, left the catalog, … — stale.
    if (!waiting.has(id) || acted.has(id)) drop.add(id);
  }
  const keep = (obj) => Object.fromEntries(Object.entries(obj).filter(([id]) => !drop.has(id)).sort(([a], [b]) => a.localeCompare(b)));
  const nextCandidates = keep({ ...candidates, ...added });
  // A verdict without its candidate is noise; one for another URL is stale.
  const nextVerdicts = Object.fromEntries(
    Object.entries(keep(verdicts)).filter(([id, v]) => nextCandidates[id]?.url === v.url),
  );
  return { candidates: nextCandidates, verdicts: nextVerdicts, proposed, held };
}

export const KEEP = 'keep';
export const NONE = 'none';

/**
 * Merge two judges' answers into verdicts.json. Each judge names, per
 * station, a tile number, `keep` (the current logo stays; only where the
 * batch shows one) or `none`. An answer is accepted only for an id that was
 * in the batch, with a pick the batch offers — everything else is reported,
 * never guessed. A station one judge left out stays in the queue.
 *
 *   same tile from both        → yes, with that picture
 *   keep / none from both      → no
 *   anything else              → unsure, and listed in `disagreements`
 *
 * With `answersB` null a single judge decides alone (the fallback when a
 * second judge cannot be started).
 *
 * @param {{batch: Array<{id: string, url: string, current?: object|null, options: Array<{n: number, url: string, hash?: string}>}>,
 *          answersA: Array<{id: string, pick: number|string, why?: string, generic?: number[]}>,
 *          answersB?: Array<{id: string, pick: number|string, why?: string, generic?: number[]}>|null,
 *          existing?: Record<string, Verdict>, day: string}} input
 * @returns {{verdicts: Record<string, Verdict>, accepted: number, errors: string[], missing: string[],
 *            tally: {yes: number, no: number, unsure: number},
 *            disagreements: Array<{id: string, a: number|string, b: number|string, whyA: string, whyB: string}>}}
 */
export function mergePicks({ batch, answersA, answersB = null, existing = {}, day }) {
  const shown = new Map((batch ?? []).map((b) => [b.id, b]));
  const errors = [];
  const read = (answers, judge) => {
    const out = new Map();
    for (const a of Array.isArray(answers) ? answers : []) {
      const id = a?.id;
      const item = typeof id === 'string' ? shown.get(id) : null;
      if (!item) { errors.push(`judge ${judge}: ${JSON.stringify(id ?? null)}: not in this batch`); continue; }
      if (a.pick === '' || a.pick === undefined || a.pick === null) continue; // left unanswered
      if (out.has(id)) { errors.push(`judge ${judge}: ${id}: answered twice`); continue; }
      const pick = typeof a.pick === 'string' && /^\d+$/.test(a.pick) ? Number(a.pick) : a.pick;
      const isTile = Number.isInteger(pick) && item.options.some((o) => o.n === pick);
      if (!isTile && pick !== NONE && !(pick === KEEP && item.current)) {
        errors.push(`judge ${judge}: ${id}: pick must be ${item.options.map((o) => o.n).join(' | ')}${item.current ? ' | "keep"' : ''} | "none", got ${JSON.stringify(a.pick)}`);
        continue;
      }
      const generic = [];
      for (const n of Array.isArray(a.generic) ? a.generic : []) {
        const o = item.options.find((x) => x.n === n);
        if (!o) { errors.push(`judge ${judge}: ${id}: generic names tile ${JSON.stringify(n)}, which is not on the sheet`); continue; }
        if (o.n !== pick && o.hash) generic.push(o.hash);
      }
      out.set(id, { pick, why: clean(a.why), generic });
    }
    return out;
  };
  const a = read(answersA, 'A');
  const b = answersB === null ? null : read(answersB, 'B');

  const verdicts = { ...existing };
  const tally = { yes: 0, no: 0, unsure: 0 };
  const disagreements = [];
  const missing = [];
  let accepted = 0;
  const word = (p) => (Number.isInteger(p) ? `tile ${p}` : p);
  for (const [id, item] of shown) {
    const pa = a.get(id);
    const pb = b === null ? pa : b.get(id);
    if (!pa || !pb) { missing.push(id); continue; }
    const tile = (p) => Number.isInteger(p.pick);
    const v = { url: item.url, verdict: 'unsure', why: '', day };
    if (tile(pa) && pa.pick === pb.pick) {
      v.verdict = 'yes';
      v.pick = item.options.find((o) => o.n === pa.pick).url;
      v.why = pa.why;
    } else if (!tile(pa) && !tile(pb)) {
      v.verdict = 'no';
      v.why = clean(`${word(pa.pick)}: ${pa.why}`);
    } else {
      v.why = clean(`judges disagree: A ${word(pa.pick)}, B ${word(pb.pick)}`);
      disagreements.push({ id, a: pa.pick, b: pb.pick, whyA: pa.why, whyB: pb.why });
    }
    // A platform default is learned only when every judge flagged the tile.
    const generic = pa.generic.filter((h) => pb.generic.includes(h));
    if (generic.length) v.generic = generic;
    verdicts[id] = v;
    tally[v.verdict] += 1;
    accepted += 1;
  }
  return { verdicts: Object.fromEntries(Object.entries(verdicts).sort(([x], [y]) => x.localeCompare(y))), accepted, errors, missing, tally, disagreements };
}
