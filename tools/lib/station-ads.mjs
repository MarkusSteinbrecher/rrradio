/**
 * Whether a station carries advertising — the catalog's `ads` field.
 *
 *   ads: none      no advertising and no sponsor messages on air
 *   ads: sponsors  no advertising breaks; funded by listeners, members or
 *                  the public, and may name sponsors or underwriters on air
 *   (absent)       unknown, or the station sells advertising
 *
 * A station's website is the evidence. This module is the pure half: which
 * sites to read, which sentences on a page bear on the question, how two
 * judges' answers become a verdict, and how a verdict is written to the
 * catalog. tools/ads-scan.mjs does the fetching and the files.
 *
 * Keyword matches alone are wrong too often to act on (a commercial station
 * advertising its "ad-free" paid tier; "non-commercial use" in a
 * disclaimer), so the sentences go to two judges, and a verdict is only
 * accepted when both give the same answer and each quotes a sentence that
 * is really in the evidence it was shown.
 */

import { isAggregatorHomepage, siteOf } from './logo-fill.mjs';
import { setStationScalar } from './yaml-station-edit.mjs';

export const ADS_VALUES = Object.freeze(['none', 'sponsors']);
/** What a judge may answer. `ads` = carries advertising; `unknown` = cannot tell. */
export const JUDGE_ANSWERS = Object.freeze(['none', 'sponsors', 'ads', 'unknown']);
/** A site is read again after this many days. */
export const ADS_RETRY_DAYS = 180;
/** One website shared by more stations than this is a platform, not a station. */
export const MAX_SITE_STATIONS = 40;
/** Characters of context kept either side of a match. */
const CONTEXT = 160;
/** Snippets kept per kind per site. */
const PER_KIND = 3;

/** The station says it has no advertising. */
const CLAIM = /(ad[- ]free|no ads\b|no commercials|no advertis(ing|ements)|commercial[- ]free|without (ads|commercials|advertising)|free of (ads|commercials|advertising)|werbefrei|ohne werbung|keine werbung|sans pub(licité)?\b|sin (anuncios|publicidad)|senza pubblicit|sem (publicidade|anúncios)|zonder reclame|reclamevrij|reklamfri|reklamefri|uten reklame|bez reklam)/gi;
/** How the station is funded or constituted. */
const FUNDING = /(non[- ]commercial|nicht[- ]?kommerziell|unkommerziell|listener[- ](supported|funded|powered)|member[- ]supported|hörerfinanziert|spendenfinanziert|donat(e|ion)s?\b|spenden\b|mitglied werden|become a member|membership|support us|unterstütze? uns|faire un don|soutenez|patreon|non[- ]?profit|not[- ]for[- ]profit|gemeinnützig|community radio|freies radio|radio associative|college radio|student radio|public radio|underwrit(ing|ers?)|licen[cs]e fee)/gi;
/** The station sells airtime, or names sponsors. */
const SALES = /(advertise with us|advertise on|advertising (rates|opportunit)|werbung schalten|werben (bei|auf|im)|mediadaten|media ?kit|rate card|werbekunden|annonceurs|régie pub|anunciantes|anúnciese|publicidad\b|pubblicità\b|sponsor(s|en|ed|ing|ship)?\b|adverteren)/gi;

const KINDS = Object.freeze([['claim', CLAIM], ['funding', FUNDING], ['sales', SALES]]);

/** Link text or path that points to a page likely to say how the station is funded. */
const ABOUT_LINK = /(about|über[- ]uns|ueber[- ]uns|a[- ]propos|qui[- ]sommes|chi[- ]siamo|sobre|quienes|support|donat|spende|mitglied|member|soutenir|werbung|advertis|mediadaten|sponsor|faq|verein|mission)/i;

