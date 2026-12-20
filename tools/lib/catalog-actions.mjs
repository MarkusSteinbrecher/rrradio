/**
 * Catalog actions — the "act" stage of ADR 002 (catalog quality loop).
 *
 * Turns an `actions.json` list from tools/decide-actions.mjs into edits of
 * the two committed catalog files: `data/stations.yaml` (source of truth,
 * edited line by line through yaml-station-edit.mjs so the diff is a few
 * lines per station) and `public/stations.json` (the shipped artifact,
 * patched in memory through catalog-json-patch.mjs so no Radio Browser
 * round trip is needed).
 *
 * Pure functions over in-memory inputs; tools/apply-actions.mjs does the
 * I/O, the check-catalog gate and the PR body. Every action validates
 * everything it needs *before* it mutates, so a refused action leaves both
 * files untouched and `applyActions` can carry on with the rest.
 *
 * Lifecycle fields (YAML only — never published):
 *   status: broken · brokenSince · brokenFrom · brokenBy · brokenReason
 * A row is bot-managed iff `brokenBy: station-probe`; curator-set `broken`
 * rows are never touched.
 */

import {
  setStationScalar,
  removeStationScalar,
  getStationScalar,
  locateStationBlock,
  editStationBlock,
} from './yaml-station-edit.mjs';
import { findStation, patchStationFields, removeStation, clearFaviconFields } from './catalog-json-patch.mjs';
import { httpsVariant } from './logo-probe.mjs';

/** Value of `brokenBy` that marks a row as ours. */
export const BOT = 'station-probe';
/** The lifecycle fields an unpublish writes and a republish removes, in file order. */
export const BROKEN_FIELDS = Object.freeze(['brokenSince', 'brokenFrom', 'brokenBy', 'brokenReason']);
/** Favicon provenance fields a clear-logo removes (phase 3). */
export const FAVICON_FIELDS = Object.freeze(['favicon', 'faviconSource', 'faviconSourceType', 'faviconSourceUrl', 'faviconLicense', 'faviconOk']);
/** What a clear-logo writes instead, in file order. `faviconBlocked: true` is
 *  the load-bearing one: without it the next catalog build re-adopts Radio
 *  Browser's copy of the same dead URL (build-catalog.mjs). */
export const FAVICON_BLOCK_FIELDS = Object.freeze(['faviconBlocked', 'faviconBlockedBy', 'faviconBlockedReason']);

const PUBLISHABLE = new Set(['working', 'stream-only', 'icy-only']);
const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;
// Ids name snapshot files under health-data/unpublished/, so they must be
// plain path segments. Catalog ids are slugs; anything else is refused.
const SAFE_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The station's own block text, or null when the id is not in the YAML. */
function blockOf(yamlText, id) {
  const bounds = locateStationBlock(yamlText, id);
  return bounds ? yamlText.slice(bounds.start, bounds.end) : null;
}

/** One-line scalar from a block (already narrowed to the station). */
function field(block, id, name) {
  return getStationScalar(block, id, name).value;
}

function assertId(id) {
  if (typeof id !== 'string' || !SAFE_ID_RX.test(id)) throw new Error(`unsafe station id ${JSON.stringify(id)}`);
}

/** Ids in YAML file order — the order the built JSON follows (modulo the collapse). */
export function yamlOrderOf(yamlText) {
  const ids = [];
  for (const m of yamlText.matchAll(/^- id: (.+)$/gm)) ids.push(m[1].trim());
  return ids;
}

/**
 * Where a republished row goes back into `stations`: right after the
 * nearest id that precedes it in the YAML *and* is still published. With
 * no such neighbour (or an id the YAML does not know) it is appended.
 */
export function insertIndex(yamlOrder, stations, id) {
  const pos = yamlOrder.indexOf(id);
  if (pos < 0) return stations.length;
  const present = new Map(stations.map((s, i) => [s?.id, i]));
  for (let i = pos - 1; i >= 0; i--) {
    const at = present.get(yamlOrder[i]);
    if (at !== undefined) return at + 1;
  }
  return stations.length;
}

/**
 * Unpublish: YAML `status: broken` + the four lifecycle fields, JSON row
 * removed and returned as the snapshot to persist.
 *
 * @param {{yamlText: string, stations: object[], action: {id: string, reason?: string}, day: string,
 *          foldCanonicals?: Set<string>}} input
 * @returns {{yamlText: string, stations: object[], snapshot: object}}
 */
