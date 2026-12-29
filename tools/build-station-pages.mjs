/**
 * Pre-render per-station landing pages for SEO.
 *
 * Reads dist/index.html (the home page produced by `vite build`) plus
 * dist/stations.json and writes one dist/station/<id>/index.html per
 * curated station, with unique <title> / <meta description> /
 * <link rel="canonical"> / og:* / twitter:* / JSON-LD, plus a
 * visually-hidden <h1> + paragraph for crawlers (with a "Station details"
 * list — stream quality, now-playing / schedule availability from
 * station-capabilities.json, official-website link; see
 * tools/lib/station-page-facts.mjs), plus a
 * `window.__STATION_ID__` boot hint that the SPA reads to auto-load
 * that station on page load.
 *
 * Also rewrites dist/sitemap.xml with every station URL so Search
 * Console can pick them all up.
 *
 * Markers in index.html have the shape:
 *
 *   <!-- #seo:title -->
 *   <title>...</title>
 *   <!-- /#seo:title -->
 *
 * The replaceBlock() helper rewrites everything between matching
 * comment markers (markers themselves are preserved so the next
 * build can run idempotently).
 *
 * Usage: `npm run build` runs this after vite.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  GENRES,
  GENRE_PAGE_LIMIT,
  genreForTag,
  genreStations,
  renderGenreIndex,
  renderGenrePage,
  withCsp,
} from './lib/genre-pages.mjs';
import {
  buildCountryEntries,
  renderCountryIndex,
  renderCountryPage,
} from './lib/country-pages.mjs';
import { renderAdFreePage, selectAdFreeChannels } from './lib/ad-free-page.mjs';
import { isProbeBlockedHost } from './lib/health-policy.mjs';
import {
  renderChristmasPage,
  selectChristmasStations,
} from './lib/christmas-page.mjs';
import {
  buildStationBreadcrumbJsonLd,
  buildStationDescription,
  buildStationListenAction,
  buildStationTitle,
  renderSitemapIndex,
  renderUrlset,
  selectIndexableStations,
} from './lib/seo-tiering.mjs';
import { renderStationLanding } from './lib/station-landing.mjs';
import { logoUrl, stationFacts } from './lib/station-page-facts.mjs';

const DIST = 'dist';
const SITE = 'https://rrradio.org';
// App Store id of the iOS app (apps.apple.com/app/rrradio-org/id<this>),
// used for the Smart App Banner on station pages. index.html carries the
// same number for the home page.
const IOS_APP_ID = '6767256355';

// ─── 1. Inputs ──────────────────────────────────────────────────────
if (!existsSync(`${DIST}/index.html`)) {
  console.error(`build-station-pages: ${DIST}/index.html not found — run \`vite build\` first.`);
  process.exit(1);
}
const template = readFileSync(`${DIST}/index.html`, 'utf8');
const catalog = JSON.parse(readFileSync(`${DIST}/stations.json`, 'utf8'));
const stations = (catalog.stations ?? []).filter((s) => s.id && s.name && s.streamUrl);

// `reviewedAt` lives in station-curation.json (not stations.json — see
// build-catalog.mjs, which deliberately keeps editorial metadata out
// of the public catalog). Read it separately and join on station id.
let reviewedAtById = new Map();
try {
  const curation = JSON.parse(readFileSync(`${DIST}/station-curation.json`, 'utf8'));
  for (const row of curation?.stations ?? []) {
    if (row.id && row.reviewedAt) reviewedAtById.set(row.id, row.reviewedAt);
  }
} catch {
  // Non-fatal: recently-added section just renders empty when the
  // curation file is missing (e.g. fresh checkout, dist not built yet).
}

// Per-station metadata capabilities (metadataStrategy, hasSchedule, …),
// which `npm run build` derives from the catalog just before this script.
// Drives the now-playing / schedule rows in the station facts. Fatal when
// it does not match the catalog: a stale copy once told visitors that 13,500
// stations publish no titles.
const capabilitiesById = new Map(
  JSON.parse(readFileSync(`${DIST}/station-capabilities.json`, 'utf8')).stations.map((row) => [row.id, row]),
);
const staleCapabilities = stations.filter((s) => capabilitiesById.get(s.id)?.status !== s.status);
if (staleCapabilities.length > 0) {
  console.error(
    `build-station-pages: ${DIST}/station-capabilities.json does not match the catalog for ` +
      `${staleCapabilities.length} station(s), e.g. ${staleCapabilities[0].id} — run \`npm run build\`.`,
  );
  process.exit(1);
}

// Streams whose in-stream titles a browser can read; see
// tools/check-web-titles.mjs. Streams not listed get the app wording.
const webTitleStreams = new Set(JSON.parse(readFileSync('data/web-title-streams.json', 'utf8')).streams);

// Human-authored editorial profiles (data/station-profiles/*.yaml compiled to
// station-profiles.json). Enriches meta descriptions & station prose when present.
const profilesById = new Map();
try {
  const profiles = JSON.parse(readFileSync(`${DIST}/station-profiles.json`, 'utf8'));
  for (const row of profiles?.profiles ?? []) {
    if (row.id && !profilesById.has(row.id)) profilesById.set(row.id, row);
    const catalogId = row.identifiers?.catalogId;
    if (catalogId && !profilesById.has(catalogId)) profilesById.set(catalogId, row);
  }
} catch {
  // Non-fatal: fresh checkout without station-profiles.json skips editorial copy.
}

// Station health record: stream-bad stations are excluded from hub pages,
// related-station links, and the indexed sitemap tier.
let healthStations = {};
try {
  healthStations = JSON.parse(readFileSync(`${DIST}/station-health.json`, 'utf8')).stations ?? {};
} catch {
  // Non-fatal: missing record keeps all stations eligible.
}
// Some hosts (SomaFM) answer the probe with 403 but play for listeners; that
// verdict does not count.
const probeBlockedIds = new Set(stations.filter((s) => isProbeBlockedHost(s.streamUrl)).map((s) => s.id));
const isStreamBad = (id) => {
  const stream = healthStations[id]?.stream;
  return stream?.v === 'bad' && !(stream.d === 'HTTP 403' && probeBlockedIds.has(id));
};

// Editorial highlights (public/highlights.json → dist/highlights.json):
// highlighted stations (including windowed seasonal picks) earn indexable
// status and supply curated blurbs on the /christmas/ hub page.
let highlightsList = [];
try {
  const rawHighlights = JSON.parse(readFileSync(`${DIST}/highlights.json`, 'utf8'));
  highlightsList = Array.isArray(rawHighlights?.highlights) ? rawHighlights.highlights : [];
} catch {
  // Non-fatal: fresh checkout without highlights.json skips curated blurbs.
}
const highlightedIds = new Set(
  highlightsList.map((h) => h?.stationId ?? h?.station).filter(Boolean),
);

// ─── 2. Helpers ─────────────────────────────────────────────────────
const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const escapeAttr = escapeHtml;

/** Replace everything between `<!-- #seo:NAME -->` and `<!-- /#seo:NAME -->`
 *  with `inner`. Markers are preserved. */