const ENTITIES = Object.freeze({ amp: '&', quot: '"', apos: "'", lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', copy: '©' });

/** Visible text of an HTML page: no scripts, styles or tags, whitespace collapsed. */
export function pageText(html) {
  return String(html ?? '')
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&(amp|quot|apos|[lr]squo|[lr]dquo|ndash|mdash|[aouAOU]uml|szlig|e(?:acute|grave)|agrave|ccedil|copy);/g, (m, n) => ENTITIES[n] ?? m)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The passages of a page that bear on advertising, by kind, each with its
 * surrounding words. Overlapping matches of one kind are merged.
 * @returns {{kind: 'claim'|'funding'|'sales', text: string}[]}
 */
export function evidenceOf(text) {
  const out = [];
  for (const [kind, rx] of KINDS) {
    rx.lastIndex = 0;
    let lastEnd = -1;
    let n = 0;
    for (let m = rx.exec(text); m && n < PER_KIND; m = rx.exec(text)) {
      const start = Math.max(0, m.index - CONTEXT);
      if (start < lastEnd) continue;
      const end = Math.min(text.length, m.index + m[0].length + CONTEXT);
      out.push({ kind, text: text.slice(start, end).trim() });
      lastEnd = end;
      n += 1;
    }
  }
  return out;
}

/**
 * Same-site links worth reading besides the homepage (about, support,
 * advertising pages), most telling first. At most `max`.
 */
export function aboutLinks(html, baseUrl, max = 3) {
  const site = siteOf(baseUrl);
  const seen = new Set();
  const out = [];
  const rx = /<a\b[^>]*\bhref\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (let m = rx.exec(html); m; m = rx.exec(html)) {
    let url;
    try {
      url = new URL(m[1], baseUrl);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || siteOf(url.href) !== site) continue;
    if (/\.(pdf|jpe?g|png|gif|mp3|zip|docx?)$/i.test(url.pathname)) continue;
    const label = pageText(m[2]).slice(0, 80);
    if (!ABOUT_LINK.test(`${url.pathname} ${label}`)) continue;
    url.hash = '';
    const key = url.href.replace(/\/$/, '');
    if (seen.has(key) || key === String(baseUrl).replace(/\/$/, '')) continue;
    seen.add(key);
    out.push(url.href);
  }
  // Funding and advertising pages say more than a generic "about".
  const rank = (u) => (/(werbung|advertis|mediadaten|sponsor|support|donat|spende|member|mitglied)/i.test(u) ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b)).slice(0, max);
}

const spread = (id) => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
};

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * The websites to read: one per site, for published stations with an https
 * homepage of their own whose `ads` is not set yet, not read within
 * ADS_RETRY_DAYS. Most-played sites first, then a stable spread.
 *
 * @param {{stations: {id: string, name?: string, country?: string, homepage?: string, ads?: string}[],
 *          checked?: Record<string, {day: string}>, plays?: Record<string, number>,
 *          day: string, max: number, only?: string[], offset?: number}} input  `offset` skips that many
 *          targets first, so several batches can be gathered before any is recorded
 * @returns {{site: string, homepage: string, ids: string[], name: string, country: string}[]}
 */
export function scanTargets({ stations, checked = {}, plays = {}, day, max, only, offset = 0 }) {
  const bySite = new Map();
  for (const s of stations) {
    if (typeof s.homepage !== 'string' || !s.homepage.startsWith('https://') || isAggregatorHomepage(s.homepage)) continue;
    const site = siteOf(s.homepage);
    if (!site) continue;
    const g = bySite.get(site) ?? { site, homepage: s.homepage, ids: [], open: [], name: s.name ?? s.id, country: s.country ?? '', plays: 0, top: -1 };
    g.ids.push(s.id);
    if (!ADS_VALUES.includes(s.ads)) g.open.push(s.id);
    const p = plays[s.id] ?? 0;
    g.plays += p;
    // The site is described by its most-played station (the first one on a tie).
    if (p > g.top) Object.assign(g, { top: p, homepage: s.homepage, name: s.name ?? s.id, country: s.country ?? '' });
    bySite.set(site, g);
  }
  const wanted = only ? new Set(only) : null;
  const out = [];
  for (const g of bySite.values()) {
    if (g.open.length === 0 || g.ids.length > MAX_SITE_STATIONS) continue;
    if (wanted) {
      if (!g.ids.some((id) => wanted.has(id))) continue;
    } else {
      const last = checked[g.site]?.day;
      if (last && daysBetween(last, day) < ADS_RETRY_DAYS) continue;
    }
    out.push(g);
  }
  out.sort((a, b) => b.plays - a.plays || spread(a.site) - spread(b.site) || a.site.localeCompare(b.site));
  return out.slice(offset, offset + Math.max(0, max)).map(({ site, homepage, open, name, country }) => ({ site, homepage, ids: open, name, country }));
}

/**
 * What to do with a site once its pages are read, before any judge:
 * `judge` when it claims to be ad-free or describes its funding, `sales`
 * when it only sells advertising, `silent` when it says nothing.
 */
export function triage(evidence) {
  if (evidence.some((e) => e.kind === 'claim' || e.kind === 'funding')) return 'judge';
  return evidence.some((e) => e.kind === 'sales') ? 'sales' : 'silent';
}