export function applyUnpublish({ yamlText, stations, action, day, foldCanonicals }) {
  const id = action?.id;
  assertId(id);
  if (!DAY_RX.test(String(day))) throw new Error(`day must be YYYY-MM-DD, got ${JSON.stringify(day)}`);
  // Belt to the policy's braces: removing a fold canonical strands its
  // collapsed variants and check-catalog rejects the tree.
  if (foldCanonicals?.has(id)) throw new Error('fold canonical — its collapsed variants need this row; re-point the fold first');

  const block = blockOf(yamlText, id);
  if (block === null) throw new Error('not in data/stations.yaml');
  const status = field(block, id, 'status');
  if (status === 'broken') {
    const by = field(block, id, 'brokenBy');
    throw new Error(by ? `already broken (brokenBy: ${by})` : 'already broken (curator-set)');
  }
  if (!PUBLISHABLE.has(status)) throw new Error(`status is ${status ?? 'missing'} — nothing to unpublish`);
  const row = findStation(stations, id);
  // A publishable YAML row missing from the JSON is a fold member (its id
  // lives only in dedup-report.json). Flipping it would break check-catalog.
  if (!row) throw new Error('not in public/stations.json (folded by the collapse?) — YAML left alone');

  const reason = String(action.reason ?? '').replace(/\s+/g, ' ').trim() || `unpublished by ${BOT}`;
  const written = [
    ['brokenSince', day],
    ['brokenFrom', status],
    ['brokenBy', BOT],
    ['brokenReason', reason],
  ];
  const next = editStationBlock(yamlText, id, (b) => {
    let t = setStationScalar(b, id, 'status', 'broken').text;
    // setStationScalar inserts an absent field right after the `- id:`
    // header, so write last-to-first to end up in BROKEN_FIELDS order.
    for (const [f, v] of [...written].reverse()) t = setStationScalar(t, id, f, v).text;
    return t;
  }).text;

  return { yamlText: next, stations: removeStation(stations, id).stations, snapshot: row };
}

/**
 * Republish: YAML `status ← brokenFrom`, lifecycle fields removed, the
 * snapshot row re-inserted at its YAML-order position. Refuses rows the
 * bot does not own and republishes without a snapshot (an RB-bound row
 * cannot be rebuilt offline).
 *
 * @param {{yamlText: string, yamlOrder: string[], stations: object[],
 *          action: {id: string, to?: string}, snapshot: object|undefined}} input
 * @returns {{yamlText: string, stations: object[]}}
 */
export function applyRepublish({ yamlText, yamlOrder, stations, action, snapshot }) {
  const id = action?.id;
  assertId(id);

  const block = blockOf(yamlText, id);
  if (block === null) throw new Error('not in data/stations.yaml');
  const by = field(block, id, 'brokenBy');
  if (by !== BOT) throw new Error(by ? `brokenBy is ${by}, not ${BOT} — not ours` : `not bot-managed (no brokenBy: ${BOT})`);
  const status = field(block, id, 'status');
  if (status !== 'broken') throw new Error(`status is ${status ?? 'missing'}, expected broken`);
  const to = field(block, id, 'brokenFrom') ?? action.to;
  if (!PUBLISHABLE.has(to)) throw new Error(`brokenFrom ${JSON.stringify(to ?? null)} is not a publishable status`);
  if (!snapshot || typeof snapshot !== 'object' || snapshot.id !== id) {
    throw new Error('no snapshot in health-data/unpublished/ — cannot rebuild the published row');
  }
  if (findStation(stations, id)) throw new Error('already in public/stations.json');

  const next = editStationBlock(yamlText, id, (b) => {
    let t = setStationScalar(b, id, 'status', to).text;
    for (const f of BROKEN_FIELDS) t = removeStationScalar(t, id, f).text;
    return t;
  }).text;

  // The snapshot was taken while the row was published, so its status is
  // normally `to` already; force it so the published row is publishable.
  const row = snapshot.status === to ? snapshot : { ...snapshot, status: to };
  const out = stations.slice();
  out.splice(insertIndex(yamlOrder, out, id), 0, row);
  return { yamlText: next, stations: out };
}