function replaceBlock(html, name, inner) {
  const re = new RegExp(
    `(<!--\\s*#seo:${name}\\s*-->)([\\s\\S]*?)(<!--\\s*/#seo:${name}\\s*-->)`,
    'g',
  );
  if (!re.test(html)) {
    console.warn(`build-station-pages: marker #seo:${name} not found in template`);
    return html;
  }
  return html.replace(
    new RegExp(`(<!--\\s*#seo:${name}\\s*-->)([\\s\\S]*?)(<!--\\s*/#seo:${name}\\s*-->)`, 'g'),
    `$1\n${inner}\n$3`,
  );
}

let countryDisplay;
try {
  countryDisplay = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  countryDisplay = null;
}
function countryName(code) {
  if (!code) return undefined;
  const c = String(code).toUpperCase();
  try {
    const n = countryDisplay?.of(c);
    return n && n !== c ? n : c;
  } catch {
    return c;
  }
}

/** Truncate to ~155 chars on a word boundary so meta-description
 *  doesn't get cut mid-word in SERPs. */
function clip(s, max = 155) {
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max - 30 ? cut.slice(0, lastSpace) : cut).trim() + '…';
}

function normalizeTags(tags) {
  if (tags === null || tags === undefined) return [];
  const source = Array.isArray(tags) ? tags : [tags];
  return source
    .flatMap((t) => String(t).split(/[,;]/))
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function pickTags(s) {
  const tags = normalizeTags(s.tags);
  // Prefer the first 3 short, descriptive tags; drop noise like "uk".
  return tags.slice(0, 3);
}

// ─── 2b. Hubs, tiering & cross-link indexes ────────────────────────
// Compute genre + country hubs first so station pages know:
//   - which countries have a /country/<cc>/ hub page (for links + breadcrumbs)
//   - which stations belong in the indexed sitemap tier (`indexableIds`)
//   - which canonical URL duplicate station variants point to (`canonicalById`)
const genreHubs = [];
for (const genre of GENRES) {
  const items = genreStations(stations, genre, isStreamBad);
  if (items.length === 0) continue;
  genreHubs.push({ genre, total: items.length, items });
}
genreHubs.sort((a, b) => b.total - a.total || a.genre.id.localeCompare(b.genre.id));

const countryEntries = buildCountryEntries(stations, { countryName, isStreamBad });
const countryHubCodes = new Set(countryEntries.map((e) => e.code));

// Recently added (sorted by reviewedAt desc from station-curation.json).
const recentlyAdded = stations
  .filter((s) => !isStreamBad(s.id))
  .map((s) => ({ ...s, _reviewedAt: reviewedAtById.get(s.id) }))
  .filter((s) => s._reviewedAt)
  .sort((a, b) => String(b._reviewedAt).localeCompare(String(a._reviewedAt)));
const RECENT_HOME_LIMIT = 12;
const RECENT_PAGE_LIMIT = 30;

// Stations highlighted on /genre/<id>/ (top 60), /country/<cc>/ (top 20), or
// /christmas/ earn indexable status alongside all curated / profiled /
// highlighted / recently-added stations, keeping the indexed footprint tight
// and 100% hub-linked.
const christmasHub = selectChristmasStations(stations, {
  isStreamBad,
  highlights: highlightsList,
});

const COUNTRY_INDEX_TOP_N = 20;
const hubStationIds = new Set();
for (const { items } of genreHubs) {
  for (const s of items.slice(0, GENRE_PAGE_LIMIT)) hubStationIds.add(s.id);
}
for (const entry of countryEntries) {
  for (const s of entry.items.slice(0, COUNTRY_INDEX_TOP_N)) hubStationIds.add(s.id);
}
for (const c of christmasHub.curated) hubStationIds.add(c.station.id);
for (const s of christmasHub.german) hubStationIds.add(s.id);
for (const s of christmasHub.world) hubStationIds.add(s.id);

const { indexableIds, canonicalById } = selectIndexableStations(stations, {
  isStreamBad,
  profileIds: new Set(profilesById.keys()),
  highlightedIds,
  hubStationIds,
  recentlyAddedIds: new Set(recentlyAdded.slice(0, RECENT_PAGE_LIMIT).map((s) => s.id)),
});

// Cross-link indexes: prefer healthy, indexable stations so related links
// reinforce indexed pages instead of linking to stream-bad or duplicate stubs.
const RELATED_MAX = 8;
const byCountry = new Map();
const byTag = new Map();
const relatedPool = [
  ...stations.filter((s) => indexableIds.has(s.id)),
  ...stations.filter((s) => !indexableIds.has(s.id) && !isStreamBad(s.id) && canonicalById.get(s.id) === s.id),
];
for (const s of relatedPool) {
  if (s.country) {
    const c = String(s.country).toUpperCase();
    if (!byCountry.has(c)) byCountry.set(c, []);
    byCountry.get(c).push(s);
  }
  for (const t of normalizeTags(s.tags)) {
    const tag = String(t).trim().toLowerCase();
    if (!tag) continue;
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(s);
  }
}

function relatedByCountry(s) {
  if (!s.country) return [];
  const c = String(s.country).toUpperCase();
  return (byCountry.get(c) ?? [])
    .filter((o) => o.id !== s.id)
    .slice(0, RELATED_MAX);
}

function relatedByTag(s, exclude) {
  // Walk the picked tags in priority order; first match wins. Skips
  // stations already in the country list so the two blocks present
  // distinct alternatives instead of overlapping rosters.
  const tags = pickTags(s);
  if (!tags.length) return { tag: null, items: [] };
  const seen = new Set([s.id, ...exclude]);
  for (const tag of tags) {
    const items = [];
    for (const o of byTag.get(tag) ?? []) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      items.push(o);
      if (items.length >= RELATED_MAX) break;
    }
    if (items.length) return { tag, items };
  }
  return { tag: null, items: [] };
}