const squash = (s) => String(s ?? '').toLowerCase().replace(/[\s\u00a0]+/g, ' ').replace(/[“”„"'’‘]/g, '').trim();

/** Is `quote` (eight characters or more) really part of the evidence shown? */
export function quoteInEvidence(quote, evidence) {
  const q = squash(quote);
  if (q.length < 8) return false;
  return evidence.some((e) => squash(e.text).includes(q));
}

/**
 * Two judges' answers → one verdict per site.
 *
 *   both `none`, or both `sponsors`, each with a quote found in the
 *   evidence                                   → that value is accepted
 *   both `ads`                                 → `ads` (nothing is written)
 *   anything else                              → `unsure`, with both answers
 *
 * An answer file that is malformed (unknown value, changed id, missing
 * entry) is an error and nothing is accepted from the batch.
 *
 * @param {{items: {n: number, site: string, evidence: {kind: string, text: string}[]}[],
 *          answersA: object[], answersB: object[] | null}} input  `answersB: null` = one judge only
 */
export function mergeAnswers({ items, answersA, answersB }) {
  const errors = [];
  const index = (answers, who) => {
    const map = new Map();
    if (!Array.isArray(answers)) {
      errors.push(`${who}: not a list`);
      return map;
    }
    for (const a of answers) {
      const item = items.find((i) => i.n === a?.n);
      if (!item || item.site !== a.site) errors.push(`${who}: entry ${JSON.stringify(a?.n)} does not match the batch`);
      else if (!JUDGE_ANSWERS.includes(a.answer)) errors.push(`${who}: ${item.site}: answer must be one of ${JUDGE_ANSWERS.join(', ')}`);
      else map.set(item.site, a);
    }
    for (const i of items) if (!map.has(i.site) && !errors.length) errors.push(`${who}: no answer for ${i.site}`);
    return map;
  };
  const a = index(answersA, 'judge A');
  const b = answersB === null ? null : index(answersB, 'judge B');
  if (errors.length) return { verdicts: {}, errors, tally: {} };

  const verdicts = {};
  const tally = { none: 0, sponsors: 0, ads: 0, unsure: 0 };
  for (const item of items) {
    const ja = a.get(item.site);
    const jb = b ? b.get(item.site) : ja;
    const quoted = (j) => quoteInEvidence(j.quote, item.evidence);
    let verdict = 'unsure';
    let why = '';
    if (ja.answer !== jb.answer) why = `judges differ: ${ja.answer} / ${jb.answer}`;
    else if (ja.answer === 'ads') verdict = 'ads';
    else if (ja.answer === 'unknown') why = 'both judges cannot tell';
    else if (!quoted(ja) || !quoted(jb)) why = 'a quote is not in the evidence';
    else verdict = ja.answer;
    tally[verdict] += 1;
    verdicts[item.site] = {
      verdict,
      ...(verdict === 'unsure' ? { why, a: { answer: ja.answer, why: ja.why ?? '' }, b: { answer: jb.answer, why: jb.why ?? '' } } : {}),
      ...(ADS_VALUES.includes(verdict) ? { quote: String(ja.quote).trim().slice(0, 240), source: sourceOf(item, ja.quote) } : {}),
    };
  }
  return { verdicts, errors, tally };
}

/** The page the quoted sentence came from. */
function sourceOf(item, quote) {
  const q = squash(quote);
  return item.evidence.find((e) => squash(e.text).includes(q))?.url ?? item.homepage;
}

/**
 * Write accepted verdicts into the catalog source (YAML text) and the
 * parsed public/stations.json rows. The iOS test catalog picks the field up
 * on its next rebuild.
 * A station that already has `ads` (curated since) is left alone.
 *
 * @param {{yamlText: string, stations: object[],
 *          changes: {id: string, ads: 'none'|'sponsors', source: string}[], day: string}} input
 * @returns {{yamlText: string, applied: string[], skipped: {id: string, why: string}[]}}
 */
export function applyAds({ yamlText, stations, changes, day }) {
  const byId = new Map(stations.map((s) => [s.id, s]));
  const applied = [];
  const skipped = [];
  let text = yamlText;
  for (const c of changes) {
    if (!ADS_VALUES.includes(c.ads)) {
      skipped.push({ id: c.id, why: `not a value: ${c.ads}` });
      continue;
    }
    const row = byId.get(c.id);
    if (!row) {
      skipped.push({ id: c.id, why: 'not in the published catalog' });
      continue;
    }
    if (row.ads) {
      skipped.push({ id: c.id, why: `already ${row.ads}` });
      continue;
    }
    // Inserted in reverse so the block reads ads, adsSource, adsCheckedAt.
    let next = setStationScalar(text, c.id, 'adsCheckedAt', day);
    if (!next.found) {
      skipped.push({ id: c.id, why: 'not in stations.yaml' });
      continue;
    }
    next = setStationScalar(next.text, c.id, 'adsSource', c.source);
    next = setStationScalar(next.text, c.id, 'ads', c.ads);
    text = next.text;
    row.ads = c.ads;
    applied.push(c.id);
  }
  return { yamlText: text, applied, skipped };
}