/**
 * Swap the stream URL (and codec when known) in both files. Only https
 * URLs: the catalog is HTTPS-only (audit #71) and decide-actions only
 * proposes https anyway. `stations` is patched in place.
 *
 * @param {{yamlText: string, stations: object[], action: {id: string, newUrl: string, newCodec?: string}}} input
 * @returns {{yamlText: string, stations: object[]}}
 */
export function applySwapUrl({ yamlText, stations, action }) {
  const id = action?.id;
  assertId(id);
  const url = action.newUrl;
  if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error(`newUrl must be https, got ${JSON.stringify(url ?? null)}`);

  const block = blockOf(yamlText, id);
  if (block === null) throw new Error('not in data/stations.yaml');
  const row = findStation(stations, id);
  if (!row) throw new Error('not in public/stations.json');
  if (row.streamUrl === url) throw new Error('already on that URL');
  const codec = action.newCodec ? String(action.newCodec) : undefined;

  const next = editStationBlock(yamlText, id, (b) => {
    let t = setStationScalar(b, id, 'streamUrl', url).text;
    if (codec) t = setStationScalar(t, id, 'codec', codec).text;
    return t;
  }).text;
  patchStationFields(stations, id, { streamUrl: url, codec });
  // Variant rows must keep streams[0].url === streamUrl (check-catalog).
  if (Array.isArray(row.streams) && row.streams[0]) {
    row.streams[0] = { ...row.streams[0], url, ...(codec ? { codec } : {}) };
  }
  return { yamlText: next, stations };
}

/**
 * Clear a favicon whose URL has been hard-dead for the policy's streak
 * (phase 3 `clear-logo`). YAML: the six favicon fields go, `faviconBlocked:
 * true` + who/why come in (so build-catalog stops falling back to the RB
 * copy and a curator can see it was the bot). JSON: every favicon field
 * (variants included) is dropped from the shipped row, so the app shows its
 * placeholder instead of a broken image. Rows already blocked and without a
 * favicon are refused as a no-op. `stations` is patched in place.
 *
 * @param {{yamlText: string, stations: object[], action: {id: string, reason?: string}, day: string}} input
 * @returns {{yamlText: string, stations: object[], favicon: string|null}}
 */
export function applyClearLogo({ yamlText, stations, action, day }) {
  const id = action?.id;
  assertId(id);
  if (!DAY_RX.test(day ?? '')) throw new Error(`day must be YYYY-MM-DD, got ${JSON.stringify(day ?? null)}`);

  const block = blockOf(yamlText, id);
  if (block === null) throw new Error('not in data/stations.yaml');
  const row = findStation(stations, id);
  if (!row) throw new Error('not in public/stations.json');
  const yamlHas = FAVICON_FIELDS.some((f) => field(block, id, f) !== undefined);
  const blocked = field(block, id, 'faviconBlocked') === true;
  if (!yamlHas && !row.favicon && blocked) throw new Error('no favicon and already blocked');
  const reason = String(action.reason ?? `cleared ${day}`).replace(/\s+/g, ' ').trim();

  const next = editStationBlock(yamlText, id, (b) => {
    let t = b;
    for (const f of FAVICON_FIELDS) t = removeStationScalar(t, id, f).text;
    // setStationScalar inserts right after the `- id:` header, so write
    // the block fields last-to-first to end up in FAVICON_BLOCK_FIELDS order.
    t = setStationScalar(t, id, 'faviconBlockedReason', reason).text;
    t = setStationScalar(t, id, 'faviconBlockedBy', BOT).text;
    t = setStationScalar(t, id, 'faviconBlocked', true).text;
    return t;
  }).text;
  const favicon = row.favicon ?? null;
  clearFaviconFields(stations, id);
  return { yamlText: next, stations, favicon };
}

/**
 * Rewrite a plain-http favicon to its https twin (rule 8b `upgrade-logo`,
 * #701). decide-actions only proposes it after the twin loaded and decoded,
 * so this is a field edit: YAML `favicon:` set (inserted when the URL came
 * from Radio Browser — local YAML wins, so the build keeps it), JSON
 * `favicon` replaced in place. The rest of the favicon provenance stays: it
 * is the same image on the same host. Refuses when the published favicon is
 * no longer the http URL the twin was derived from. `stations` is patched in
 * place.
 *
 * @param {{yamlText: string, stations: object[], action: {id: string, newFavicon: string}}} input
 * @returns {{yamlText: string, stations: object[], favicon: string}}
 */
