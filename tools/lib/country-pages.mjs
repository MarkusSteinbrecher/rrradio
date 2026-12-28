/**
 * Static SEO landing pages per country: /country/<cc>/ plus a /country/
 * index. Rendered by tools/build-station-pages.mjs after `vite build`.
 *
 * Mirrors tools/lib/genre-pages.mjs: standalone, visible HTML pages with
 * strict per-page CSP hashes, CollectionPage + BreadcrumbList JSON-LD,
 * ranked healthy stations (curated/working/logo first, same-name repeats
 * collapsed), and an "Open in player" link (`/?country=<CC>`, handled in
 * src/main.ts).
 */
import { withCsp } from './genre-pages.mjs';

export const COUNTRY_PAGE_LIMIT = 60;
/** Minimum distinct healthy stations required for a dedicated /country/<cc>/
 *  hub page, so 1-station countries do not create thin indexable pages. */
export const COUNTRY_MIN_STATIONS = 5;

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const STATUS_RANK = { working: 0, 'icy-only': 1, 'stream-only': 2 };

function rank(s) {
  if (s.featured) return 0;
  const status = STATUS_RANK[s.status] ?? 2;
  if (status < 2) return 1 + status;
  return s.favicon ? 3 : 4;
}

const isIsoCountry = (code) => typeof code === 'string' && /^[A-Za-z]{2}$/.test(code.trim());

/**
 * All healthy stations of one ISO country code, ranked curated-first with
 * same-name repeats collapsed.
 */