function renderRecentlyAddedNav(items) {
  if (!items.length) return '';
  const lis = items
    .map(
      (o) =>
        `        <li><a href="/station/${escapeAttr(o.id)}/">${escapeHtml(o.name)}</a></li>`,
    )
    .join('\n');
  return `      <nav>
        <h2>Recently added stations</h2>
        <ul>
${lis}
          <li><a href="/recently-added/">See all recently added →</a></li>
          <li><a href="/genre/">Browse radio by genre →</a></li>
          <li><a href="/country/">Browse radio by country →</a></li>
          <li><a href="/ad-free/">Radio without ads →</a></li>
          <li><a href="/christmas/">Christmas radio stations →</a></li>
        </ul>
      </nav>`;
}

function renderRecentlyAddedPage(items) {
  const today = new Date().toISOString().slice(0, 10);
  const liHtml = items
    .map((s) => {
      const tags = pickTags(s);
      const country = countryName(s.country) || s.country || '';
      const metaParts = [];
      if (country) metaParts.push(country);
      if (tags.length) metaParts.push(tags.slice(0, 3).join(', '));
      const meta = metaParts.join(' · ');
      return `      <li>
        <a href="/station/${escapeAttr(s.id)}/">${escapeHtml(s.name)}</a>
        ${meta ? `<span class="meta">${escapeHtml(meta)}</span>` : ''}
      </li>`;
    })
    .join('\n');

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Recently added stations',
    url: `${SITE}/recently-added/`,
    description:
      'The newest live internet radio stations added to rrradio.org — stream free in your browser or iPhone app with no ads or signup.',
    isPartOf: { '@type': 'WebSite', name: 'rrradio', url: `${SITE}/` },
    dateModified: today,
  };
  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'rrradio', item: `${SITE}/` },
      { '@type': 'ListItem', position: 2, name: 'Recently added stations', item: `${SITE}/recently-added/` },
    ],
  };

  return withCsp(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <!--CSP-->
    <meta name="referrer" content="strict-origin-when-cross-origin" />
    <title>Recently Added Internet Radio Stations — Listen Live Free | rrradio</title>
    <meta name="description" content="The newest live internet radio stations added to rrradio.org — stream free in your browser or iPhone app with no ads, no signup, and no tracking." />
    <link rel="canonical" href="${SITE}/recently-added/" />
    <meta name="robots" content="index, follow" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="rrradio" />
    <meta property="og:title" content="Recently Added Internet Radio Stations — Listen Live Free | rrradio" />
    <meta property="og:description" content="The newest live internet radio stations added to rrradio.org." />
    <meta property="og:url" content="${SITE}/recently-added/" />
    <meta property="og:image" content="${SITE}/og-image.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="Recently Added Internet Radio Stations — Listen Live Free | rrradio" />
    <meta name="twitter:image" content="${SITE}/og-image.png" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>
    <script type="application/ld+json">${JSON.stringify(breadcrumb).replace(/</g, '\\u003c')}</script>
    <style>
      :root { color-scheme: dark; }
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 2.5rem auto; padding: 0 1.25rem; background: #1a1a1a; color: #eee; line-height: 1.5; }
      h1 { font-size: 1.5rem; margin: 0 0 0.5rem; }
      p { margin: 0 0 1.5rem; color: #b8b8b8; }
      a { color: #ffcc33; text-decoration: none; }
      a:hover { text-decoration: underline; }
      ul { list-style: none; padding: 0; margin: 0; }
      li { padding: 0.65rem 0; border-bottom: 1px solid #2a2a2a; }
      li a { font-weight: 500; }
      .meta { display: block; color: #888; font-size: 0.85rem; margin-top: 0.15rem; }
      nav { margin-top: 1.75rem; font-size: 0.95rem; }
    </style>
  </head>
  <body>
    <h1>Recently added stations</h1>
    <p>The newest live internet radio stations on <a href="/">rrradio.org</a> — free, ad-free, and signup-free in your browser or <a href="/ios/">iPhone app</a>.</p>
    <ul>
${liHtml}
    </ul>
    <nav><a href="/genre/">Radio by genre</a> · <a href="/country/">Radio by country</a> · <a href="/ad-free/">Radio without ads</a> · <a href="/christmas/">Christmas radio</a> · <a href="/">← Back to all stations</a></nav>
  </body>
</html>
`);
}

// ─── 3. Per-station templates ──────────────────────────────────────
function renderStationPage(s) {
  const canonicalId = canonicalById.get(s.id) ?? s.id;
  const canonicalUrl = `${SITE}/station/${canonicalId}/`;
  const url = `${SITE}/station/${s.id}/`;
  const isIndexed = indexableIds.has(s.id);
  const tags = pickTags(s);
  const countryCode = s.country ? String(s.country).trim().toUpperCase() : '';
  const country = countryName(countryCode);
  const hasCountryHub = Boolean(countryCode && countryHubCodes.has(countryCode));
  const profile = profilesById.get(s.id);
  const title = buildStationTitle(s, { country, tags });
  const description = buildStationDescription(s, { country, tags, profile });

  const ogImage = `${SITE}/og-image.png`;

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'RadioStation',
    name: s.name,
    url: canonicalUrl,
    description,
    image: ogImage,
    isAccessibleForFree: true,
    inLanguage: 'en',
  };
  if (tags.length) jsonld.genre = tags;
  if (country) jsonld.areaServed = { '@type': 'Country', name: country };
  const facts = stationFacts(s, capabilitiesById.get(s.id), country, webTitleStreams.has(s.streamUrl));
  const home = facts.find((f) => f.href);
  if (home) jsonld.sameAs = home.href;
  const logo = logoUrl(s, SITE);
  if (logo) jsonld.logo = logo;
  // Play deep link + stream URL, so a fetch-only agent can start the
  // station without running the app (#964).
  const listen = buildStationListenAction(s, { site: SITE });
  if (listen) jsonld.potentialAction = listen;

  const primaryGenre = tags.map((t) => genreForTag(t)).find(Boolean) ?? null;
  const breadcrumbLd = buildStationBreadcrumbJsonLd(s, {
    site: SITE,
    country,
    countryCode,
    hasCountryHub,
    primaryGenre,
  });

  const countryRelated = relatedByCountry(s);
  const { tag: relatedTag, items: tagRelated } = relatedByTag(
    s,
    new Set(countryRelated.map((o) => o.id)),
  );
  // Relative path for local catalog favicons (so preview + prod both work),
  // absolute https URL for remote favicons, or null for non-https schemes.
  const logoSrc = (() => {
    if (typeof s.favicon !== 'string' || !s.favicon.trim()) return null;
    const f = s.favicon.trim();
    if (/^https:\/\//i.test(f)) return f;
    if (/^[a-z][a-z0-9+.-]*:/i.test(f)) return null;
    return `/${f.replace(/^\/+/, '')}`;
  })();

  const landingHtml = renderStationLanding(s, {
    country,
    countryCode,
    hasCountryHub,
    tags,
    genreForTag,
    primaryGenre,
    facts,
    logoSrc,
    profile,
    countryRelated,
    relatedTag,
    tagRelated,
  });

  let html = template;
  html = replaceBlock(html, 'title', `    <title>${escapeHtml(title)}</title>`);
  html = replaceBlock(
    html,
    'description',
    `    <meta name="description" content="${escapeAttr(description)}" />`,
  );
  html = replaceBlock(html, 'canonical', `    <link rel="canonical" href="${canonicalUrl}" />`);
  html = replaceBlock(
    html,
    'robots',
    `    <meta name="robots" content="${isIndexed ? 'index, follow' : 'noindex, follow'}" />`,
  );
  // Smart App Banner: `app-argument` is handed to the installed app when
  // the banner's "Open" is tapped. It is the same `/?play=<id>` link the
  // app already opens as a Universal Link, so the banner opens this station.
  html = replaceBlock(
    html,
    'appbanner',
    `    <meta name="apple-itunes-app" content="app-id=${IOS_APP_ID}, app-argument=${escapeAttr(
      `${SITE}/?play=${encodeURIComponent(s.id)}`,
    )}" />`,
  );
  html = replaceBlock(
    html,
    'og',
    [
      `    <meta property="og:type" content="website" />`,
      `    <meta property="og:site_name" content="rrradio" />`,
      `    <meta property="og:title" content="${escapeAttr(title)}" />`,
      `    <meta property="og:description" content="${escapeAttr(description)}" />`,
      `    <meta property="og:url" content="${url}" />`,
      `    <meta property="og:image" content="${ogImage}" />`,
      `    <meta property="og:image:width" content="1200" />`,
      `    <meta property="og:image:height" content="630" />`,
      `    <meta property="og:image:alt" content="${escapeAttr(`${s.name} on rrradio.org`)}" />`,
    ].join('\n'),
  );
  html = replaceBlock(
    html,
    'twitter',
    [
      `    <meta name="twitter:card" content="summary_large_image" />`,
      `    <meta name="twitter:title" content="${escapeAttr(title)}" />`,
      `    <meta name="twitter:description" content="${escapeAttr(description)}" />`,
      `    <meta name="twitter:image" content="${ogImage}" />`,
      `    <meta name="twitter:image:alt" content="${escapeAttr(`${s.name} on rrradio.org`)}" />`,
    ].join('\n'),
  );
  html = replaceBlock(
    html,
    'jsonld',
    [
      `    <script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>`,
      `    <script type="application/ld+json">${JSON.stringify(breadcrumbLd).replace(/</g, '\\u003c')}</script>`,
    ].join('\n'),
  );
  html = replaceBlock(
    html,
    'bootstation',
    `    <script>window.__STATION_ID__=${JSON.stringify(s.id)};</script>`,
  );
  // Visible station details live inside `.stage` (`#seo:station-landing`),
  // so clear the hidden `#seo:prose` block and homepage footer to avoid
  // duplicate H1 / hidden text / redundant nav.
  html = replaceBlock(html, 'prose', '');
  html = replaceBlock(html, 'home-footer', '');
  html = replaceBlock(html, 'station-landing', `        ${landingHtml}`);
  // Recently-added is homepage-only; clear it on station pages so the
  // station page doesn't duplicate the homepage's "Recently added" nav.
  html = replaceBlock(html, 'recently-added', '');

  // The home page has the favicon, GoatCounter snippet, and Vite's
  // hashed bundle references at root-relative paths (e.g. /assets/...).
  // Those still work on /station/<id>/ because every <link>/<script>
  // src starts with `/`. No path rewrites needed.
  return html;
}

/** `/ad-free/`: the app's page with its own head and the channel list in
 *  `#content`, which the app replaces once the catalog has loaded. */
function renderAdFreeHtml(channels) {
  const { url, title, description, jsonld, html: list } = renderAdFreePage(channels, { site: SITE });
  const image = `${SITE}/og-image.png`;
  const blocks = {
    title: `    <title>${escapeHtml(title)}</title>`,
    description: `    <meta name="description" content="${escapeAttr(description)}" />`,
    canonical: `    <link rel="canonical" href="${url}" />`,
    robots: `    <meta name="robots" content="index, follow" />`,
    og: [
      `    <meta property="og:type" content="website" />`,
      `    <meta property="og:site_name" content="rrradio" />`,
      `    <meta property="og:title" content="${escapeAttr(title)}" />`,
      `    <meta property="og:description" content="${escapeAttr(description)}" />`,
      `    <meta property="og:url" content="${url}" />`,
      `    <meta property="og:image" content="${image}" />`,
      `    <meta property="og:image:width" content="1200" />`,
      `    <meta property="og:image:height" content="630" />`,
    ].join('\n'),
    twitter: [
      `    <meta name="twitter:card" content="summary_large_image" />`,
      `    <meta name="twitter:title" content="${escapeAttr(title)}" />`,
      `    <meta name="twitter:description" content="${escapeAttr(description)}" />`,
      `    <meta name="twitter:image" content="${image}" />`,
    ].join('\n'),
    jsonld: jsonld
      .map((b) => `    <script type="application/ld+json">${JSON.stringify(b).replace(/</g, '\\u003c')}</script>`)
      .join('\n'),
    prose: '',
    'recently-added': '',
    'home-footer': list,
  };
  return Object.entries(blocks).reduce((html, [name, inner]) => replaceBlock(html, name, inner), template);
}

// ─── 3a. CSP hashing ───────────────────────────────────────────────
//
// Audit #75 follow-up: replace `script-src 'unsafe-inline'` with a
// per-page list of `'sha256-<hash>'` entries — one per inline
// <script> the page actually carries. The home + station pages each
// have two JSON-LD blocks (WebSite + WebApplication) and the station
// pages have an extra inline boot script that pins the
// `window.__STATION_ID__`. The hashes vary per page, so we compute
// them after the SEO blocks have been written.
//
// Strategy: find every `<script>...</script>` block (no `src` attr),
// SHA-256 the body, and inject the resulting source-list directive
// into the meta-CSP, dropping `'unsafe-inline'`. Robust against any
// future addition of an inline <script> as long as it's part of the
// static page HTML (dynamic scripts created at runtime are still
// covered by `script-src 'self'`).
function hashInline(body) {
  return 'sha256-' + createHash('sha256').update(body, 'utf8').digest('base64');
}

function applyCspHashes(html) {
  // Collect every inline <script> body (skip ones with src=).
  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  const hashes = new Set();
  let m;
  // Scan with HTML comments removed: the CSP rationale comment in
  // index.html mentions `<script type="application/ld+json">` in prose,
  // which otherwise pairs with the first real `</script>` and gives the
  // first JSON-LD block a hash over the wrong body.
  const scannable = html.replace(/<!--[\s\S]*?-->/g, '');
  while ((m = scriptRe.exec(scannable)) !== null) {
    hashes.add(hashInline(m[1]));
  }
  // No inline scripts on this page? Still rewrite to drop
  // `'unsafe-inline'` — no hashes needed.
  const hashSrc = [...hashes].map((h) => `'${h}'`).join(' ');

  return html.replace(
    /(<meta[^>]*http-equiv="Content-Security-Policy"[^>]*content=")([^"]+)(")/i,
    (_full, lead, content, tail) => {
      const next = content.replace(
        /script-src\s+([^;]+);/,
        (_dir, sources) => {
          const cleaned = sources
            .replace(/'unsafe-inline'/g, '')
            .replace(/\s+/g, ' ')
            .trim();
          return `script-src ${cleaned}${hashSrc ? ' ' + hashSrc : ''};`;
        },
      );
      return `${lead}${next}${tail}`;
    },
  );
}

// ─── 4. Emit pages ──────────────────────────────────────────────────
let written = 0;
for (const s of stations) {
  const dir = join(DIST, 'station', s.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), applyCspHashes(renderStationPage(s)), 'utf8');
  written += 1;
}