export function applyUpgradeLogo({ yamlText, stations, action }) {
  const id = action?.id;
  assertId(id);
  const url = action.newFavicon;
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new Error(`newFavicon must be https, got ${JSON.stringify(url ?? null)}`);

  const block = blockOf(yamlText, id);
  if (block === null) throw new Error('not in data/stations.yaml');
  const row = findStation(stations, id);
  if (!row) throw new Error('not in public/stations.json');
  const favicon = row.favicon ?? null;
  if (favicon === url) throw new Error('already on that URL');
  if (httpsVariant(favicon) !== url) throw new Error(`published favicon ${JSON.stringify(favicon)} is not the http twin of ${url} — changed since the probe`);
  const yamlFavicon = field(block, id, 'favicon');
  if (yamlFavicon !== undefined && yamlFavicon !== favicon) throw new Error('YAML favicon differs from the published one — left alone');

  const next = editStationBlock(yamlText, id, (b) => setStationScalar(b, id, 'favicon', url).text).text;
  row.favicon = url;
  return { yamlText: next, stations, favicon };
}

/** Provenance a filled logo is written with (docs/logo-extraction.md). The
 *  licence is never more permissive than `broadcaster-implicit` without a
 *  written grant. */
export const FILL_PROVENANCE = Object.freeze({ faviconSource: 'broadcaster-site', faviconSourceType: 'cdn', faviconLicense: 'broadcaster-implicit' });

/**
 * Give a logo-less station the icon the finder vetted (rule 9 `fill-logo`).
 * decide-actions only proposes it after the image loaded with a foreign
 * Referer, decoded, passed the probe's grading and the judging session said yes —
 * so this is a field edit. YAML gets `favicon` + provenance and loses the
 * `faviconBlocked*` trio (local YAML wins, the block is moot once a real
 * favicon is set); the JSON row gets the same fields where build-catalog
 * would put them. Refuses a station that has a favicon by now: a fill never
 * replaces a logo. `stations` is patched in place.
 *
 * @param {{yamlText: string, stations: object[], action: {id: string, newFavicon: string, sourceUrl?: string|null}}} input
 * @returns {{yamlText: string, stations: object[]}}
 */
export function applyFillLogo({ yamlText, stations, action }) {
  const id = action?.id;
  assertId(id);
  const url = action.newFavicon;
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new Error(`newFavicon must be https, got ${JSON.stringify(url ?? null)}`);

  const block = blockOf(yamlText, id);
  if (block === null) throw new Error('not in data/stations.yaml');
  const row = findStation(stations, id);
  if (!row) throw new Error('not in public/stations.json');
  const yamlFavicon = field(block, id, 'favicon');
  if (action.action === 'replace-logo' || action.proposed === 'replace-logo') {
    // Rule 9b: the judges picked this over one particular logo. Anything
    // else there by now (curated since, cleared, upgraded) is left alone.
    const old = action.favicon;
    if (typeof old !== 'string' || !old) throw new Error('replace-logo without the logo it replaces');
    if (row.favicon !== old) throw new Error(`published favicon ${JSON.stringify(row.favicon ?? null)} is not the one that was judged — left alone`);
    if (yamlFavicon !== undefined && yamlFavicon !== old) throw new Error('YAML favicon differs from the published one — left alone');
    if (old === url) throw new Error('already on that URL');
  } else {
    if (row.favicon) throw new Error('has a favicon by now — a fill never replaces a logo');
    if (yamlFavicon !== undefined) throw new Error('YAML already sets a favicon — left alone');
  }

  const fields = { favicon: url, faviconSource: FILL_PROVENANCE.faviconSource, faviconSourceType: FILL_PROVENANCE.faviconSourceType };
  if (typeof action.sourceUrl === 'string' && action.sourceUrl) fields.faviconSourceUrl = action.sourceUrl;
  fields.faviconLicense = FILL_PROVENANCE.faviconLicense;

  const next = editStationBlock(yamlText, id, (b) => {
    let t = b;
    for (const f of [...FAVICON_FIELDS, ...FAVICON_BLOCK_FIELDS]) t = removeStationScalar(t, id, f).text;
    // setStationScalar inserts right after the `- id:` header: write
    // last-to-first so the block reads favicon → provenance → licence.
    for (const [k, v] of Object.entries(fields).reverse()) t = setStationScalar(t, id, k, v).text;
    return t;
  }).text;

  // build-catalog emits the favicon fields right after `tags`.
  const anchor = ['tags', 'country', 'homepage', 'streamUrl', 'name'].find((k) => k in row);
  const rebuilt = {};
  for (const [k, v] of Object.entries(row)) {
    // A replaced logo's provenance goes with it.
    if (k in fields || FAVICON_FIELDS.includes(k)) continue;
    rebuilt[k] = v;
    if (k === anchor) Object.assign(rebuilt, fields);
  }
  for (const k of Object.keys(row)) delete row[k];
  Object.assign(row, rebuilt);
  return { yamlText: next, stations };
}

