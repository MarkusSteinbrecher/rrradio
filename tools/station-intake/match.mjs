/**
 * Pure helpers for station intake: name, domain and stream comparison
 * against the catalog, and the verdict for a checked station.
 *
 * A name match alone never counts as "already there": short names are
 * shared by unrelated stations (The Lake Radio in Copenhagen and The Lake
 * in the US), so it only raises a flag for the reviewer.
 */

/** Sites that host many stations: a shared domain says nothing there. */
const SHARED_DOMAINS = new Set([
  'linktr.ee', 'radiocult.fm', 'airtime.pro', 'mixcloud.com', 'soundcloud.com', 'instagram.com', 'facebook.com',
  'radio.co', 'zeno.fm', 'twitch.tv', 'youtube.com', 'bandcamp.com', 'live365.com', 'radio.garden', 'tunein.com',
  'myradiostream.com', 'wixsite.com', 'blogspot.com', 'google.com', 'cargo.site', 'radio.fm', 'laut.fm',
  'radioking.com', 'radio-browser.info', 'webflow.io', 'wordpress.com', 'github.io', 'hearthis.at', 'mixlr.com',
]);

export function normName(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\b(radio|fm|am|web|online|the|live|stream)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function domainOf(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
  const parts = host.split('.');
  const twoLevel = parts.length > 2 && ['co', 'com', 'org', 'net', 'ac'].includes(parts.at(-2));
  return parts.slice(twoLevel ? -3 : -2).join('.');
}

/** Own domain of a station, or '' when the site is a shared host. */
export function ownDomain(url) {
  const d = domainOf(url);
  return SHARED_DOMAINS.has(d) ? '' : d;
}

/** Stream address without scheme, query and quality suffix. */
export function streamKey(url) {
  return String(url ?? '')
    .replace(/^https?:\/\//i, '')
    .split(/[?#]/)[0]
    .replace(/(_[abc]|\/stream|\/listen|\/;?)$/i, '')
    .toLowerCase();
}

export function buildIndex(stations) {
  const index = { name: new Map(), domain: new Map(), stream: new Map() };
  const put = (map, key, s) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  };
  for (const s of stations) {
    put(index.name, normName(s.name), s);
    put(index.domain, ownDomain(s.homepage), s);
    put(index.stream, streamKey(s.streamUrl), s);
  }
  return index;
}

/** Catalog entries this station may be, strongest reason first. */
export function findMatches(index, station) {
  const found = new Map();
  const add = (list, why) => {
    for (const s of list ?? []) if (!found.has(s.id)) found.set(s.id, { id: s.id, name: s.name, country: s.country ?? '', why });
  };
  add(index.stream.get(streamKey(station.stream)), 'stream');
  add(index.domain.get(ownDomain(station.website)), 'site');
  const n = normName(station.name);
  if (n) add(index.name.get(n), 'name');
  return [...found.values()].slice(0, 5);
}

export const OFF_AIR = /^(airtime - )?off[ -]?(air|line)$|off air$|azuracast is live/i;

/** What the reviewer should see first about a station. */
export function verdict({ matches = [], stream, loudness, title = '' }) {
  if (matches.some((m) => m.why !== 'name')) return 'in-catalog';
  if (!stream) return 'no-stream';
  if (loudness == null) return 'no-stream';
  if (loudness < -40 || OFF_AIR.test(title.trim())) return 'off-air';
  return stream.startsWith('https://') ? 'ready' : 'http-only';
}

export function slugify(text) {
  return String(text)
    .replace(/ß/g, 'ss').replace(/ø/gi, 'o').replace(/ð/gi, 'd').replace(/ł/gi, 'l')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
}