// Rewrite the home page too — fill the recently-added nav and run the
// same CSP hash sweep. It has the two JSON-LD blocks but no bootstation
// script (the SPA infers from the URL on station pages only). After
// this rewrite, neither the home nor the station pages carry
// `'unsafe-inline'` in their script-src.
const homepageHtml = replaceBlock(
  template,
  'recently-added',
  renderRecentlyAddedNav(recentlyAdded.slice(0, RECENT_HOME_LIMIT)),
);
writeFileSync(`${DIST}/index.html`, applyCspHashes(homepageHtml), 'utf8');

// The /ios landing page is emitted by Vite (multi-page input), so it
// skips the rewrite loop above. Run the same CSP hash sweep on it so its
// inline JSON-LD SEO block ships without 'unsafe-inline', matching the
// home + station pages.
const iosPath = join(DIST, 'ios', 'index.html');
if (existsSync(iosPath)) {
  writeFileSync(iosPath, applyCspHashes(readFileSync(iosPath, 'utf8')), 'utf8');
}

// Dedicated recently-added landing page. Standalone HTML, no SPA shell
// — Google can land users straight here from search and the page is
// instantly useful + indexable on its own.
const recentlyAddedDir = join(DIST, 'recently-added');
mkdirSync(recentlyAddedDir, { recursive: true });
writeFileSync(
  join(recentlyAddedDir, 'index.html'),
  renderRecentlyAddedPage(recentlyAdded.slice(0, RECENT_PAGE_LIMIT)),
  'utf8',
);