/**
 * Mirror applied favicon upgrades into `public/stations-ios-local.json`.
 * The iOS-local builder skips http favicons, so a row matched to an upgraded
 * station (`localMatchedCatalogId`) has none — and check-catalog fails a row
 * whose curated station now has a usable one. Sets the favicon the builder
 * would have copied from the catalog (inserted after `tags`, its builder
 * position), only on rows that have no favicon or still carry the old http
 * one. Rows are patched in place; returns how many changed.
 *
 * @param {object[]} iosStations
 * @param {Array<{id: string, favicon: string|null, newFavicon: string}>} upgrades
 * @returns {number}
 */
export function patchIosLocalFavicons(iosStations, upgrades) {
  const byId = new Map((upgrades ?? []).filter((u) => u?.id && u.newFavicon).map((u) => [u.id, u]));
  if (!byId.size) return 0;
  let changed = 0;
  for (let i = 0; i < (iosStations ?? []).length; i++) {
    const row = iosStations[i];
    const up = byId.get(row?.localMatchedCatalogId);
    if (!up) continue;
    if (row.favicon && row.favicon !== up.favicon) continue;
    if (row.favicon) {
      row.favicon = up.newFavicon;
    } else {
      const next = {};
      for (const [k, v] of Object.entries(row)) {
        next[k] = v;
        if (k === 'tags') next.favicon = up.newFavicon;
      }
      if (!('favicon' in next)) next.favicon = up.newFavicon;
      for (const k of Object.keys(row)) delete row[k];
      Object.assign(row, next);
    }
    changed += 1;
  }
  return changed;
}

/** iOS-local favicon edits implied by the applied actions, in the shape
 *  patchIosLocalFavicons takes. Logo upgrades replace the old URL; a
 *  republished station with a usable favicon (bundled or https) fills
 *  matched rows that have none — check-catalog requires both (#749). */
