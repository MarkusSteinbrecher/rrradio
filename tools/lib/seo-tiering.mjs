/**
 * Pure SEO tiering, canonical deduplication, metadata copy, breadcrumb
 * JSON-LD, and sitemap-index helpers for tools/build-station-pages.mjs.
 *
 * Addresses the Google Search Console findings tracked in rrradio-ios#167:
 * - Only healthy, non-duplicate, non-opaque high-signal station pages are
 *   marked `index, follow` and listed in `sitemap-stations.xml`.
 * - Long-tail / broken-stream / opaque-hash / duplicate station pages still
 *   render playable `/station/<id>/` pages, but carry `noindex, follow` (and
 *   duplicates canonicalize to their highest-ranked primary station).
 * - `sitemap.xml` is emitted as a `<sitemapindex>` separating high-value hubs
 *   (`sitemap-core.xml`) from curated/top station pages (`sitemap-stations.xml`).
 */

const STATUS_RANK = { working: 0, 'icy-only': 1, 'stream-only': 2 };

export function stationRank(s) {
  if (s.featured) return 0;
  const status = STATUS_RANK[s.status] ?? 2;
  if (status < 2) return 1 + status;
  return s.favicon ? 3 : 4;
}

/**
 * Auto-generated bare/hashed slugs that come from non-Latin transliteration
 * fallbacks (`eg-station`, `cy-station`, `cn-station-2e4e4cab`) or duplicate
 * collision suffixes (`de-antenne-bayern-relax-81494039`). Excluded from the
 * indexed tier unless explicitly curated/profiled.
 */
export function isOpaqueStationId(id) {
  if (typeof id !== 'string') return true;
  return /^[a-z]{2}-station(-[0-9a-f]{8})?$/i.test(id) || /-[0-9a-f]{8}$/i.test(id);
}

/**
 * Truncate text on a word boundary so SERP titles / descriptions don't clip
 * mid-word.
 */
export function clipText(s, max = 155) {
  if (!s || s.length <= max) return s ?? '';
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max - 30 ? cut.slice(0, lastSpace) : cut).trim() + '…';
}

function dedupeKey(s) {
  const cc = String(s.country ?? '').trim().toUpperCase();
  const name = String(s.name ?? '').trim().toLowerCase();
  return name ? `${cc}|${name}` : '';
}

/**
 * Determine which stations are canonical vs same-country/same-name duplicates,
 * and which stations belong in the indexed sitemap tier.
 *
 * A station is indexed (`index, follow` + in `sitemap-stations.xml`) iff:
 * 1. Its stream is not marked `bad` in station-health.json.
 * 2. It is the canonical (highest-ranked) copy for its (country, name) key.
 * 3. It is either:
 *    - explicitly curated/rich (`featured`, `working`, `icy-only`, or in
 *      `profileIds` / `recentlyAddedIds`), OR
 *    - featured on a `/genre/<id>/` or `/country/<cc>/` hub (`hubStationIds`)
 *      AND does not have an opaque auto-hashed slug.
 */
export function selectIndexableStations(
  stations,
  {
    isStreamBad = () => false,
    profileIds = new Set(),
    highlightedIds = new Set(),
    hubStationIds = new Set(),
    recentlyAddedIds = new Set(),
  } = {},
) {
  // Rank all stations so the best copy of any (country, name) pair wins
  // canonical ownership; prefer healthy over stream-bad, profiled/curated over
  // uncurated, and clean slugs over opaque ones.
  const ranked = stations.map((s, index) => ({
    s,
    index,
    bad: isStreamBad(s.id) ? 1 : 0,
    prof: profileIds.has(s.id) ? 0 : 1,
    rank: stationRank(s),
    opaque: isOpaqueStationId(s.id) ? 1 : 0,
  }));
  ranked.sort(
    (a, b) =>
      a.bad - b.bad ||
      a.prof - b.prof ||
      a.rank - b.rank ||
      a.opaque - b.opaque ||
      a.index - b.index,
  );

  const canonicalByKey = new Map();
  const canonicalById = new Map();
  for (const { s } of ranked) {
    const key = dedupeKey(s);
    if (!key) {
      canonicalById.set(s.id, s.id);
      continue;
    }
    const existing = canonicalByKey.get(key);
    if (existing) {
      canonicalById.set(s.id, existing);
    } else {
      canonicalByKey.set(key, s.id);
      canonicalById.set(s.id, s.id);
    }
  }

  const indexableIds = new Set();
  for (const s of stations) {
    if (isStreamBad(s.id)) continue;
    if (canonicalById.get(s.id) !== s.id) continue;
    const isCurated =
      Boolean(s.featured) ||
      s.status === 'working' ||
      s.status === 'icy-only' ||
      profileIds.has(s.id) ||
      highlightedIds.has(s.id) ||
      recentlyAddedIds.has(s.id);
    if (isCurated) {
      indexableIds.add(s.id);
      continue;
    }
    if (hubStationIds.has(s.id) && !isOpaqueStationId(s.id)) {
      indexableIds.add(s.id);
    }
  }

  return { indexableIds, canonicalById };
}

/**
 * Intent-driven SERP title for a station page. Front-loads the station name
 * and "Listen Live Free", adding a short genre or country qualifier when it
 * fits comfortably in Google's ~60-65 char display width.
 */