// ─── 4b. Genre landing pages (#61) ──────────────────────────────────
for (const { genre, items, total } of genreHubs) {
  const dir = join(DIST, 'genre', genre.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    renderGenrePage(genre, items, { site: SITE, countryName, total }),
    'utf8',
  );
}
mkdirSync(join(DIST, 'genre'), { recursive: true });
writeFileSync(join(DIST, 'genre', 'index.html'), renderGenreIndex(genreHubs, { site: SITE }), 'utf8');

// ─── 4c. Country landing pages (rrradio-ios#167) ────────────────────
for (const entry of countryEntries) {
  const dir = join(DIST, 'country', entry.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), renderCountryPage(entry, { site: SITE }), 'utf8');
}
mkdirSync(join(DIST, 'country'), { recursive: true });
writeFileSync(join(DIST, 'country', 'index.html'), renderCountryIndex(countryEntries, { site: SITE }), 'utf8');

// ─── 4d. Evergreen Christmas & Weihnachtsradio landing page ───────────
const hasChristmasHub = christmasHub.all.length > 0;
if (hasChristmasHub) {
  const christmasDir = join(DIST, 'christmas');
  mkdirSync(christmasDir, { recursive: true });
  writeFileSync(
    join(christmasDir, 'index.html'),
    renderChristmasPage(christmasHub, { site: SITE, countryName }),
    'utf8',
  );
}