export function countryStations(stations, code, isStreamBad = () => false) {
  const target = String(code ?? '').trim().toUpperCase();
  if (!isIsoCountry(target)) return [];
  const candidates = [];
  stations.forEach((s, i) => {
    if (!s.country || String(s.country).trim().toUpperCase() !== target) return;
    if (isStreamBad(s.id)) return;
    candidates.push({ s, r: rank(s), i });
  });
  candidates.sort((a, b) => a.r - b.r || a.i - b.i);

  const seen = new Set();
  const out = [];
  for (const { s } of candidates) {
    const key = String(s.name ?? '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

/**
 * Countries qualifying for /country/<cc>/ hub pages, sorted by station count
 * descending (then code ascending).
 */
export function buildCountryEntries(
  stations,
  { countryName, isStreamBad = () => false, minStations = COUNTRY_MIN_STATIONS },
) {
  const byCode = new Map();
  stations.forEach((s, i) => {
    if (!isIsoCountry(s.country) || isStreamBad(s.id)) return;
    const code = s.country.trim().toUpperCase();
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code).push({ s, r: rank(s), i });
  });

  const entries = [];
  for (const [code, list] of byCode) {
    list.sort((a, b) => a.r - b.r || a.i - b.i);
    const seen = new Set();
    const items = [];
    for (const { s } of list) {
      const key = String(s.name ?? '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(s);
    }
    if (items.length < minStations) continue;
    const name = countryName(code) || code;
    entries.push({ code, slug: code.toLowerCase(), name, total: items.length, items });
  }
  entries.sort((a, b) => b.total - a.total || a.code.localeCompare(b.code));
  return entries;
}

const STYLE = `
      :root { color-scheme: dark; }
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 2.5rem auto; padding: 0 1.25rem; background: #1a1a1a; color: #eee; line-height: 1.5; }
      h1 { font-size: 1.5rem; margin: 0 0 0.5rem; }
      p { margin: 0 0 1.25rem; color: #b8b8b8; }
      a { color: #ffcc33; text-decoration: none; }
      a:hover { text-decoration: underline; }
      ul { list-style: none; padding: 0; margin: 0; }
      li { padding: 0.65rem 0; border-bottom: 1px solid #2a2a2a; }
      li a { font-weight: 500; }
      .meta { display: block; color: #888; font-size: 0.85rem; margin-top: 0.15rem; }
      .open { display: inline-block; margin: 0 0 1.5rem; padding: 0.55rem 1rem; border: 1px solid #ffcc33; border-radius: 999px; font-weight: 600; }
      .chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
      .chips li { border: 1px solid #333; border-radius: 999px; padding: 0.35rem 0.8rem; }
      .chips .meta { display: inline; margin-left: 0.35rem; }
      nav { margin-top: 1.75rem; font-size: 0.95rem; }
    `;

function jsonLdScript(obj) {
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
}

function shell({ site, path, title, description, jsonldBlocks, body }) {
  const url = `${site}${path}`;
  const scripts = jsonldBlocks.map((b) => `    ${jsonLdScript(b)}`).join('\n');
  return withCsp(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <!--CSP-->
    <meta name="referrer" content="strict-origin-when-cross-origin" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <link rel="canonical" href="${url}" />
    <meta name="robots" content="index, follow" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="rrradio" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${site}/og-image.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(title)}" />
    <meta name="twitter:description" content="${esc(description)}" />
    <meta name="twitter:image" content="${site}/og-image.png" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
${scripts}
    <style>${STYLE}</style>
  </head>
  <body>
${body}
  </body>
</html>
`);
}

function stationLi(s) {
  const tags = (Array.isArray(s.tags) ? s.tags : []).slice(0, 3).join(', ');
  const quality = [
    typeof s.codec === 'string' ? s.codec.trim().toUpperCase() : '',
    Number.isFinite(Number(s.bitrate)) && Number(s.bitrate) > 0 ? `${Math.round(Number(s.bitrate))} kbps` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const meta = [tags, quality].filter(Boolean).join(' · ');
  return `      <li>
        <a href="/station/${esc(s.id)}/">${esc(s.name)}</a>
        ${meta ? `<span class="meta">${esc(meta)}</span>` : ''}
      </li>`;
}

/** One /country/<cc>/ page. */
export function renderCountryPage(entry, { site }) {
  const path = `/country/${entry.slug}/`;
  const shown = entry.items.slice(0, COUNTRY_PAGE_LIMIT);
  const title = `Listen to ${entry.name} Radio Stations Live Free | rrradio`;
  const description = `Stream ${entry.total.toLocaleString('en-US')} live radio stations from ${entry.name} online — free in your browser or iPhone app, with no ads, no signup, and no tracking.`;
  const collectionLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `${entry.name} radio stations`,
    url: `${site}${path}`,
    description,
    isPartOf: { '@type': 'WebSite', name: 'rrradio', url: `${site}/` },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: shown.length,
      itemListElement: shown.map((s, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: `${site}/station/${s.id}/`,
        name: s.name,
      })),
    },
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'rrradio', item: `${site}/` },
      { '@type': 'ListItem', position: 2, name: 'Radio by country', item: `${site}/country/` },
      { '@type': 'ListItem', position: 3, name: entry.name, item: `${site}${path}` },
    ],
  };
  const body = `    <h1>${esc(entry.name)} radio stations</h1>
    <p>${esc(entry.total.toLocaleString('en-US'))} live radio stations from ${esc(entry.name)} on <a href="/">rrradio.org</a> — free, ad-free, and signup-free in your browser or <a href="/ios/">iPhone app</a>. Curated stations with live track info come first.</p>
    <a class="open" href="/?country=${esc(entry.code)}">Open ${esc(entry.name)} in the player →</a>
    <ul>
${shown.map(stationLi).join('\n')}
    </ul>
    <nav><a href="/country/">All countries</a> · <a href="/genre/">Radio by genre</a> · <a href="/ad-free/">Radio without ads</a> · <a href="/christmas/">Christmas radio</a> · <a href="/">Browse all stations</a> · <a href="/ios/">iPhone app</a></nav>`;
  return shell({ site, path, title, description, jsonldBlocks: [collectionLd, breadcrumbLd], body });
}

/** The /country/ index: every qualifying country with a station count. */
export function renderCountryIndex(entries, { site }) {
  const title = 'Internet Radio by Country — Listen Live Free | rrradio';
  const description =
    'Browse free live internet radio stations by country — United States, Germany, United Kingdom, France, Switzerland, and 100+ more. No ads, no signup.';
  const collectionLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Internet radio by country',
    url: `${site}/country/`,
    description,
    isPartOf: { '@type': 'WebSite', name: 'rrradio', url: `${site}/` },
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'rrradio', item: `${site}/` },
      { '@type': 'ListItem', position: 2, name: 'Radio by country', item: `${site}/country/` },
    ],
  };
  const lis = entries
    .map(
      (entry) =>
        `      <li><a href="/country/${esc(entry.slug)}/">${esc(entry.name)}</a><span class="meta">${esc(entry.total.toLocaleString('en-US'))}</span></li>`,
    )
    .join('\n');
  const body = `    <h1>Internet radio by country</h1>
    <p>Pick a country to listen to its live radio stations on <a href="/">rrradio.org</a> — free, ad-free, and signup-free in your browser or <a href="/ios/">iPhone app</a>.</p>
    <ul class="chips">
${lis}
    </ul>
    <nav><a href="/genre/">Radio by genre</a> · <a href="/ad-free/">Radio without ads</a> · <a href="/christmas/">Christmas radio</a> · <a href="/">← Back to all stations</a></nav>`;
  return shell({ site, path: '/country/', title, description, jsonldBlocks: [collectionLd, breadcrumbLd], body });
}