export function buildStationTitle(s, { country, tags = [] } = {}) {
  const base = `Listen to ${s.name} Live Free`;
  const qualifier = tags[0]
    ? `${tags[0].charAt(0).toUpperCase()}${tags[0].slice(1)} Radio`
    : country
      ? `${country} Radio`
      : 'Online Radio';
  const withQualifier = `${base} — ${qualifier} | rrradio`;
  if (withQualifier.length <= 68) return withQualifier;
  return `${base} | rrradio`;
}

/**
 * Intent-driven meta description for a station page. Uses human-authored
 * profile copy when available, otherwise concise station facts + value prop.
 */
export function buildStationDescription(s, { country, tags = [], profile } = {}) {
  const editorial =
    typeof profile?.profile?.description === 'string'
      ? profile.profile.description.trim()
      : '';
  if (editorial) {
    return clipText(`${editorial} Listen live free on rrradio — no ads, no signup.`, 158);
  }
  const tagPhrase = tags.length ? ` (${tags.slice(0, 3).join(', ')})` : '';
  const countryPhrase = country ? ` from ${country}` : '';
  return clipText(
    `Stream ${s.name} live online${countryPhrase}${tagPhrase}. Free in your browser or iPhone app — instant playback, no ads, no signup, no tracking.`,
    158,
  );
}

/**
 * BreadcrumbList JSON-LD for a station page:
 * Home → Country (when a country hub exists) → Genre (when matched) → Station.
 */
export function buildStationBreadcrumbJsonLd(
  s,
  { site, country, countryCode, hasCountryHub = false, primaryGenre = null },
) {
  const items = [{ '@type': 'ListItem', position: 1, name: 'rrradio', item: `${site}/` }];
  if (hasCountryHub && country && countryCode) {
    items.push({
      '@type': 'ListItem',
      position: items.length + 1,
      name: country,
      item: `${site}/country/${String(countryCode).toLowerCase()}/`,
    });
  }
  if (primaryGenre) {
    items.push({
      '@type': 'ListItem',
      position: items.length + 1,
      name: primaryGenre.label,
      item: `${site}/genre/${primaryGenre.id}/`,
    });
  }
  items.push({
    '@type': 'ListItem',
    position: items.length + 1,
    name: s.name,
    item: `${site}/station/${s.id}/`,
  });
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items,
  };
}

/** Catalog `codec` → MIME type for `AudioObject.encodingFormat`. Unknown
 *  or video-ish codecs return null and the property is left out. */
export function streamMimeType(codec, streamUrl = '') {
  if (/\.m3u8(\?|#|$)/i.test(String(streamUrl))) return 'application/vnd.apple.mpegurl';
  switch (String(codec ?? '').trim().toUpperCase()) {
    case 'MP3':
      return 'audio/mpeg';
    case 'AAC':
    case 'AAC+':
      return 'audio/aac';
    case 'OGG':
      return 'audio/ogg';
    case 'FLAC':
      return 'audio/flac';
    case 'HLS':
      return 'application/vnd.apple.mpegurl';
    default:
      return null;
  }
}

/**
 * `potentialAction` for a station page's RadioStation JSON-LD (#964): a
 * schema.org ListenAction whose `target` is the play deep link
 * (`/?play=<id>` — the app starts the station) and whose `object` is the
 * live stream as an AudioObject (`contentUrl`).
 *
 * RadioStation is a LocalBusiness, so it has no `audio` / `contentUrl`
 * property of its own; `contentUrl` belongs to MediaObject, and
 * `Action.object` takes any Thing. Returns null without an id or stream.
 */
export function buildStationListenAction(s, { site }) {
  if (!s?.id || typeof s.streamUrl !== 'string' || !/^https?:\/\//i.test(s.streamUrl)) return null;
  const stream = {
    '@type': 'AudioObject',
    name: `${s.name} live stream`,
    contentUrl: s.streamUrl,
  };
  const mime = streamMimeType(s.codec, s.streamUrl);
  if (mime) stream.encodingFormat = mime;
  const kbps = Number(s.bitrate);
  if (Number.isFinite(kbps) && kbps > 0) stream.bitrate = `${kbps} kbps`;
  return {
    '@type': 'ListenAction',
    target: {
      '@type': 'EntryPoint',
      urlTemplate: `${site}/?play=${encodeURIComponent(s.id)}`,
      actionPlatform: [
        'https://schema.org/DesktopWebPlatform',
        'https://schema.org/MobileWebPlatform',
      ],
    },
    object: stream,
  };
}

const escapeXml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** Render a standard <urlset> sitemap XML string. */
export function renderUrlset(entries) {
  const rows = entries.map(
    ({ loc, lastmod, changefreq, priority }) =>
      `  <url><loc>${escapeXml(loc)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}${changefreq ? `<changefreq>${escapeXml(changefreq)}</changefreq>` : ''}${priority ? `<priority>${escapeXml(priority)}</priority>` : ''}</url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows.join('\n')}
</urlset>
`;
}

/** Render a <sitemapindex> XML string pointing to child sitemaps. */
export function renderSitemapIndex(sitemaps) {
  const rows = sitemaps.map(
    ({ loc, lastmod }) =>
      `  <sitemap><loc>${escapeXml(loc)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}</sitemap>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows.join('\n')}
</sitemapindex>
`;
}