export function iosFaviconSyncs(applied, stations) {
  const byId = new Map((stations ?? []).map((s) => [s.id, s]));
  const out = [];
  for (const a of applied ?? []) {
    if (a.action === 'upgrade-logo' || a.action === 'fill-logo' || a.action === 'replace-logo') {
      out.push(a);
    } else if (a.action === 'republish') {
      const f = byId.get(a.id)?.favicon;
      if (typeof f === 'string' && (/^stations\//.test(f) || f.startsWith('https://'))) {
        out.push({ id: a.id, newFavicon: f });
      }
    }
  }
  return out;
}

/** The concrete edit an action asks for — review rows carry it in `proposed`. */
function kindOf(action) {
  return action?.action === 'review' ? action.proposed : action?.action;
}

/**
 * Apply every action the mode selects: `auto` takes `auto: true`, `review`
 * takes `auto: false` and materialises the proposal (the PR is the review
 * surface). A failing action lands in `errors` and the rest proceed.
 *
 * @param {{yamlText: string, stations: object[], actions: object[],
 *          snapshots?: Record<string, object>|Map<string, object>,
 *          day: string, mode: 'auto'|'review', foldCanonicals?: Set<string>}} input
 * @returns {{yamlText: string, stations: object[], applied: object[],
 *            snapshotsWritten: Record<string, object>, snapshotsDeleted: string[],
 *            errors: {id: string, action: string|undefined, message: string}[]}}
 */
export function applyActions({ yamlText, stations, actions, snapshots = {}, day, mode, foldCanonicals }) {
  if (mode !== 'auto' && mode !== 'review') throw new Error(`mode must be auto|review, got ${JSON.stringify(mode)}`);
  const wantAuto = mode === 'auto';
  const snapshotOf = snapshots instanceof Map ? (id) => snapshots.get(id) : (id) => snapshots?.[id];

  const applied = [];
  const errors = [];
  const snapshotsWritten = {};
  const snapshotsDeleted = [];
  let yamlOrder = null;

  for (const action of actions ?? []) {
    if (!action || (action.auto === true) !== wantAuto) continue;
    const id = action.id;
    const kind = kindOf(action);
    const entry = {
      id,
      name: null,
      action: kind,
      proposed: !wantAuto,
      tier: action.tier ?? null,
      reason: String(action.reason ?? '').replace(/\s+/g, ' ').trim(),
      streamUrl: null,
      newUrl: null,
      stationuuid: null,
      edge: action.edge ?? null,
      from: null,
      to: null,
      favicon: null,
      newFavicon: null,
    };
    try {
      if (kind === 'unpublish') {
        const before = findStation(stations, id);
        const r = applyUnpublish({ yamlText, stations, action, day, foldCanonicals });
        yamlText = r.yamlText;
        stations = r.stations;
        snapshotsWritten[id] = r.snapshot;
        Object.assign(entry, {
          name: r.snapshot.name ?? id,
          streamUrl: r.snapshot.streamUrl ?? null,
          stationuuid: r.snapshot.stationuuid ?? null,
          from: before?.status ?? action.from ?? null,
        });
      } else if (kind === 'republish') {
        yamlOrder ??= yamlOrderOf(yamlText);
        const snapshot = snapshotOf(id);
        const r = applyRepublish({ yamlText, yamlOrder, stations, action, snapshot });
        yamlText = r.yamlText;
        stations = r.stations;
        snapshotsDeleted.push(id);
        const row = findStation(stations, id);
        Object.assign(entry, {
          name: row?.name ?? id,
          streamUrl: row?.streamUrl ?? null,
          stationuuid: row?.stationuuid ?? null,
          to: row?.status ?? null,
        });
      } else if (kind === 'swap-url') {
        const row = findStation(stations, id);
        const oldUrl = row?.streamUrl ?? null;
        const r = applySwapUrl({ yamlText, stations, action });
        yamlText = r.yamlText;
        stations = r.stations;
        Object.assign(entry, {
          name: row?.name ?? id,
          streamUrl: oldUrl,
          newUrl: action.newUrl,
          stationuuid: row?.stationuuid ?? null,
        });
      } else if (kind === 'clear-logo') {
        const row = findStation(stations, id);
        const r = applyClearLogo({ yamlText, stations, action, day });
        yamlText = r.yamlText;
        stations = r.stations;
        Object.assign(entry, {
          name: row?.name ?? id,
          streamUrl: row?.streamUrl ?? null,
          stationuuid: row?.stationuuid ?? null,
          favicon: r.favicon,
        });
      } else if (kind === 'upgrade-logo') {
        const row = findStation(stations, id);
        const r = applyUpgradeLogo({ yamlText, stations, action });
        yamlText = r.yamlText;
        stations = r.stations;
        Object.assign(entry, {
          name: row?.name ?? id,
          streamUrl: row?.streamUrl ?? null,
          stationuuid: row?.stationuuid ?? null,
          favicon: r.favicon,
          newFavicon: action.newFavicon,
        });
      } else if (kind === 'fill-logo' || kind === 'replace-logo') {
        const row = findStation(stations, id);
        const r = applyFillLogo({ yamlText, stations, action });
        yamlText = r.yamlText;
        stations = r.stations;
        Object.assign(entry, {
          name: row?.name ?? id,
          streamUrl: row?.streamUrl ?? null,
          stationuuid: row?.stationuuid ?? null,
          favicon: kind === 'replace-logo' ? action.favicon ?? null : null,
          newFavicon: action.newFavicon,
        });
      } else {
        throw new Error(`unknown action ${JSON.stringify(kind ?? null)}`);
      }
      applied.push(entry);
    } catch (err) {
      errors.push({ id: typeof id === 'string' ? id : String(id), action: kind, message: err.message });
    }
  }

  return { yamlText, stations, applied, snapshotsWritten, snapshotsDeleted, errors };
}

function edgeText(edge) {
  if (!edge || typeof edge !== 'object') return 'no edge opinion';
  return `edge says ${edge.o ?? '?'}${edge.d ? ` · ${edge.d}` : ''}`;
}

/** One line telling a reviewer how to confirm or reject a proposal. */
function whatToCheck(a) {
  const rb = a.stationuuid ? `the Radio Browser record (stationuuid ${a.stationuuid})` : 'the Radio Browser record';
  if (a.action === 'unpublish') {
    return `open ${a.streamUrl ?? 'the stream'} in a player; ${edgeText(a.edge)}; look at ${rb} for a newer URL. Merge = unpublish, close = keep.`;
  }
  if (a.action === 'swap-url') {
    return `play the new URL ${a.newUrl} and the old one ${a.streamUrl ?? '(none)'}; confirm it is the same station; ${edgeText(a.edge)}; the new URL is ${rb}'s url_resolved.`;
  }
  if (a.action === 'republish') {
    return `open ${a.streamUrl ?? 'the stream'} and confirm it plays; ${edgeText(a.edge)}. Merge = back in the catalog as ${a.to ?? 'its previous status'}.`;
  }
  if (a.action === 'clear-logo') {
    return `open ${a.favicon ?? 'the logo URL'} in a browser. Merge = drop it (the app shows its placeholder until a new logo is curated), close = keep. To replace instead, set a new favicon on the branch and remove faviconBlocked.`;
  }
  if (a.action === 'upgrade-logo') {
    return `open ${a.newFavicon ?? 'the https logo URL'} in a browser and confirm it is the station's logo (the http listing ${a.favicon ?? ''} could never show under the app's CSP). Merge = ship the https URL, close = keep the http one.`;
  }
  if (a.action === 'replace-logo') {
    return `open ${a.newFavicon ?? 'the new logo URL'} and ${a.favicon ?? 'the current one'} in a browser and confirm the new one is this station's logo and the better of the two (found on its own site, picked by two judges). Merge = the station gets the new logo, close = it keeps the current one.`;
  }
  if (a.action === 'fill-logo') {
    return `open ${a.newFavicon ?? 'the logo URL'} in a browser and confirm it is this station's logo (found on its own site, confirmed by the judging session). Merge = the station gets this logo, close = it keeps the placeholder.`;
  }
  return 'inspect the diff.';
}

/**
 * Markdown PR body. Each applied action is exactly one top-level line
 * shaped `` - `id` · name · action · reason `` — the workflow counts lines
 * starting with "- `" to title the PR — so skipped items deliberately do
 * not start that way. No raw logs.
 */
export function renderSummary({ applied = [], errors = [], mode, day }) {
  const review = mode === 'review';
  if (applied.length === 0 && errors.length === 0) {
    return `Nothing to do — no ${review ? 'review proposals' : 'automatic actions'} for ${day}.\n`;
  }
  const count = (k) => applied.filter((a) => a.action === k).length;
  const lines = [
    `## Catalog ${review ? 'review' : 'actions'} · ${day}`,
    '',
    review
      ? `${applied.length} curated-tier proposal(s) from station-probe, materialised as a diff so the PR is the review. Nothing here merges on its own (ADR 002).`
      : `${applied.length} automatic long-tail action(s) from station-probe (ADR 002).`,
    '',
    `unpublish ${count('unpublish')} · republish ${count('republish')} · swap-url ${count('swap-url')} · clear-logo ${count('clear-logo')} · upgrade-logo ${count('upgrade-logo')} · fill-logo ${count('fill-logo')} · replace-logo ${count('replace-logo')} · skipped ${errors.length}`,
    '',
  ];
  for (const a of applied) {
    const name = String(a.name ?? a.id).replace(/\s+/g, ' ').trim() || a.id;
    lines.push(`- \`${a.id}\` · ${name} · ${a.action} · ${a.reason || '—'}`);
    if (review) lines.push(`  - What to check: ${whatToCheck(a)}`);
    // Indented, so it never counts as an action line: lets a reader spot-check
    // an automatic fill straight from the PR body.
    else if ((a.action === 'fill-logo' || a.action === 'replace-logo') && a.newFavicon) lines.push(`  - logo: ${a.newFavicon}`);
  }
  if (errors.length > 0) {
    lines.push('', `### Skipped (${errors.length})`, '');
    for (const e of errors) lines.push(`- skipped \`${e.id}\` · ${e.action ?? '?'} · ${e.message}`);
  }
  return `${lines.join('\n')}\n`;
}
