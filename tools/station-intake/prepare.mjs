/**
 * Turn ticked stations into catalog entries: a YAML block appended to
 * data/stations.yaml and the same row in public/stations.json. Patches both
 * files in place, because a local catalog build rewrites unrelated rows.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { OFF_AIR, slugify } from './match.mjs';
import { ROOT } from './store.mjs';

/** Why a ticked station cannot be entered yet, or ''. */
export function blocker(station, matches) {
  if (!/^[A-Z]{2}$/.test(station.country)) return 'no country code';
  if (!station.stream) return 'no stream';
  if (!station.stream.startsWith('https://')) return 'stream is HTTP only';
  if (station.check?.verdict !== 'ready') return `last check: ${station.check?.verdict ?? 'not checked'}`;
  const same = matches.find((m) => m.why !== 'name');
  return same ? `already in the catalog as ${same.id}` : '';
}

/** One catalog entry, in the field order data/stations.yaml uses. */
export function toEntry(station, { ids, uuids, rb, today }) {
  const base = slugify(`${station.country}-${station.name}`);
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  const bound = rb && !uuids.has(rb.stationuuid);
  const { kbps, codec, title } = station.check;
  const geo = bound && rb.geo_lat != null && rb.geo_long != null && (rb.geo_lat || rb.geo_long) ? [rb.geo_lat, rb.geo_long].map((n) => Number(n.toFixed(3))) : null;
  const tags = station.tags?.length ? station.tags : bound ? String(rb.tags ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 6) : [];
  return {
    id,
    source: 'manual',
    ...(bound ? { stationuuid: rb.stationuuid, changeuuid: rb.changeuuid, reviewedAt: today } : {}),
    ...(geo ? { geo } : {}),
    broadcaster: 'independent',
    name: station.name,
    streamUrl: station.stream,
    ...(kbps ? { bitrate: kbps } : {}),
    ...(codec ? { codec } : {}),
    ...(tags.length ? { tags } : {}),
    ...(station.logo ? { favicon: station.logo, ...(station.logoFrom === 'site' ? { faviconSource: 'broadcaster-site' } : {}) } : {}),
    ...(station.website ? { homepage: station.website } : {}),
    country: station.country,
    status: title && !OFF_AIR.test(title) ? 'icy-only' : 'stream-only',
  };
}

export function toYaml(entry, foundVia) {
  const [first, ...rest] = stringify([entry], { lineWidth: 0 }).trimEnd().split('\n');
  return [first, ...(foundVia ? [`  # Station intake, found via ${foundVia.replace(/\s+/g, ' ')}.`] : []), ...rest].join('\n') + '\n';
}

/** The same entry as the build writes it to public/stations.json. */
export function toPublished(e) {
  const row = {
    id: e.id, name: e.name, broadcaster: e.broadcaster, streamUrl: e.streamUrl, homepage: e.homepage, country: e.country,
    tags: e.tags, favicon: e.favicon, faviconSource: e.faviconSource, bitrate: e.bitrate, codec: e.codec, geo: e.geo, status: e.status,
  };
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
}

export function writeEntries(entries) {
  const yamlPath = join(ROOT, 'data/stations.yaml');
  const jsonPath = join(ROOT, 'public/stations.json');
  const yaml = readFileSync(yamlPath, 'utf8');
  const json = JSON.parse(readFileSync(jsonPath, 'utf8'));
  json.stations.push(...entries.map((e) => toPublished(e.entry)));
  writeFileSync(yamlPath, `${yaml.trimEnd()}\n${entries.map((e) => toYaml(e.entry, e.foundVia)).join('')}`);
  writeFileSync(jsonPath, `${JSON.stringify(json, null, 2)}\n`);
}