// ─── 4e. Ad-free channels (`ads: none`) ─────────────────────────────
// Its stations are not added to `hubStationIds`: the page lists long-tail
// channels too, and more thin station pages in the index hurt the site (#963).
const adFree = selectAdFreeChannels(stations, { countryName, isStreamBad });
mkdirSync(join(DIST, 'ad-free'), { recursive: true });
writeFileSync(join(DIST, 'ad-free', 'index.html'), applyCspHashes(renderAdFreeHtml(adFree)), 'utf8');

// ─── 5. Tiered Sitemaps (sitemapindex + core + stations) ────────────
const today = new Date().toISOString().slice(0, 10);
const coreEntries = [
  { loc: `${SITE}/`, lastmod: today, changefreq: 'weekly', priority: '1.0' },
  { loc: `${SITE}/ios/`, lastmod: today, changefreq: 'monthly', priority: '0.9' },
  ...(hasChristmasHub
    ? [{ loc: `${SITE}/christmas/`, lastmod: today, changefreq: 'weekly', priority: '0.9' }]
    : []),
  { loc: `${SITE}/genre/`, lastmod: today, changefreq: 'weekly', priority: '0.9' },
  ...genreHubs.map(({ genre }) => ({
    loc: `${SITE}/genre/${genre.id}/`,
    lastmod: today,
    changefreq: 'weekly',
    priority: '0.8',
  })),
  { loc: `${SITE}/country/`, lastmod: today, changefreq: 'weekly', priority: '0.9' },
  ...countryEntries.map((entry) => ({
    loc: `${SITE}/country/${entry.slug}/`,
    lastmod: today,
    changefreq: 'weekly',
    priority: '0.8',
  })),
  { loc: `${SITE}/ad-free/`, lastmod: today, changefreq: 'weekly', priority: '0.9' },
  { loc: `${SITE}/recently-added/`, lastmod: today, changefreq: 'daily', priority: '0.7' },
  { loc: `${SITE}/dashboard`, lastmod: today, changefreq: 'daily', priority: '0.6' },
];
const stationSitemapEntries = stations
  .filter((s) => indexableIds.has(s.id))
  .map((s) => ({
    loc: `${SITE}/station/${s.id}/`,
    lastmod: today,
    changefreq: 'weekly',
    priority: '0.7',
  }));

writeFileSync(join(DIST, 'sitemap-core.xml'), renderUrlset(coreEntries), 'utf8');
writeFileSync(join(DIST, 'sitemap-stations.xml'), renderUrlset(stationSitemapEntries), 'utf8');
writeFileSync(
  join(DIST, 'sitemap.xml'),
  renderSitemapIndex([
    { loc: `${SITE}/sitemap-core.xml`, lastmod: today },
    { loc: `${SITE}/sitemap-stations.xml`, lastmod: today },
  ]),
  'utf8',
);

console.log(
  `build-station-pages: wrote ${written} station page(s) (${indexableIds.size} indexed), ${genreHubs.length} genre page(s), ${countryEntries.length} country page(s), ${adFree.total} ad-free channel(s) + sitemap index (core=${coreEntries.length}, stations=${stationSitemapEntries.length})`,
);
