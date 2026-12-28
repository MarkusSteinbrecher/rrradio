/**
 * Static evergreen SEO landing page for Christmas & German Weihnachtsradio
 * stations: /christmas/. Rendered by tools/build-station-pages.mjs after
 * `vite build`.
 *
 * Mirrors tools/lib/genre-pages.mjs and tools/lib/country-pages.mjs:
 * standalone, visible HTML with strict per-page CSP hashes, CollectionPage +
 * ItemList + BreadcrumbList JSON-LD, hand-picked seasonal favorites (with
 * editorial blurbs from highlights.json when available), a dedicated German
 * Weihnachtsradio section, and top international Christmas stations.
 */
import { withCsp } from './genre-pages.mjs';
import { isOpaqueStationId } from './seo-tiering.mjs';

export const CHRISTMAS_GERMAN_LIMIT = 25;
export const CHRISTMAS_WORLD_LIMIT = 45;

const CHRISTMAS_RE = /\b(christmas|xmas|x-mas|weihnacht\w*|noel|noël|julmusik)\b/i;
const GERMAN_CHRISTMAS_RE = /weihnacht/i;
const DACH_COUNTRIES = new Set(['DE', 'AT', 'CH']);

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const STATUS_RANK = { working: 0, 'icy-only': 1, 'stream-only': 2 };

function stationSearchText(s) {
  const tags = Array.isArray(s.tags) ? s.tags.join(' ') : String(s.tags ?? '');
  return `${s.name ?? ''} ${tags}`;
}

/** True when a station's name or tags clearly mark it as a Christmas station. */
export function isChristmasStation(s) {
  if (!s) return false;
  return CHRISTMAS_RE.test(stationSearchText(s));
}

/** True when a Christmas station targets German-speaking listeners (DACH or
 *  explicitly labelled Weihnacht*). */
export function isGermanChristmasStation(s) {
  if (!isChristmasStation(s)) return false;
  const cc = String(s.country ?? '').trim().toUpperCase();
  return DACH_COUNTRIES.has(cc) || GERMAN_CHRISTMAS_RE.test(stationSearchText(s));
}

/** Prefer clean human-readable names over noisy Radio Browser prefixes like
 *  `__THE CHRISTMAS CHANNEL__` or `- 0 N - Christmas`. */
function hasNoisyName(name) {
  const n = String(name ?? '').trim();
  return /^[_-]/.test(n) || /__/.test(n);
}

function rankChristmas(s, highlightedIds) {
  const hi = highlightedIds.has(s.id) ? 0 : 1;
  const curated = s.featured ? 0 : (STATUS_RANK[s.status] ?? 2) < 2 ? 1 : 2;
  const opaque = isOpaqueStationId(s.id) ? 1 : 0;
  const noisy = hasNoisyName(s.name) ? 1 : 0;
  const logo = s.favicon ? 0 : 1;
  const bitrate = Number.isFinite(Number(s.bitrate)) && Number(s.bitrate) > 0 ? Number(s.bitrate) : 0;
  return { hi, curated, opaque, noisy, logo, bitrate };
}

/**
 * Select and partition healthy Christmas stations into:
 *   - `all`: every unique healthy Christmas station (ranked)
 *   - `curated`: highlighted Christmas picks (with optional blurb/badge)
 *   - `german`: top German / DACH Weihnachtsradio stations (not already in curated)
 *   - `world`: top international Christmas stations (not already in curated or german)
 */
export function selectChristmasStations(
  stations,
  { isStreamBad = () => false, highlights = [] } = {},
) {
  const highlightById = new Map();
  for (const h of highlights) {
    const id = h?.stationId ?? h?.station;
    if (id) highlightById.set(id, h);
  }
  const highlightedIds = new Set(highlightById.keys());

  const candidates = [];
  stations.forEach((s, i) => {
    if (!isChristmasStation(s) || isStreamBad(s.id)) return;
    candidates.push({ s, r: rankChristmas(s, highlightedIds), i });
  });

  candidates.sort(
    (a, b) =>
      a.r.hi - b.r.hi ||
      a.r.curated - b.r.curated ||
      a.r.opaque - b.r.opaque ||
      a.r.noisy - b.r.noisy ||
      a.r.logo - b.r.logo ||
      b.r.bitrate - a.r.bitrate ||
      a.i - b.i,
  );

  const seen = new Set();
  const all = [];
  for (const { s } of candidates) {
    const key = `${String(s.country ?? '').trim().toUpperCase()}|${String(s.name ?? '').trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    all.push(s);
  }

  const curated = [];
  const usedIds = new Set();
  for (const h of highlights) {
    const id = h?.stationId ?? h?.station;
    const s = all.find((x) => x.id === id);
    if (!s || usedIds.has(s.id)) continue;
    usedIds.add(s.id);
    curated.push({
      station: s,
      badge: typeof h.badge?.label === 'string' ? h.badge.label : '',
      blurb: typeof h.blurb === 'string' ? h.blurb : '',
    });
  }

  const german = [];
  for (const s of all) {
    if (usedIds.has(s.id) || !isGermanChristmasStation(s)) continue;
    usedIds.add(s.id);
    german.push(s);
    if (german.length >= CHRISTMAS_GERMAN_LIMIT) break;
  }

  const world = [];
  for (const s of all) {
    if (usedIds.has(s.id)) continue;
    usedIds.add(s.id);
    world.push(s);
    if (world.length >= CHRISTMAS_WORLD_LIMIT) break;
  }

  return { all, curated, german, world };
}

const STYLE = `
      :root { color-scheme: dark; }
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 2.5rem auto; padding: 0 1.25rem; background: #1a1a1a; color: #eee; line-height: 1.5; }
      h1 { font-size: 1.6rem; margin: 0 0 0.5rem; }
      h2 { font-size: 1.15rem; margin: 2rem 0 0.5rem; color: #fff; }
      p { margin: 0 0 1.25rem; color: #b8b8b8; }
      a { color: #ffcc33; text-decoration: none; }
      a:hover { text-decoration: underline; }
      .actions { display: flex; flex-wrap: wrap; gap: 0.65rem; margin: 0 0 1.75rem; }
      .open { display: inline-block; padding: 0.55rem 1rem; border: 1px solid #ffcc33; border-radius: 999px; font-weight: 600; }
      .jump { display: inline-block; padding: 0.55rem 1rem; border: 1px solid #3a3a3a; border-radius: 999px; color: #d8d8d8; }
      .picks { display: grid; gap: 0.75rem; list-style: none; padding: 0; margin: 0 0 1rem; }
      .pick { padding: 0.9rem 1rem; border: 1px solid #2e2e2e; border-radius: 10px; background: #212121; }
      .pick-head { display: flex; align-items: baseline; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
      .pick-title { font-weight: 600; font-size: 1.02rem; }
      .pick-badge { font-size: 0.72rem; letter-spacing: 0.08em; text-transform: uppercase; color: #ffcc33; }
      .pick-blurb { margin: 0.35rem 0 0.5rem; font-size: 0.92rem; color: #c4c4c4; }
      .pick-foot { font-size: 0.85rem; color: #8c8c8c; display: flex; gap: 0.85rem; flex-wrap: wrap; }
      ul.stations { list-style: none; padding: 0; margin: 0; }
      ul.stations li { padding: 0.65rem 0; border-bottom: 1px solid #2a2a2a; display: flex; align-items: baseline; justify-content: space-between; gap: 0.75rem; }
      .st-main { min-width: 0; }
      .st-main a { font-weight: 500; }
      .meta { display: block; color: #888; font-size: 0.85rem; margin-top: 0.15rem; }
      .play-link { flex-shrink: 0; font-size: 0.82rem; color: #bbb; border: 1px solid #333; border-radius: 999px; padding: 0.2rem 0.65rem; }
      .play-link:hover { color: #ffcc33; border-color: #ffcc33; text-decoration: none; }
      nav { margin-top: 2rem; padding-top: 1.25rem; border-top: 1px solid #2a2a2a; font-size: 0.95rem; }
    `;

function formatMeta(s, countryName) {
  const country = countryName(s.country) || '';
  const tags = (Array.isArray(s.tags) ? s.tags : []).slice(0, 3).join(', ');
  const quality = [
    typeof s.codec === 'string' ? s.codec.trim().toUpperCase() : '',
    Number.isFinite(Number(s.bitrate)) && Number(s.bitrate) > 0
      ? `${Math.round(Number(s.bitrate))} kbps`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return [country, tags, quality].filter(Boolean).join(' · ');
}

function stationRow(s, countryName) {
  const meta = formatMeta(s, countryName);
  return `      <li>
        <div class="st-main">
          <a href="/station/${esc(s.id)}/">${esc(s.name)}</a>
          ${meta ? `<span class="meta">${esc(meta)}</span>` : ''}
        </div>
        <a class="play-link" href="/?play=${encodeURIComponent(s.id)}">Play →</a>
      </li>`;
}

function curatedCard({ station: s, badge, blurb }, countryName) {
  const meta = formatMeta(s, countryName);
  return `      <li class="pick">
        <div class="pick-head">
          <a class="pick-title" href="/station/${esc(s.id)}/">${esc(s.name)}</a>
          ${badge ? `<span class="pick-badge">${esc(badge)}</span>` : ''}
        </div>
        ${blurb ? `<p class="pick-blurb">${esc(blurb)}</p>` : ''}
        <div class="pick-foot">
          ${meta ? `<span>${esc(meta)}</span>` : ''}
          <a href="/?play=${encodeURIComponent(s.id)}">Play live now →</a>
        </div>
      </li>`;
}

/** Render the standalone `/christmas/` evergreen landing page. */
export function renderChristmasPage({ all, curated, german, world }, { site, countryName }) {
  const path = '/christmas/';
  const url = `${site}${path}`;
  const total = all.length;
  const title = 'Christmas Radio Stations Live Free — Ad-Free Online | rrradio';
  const description = `Listen to ${total.toLocaleString('en-US')} live Christmas and Weihnachtsradio stations online — free, ad-free, instant play in your browser or iPhone app. No signup, no tracking.`;

  const listedStations = [...curated.map((c) => c.station), ...german, ...world];
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Christmas radio stations',
    url,
    description,
    isPartOf: { '@type': 'WebSite', name: 'rrradio', url: `${site}/` },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: listedStations.length,
      itemListElement: listedStations.map((s, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: `${site}/station/${s.id}/`,
        name: s.name,
      })),
    },
  };
  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'rrradio', item: `${site}/` },
      { '@type': 'ListItem', position: 2, name: 'Christmas radio', item: url },
    ],
  };

  const curatedSection = curated.length
    ? `    <h2>Hand-picked Christmas favorites</h2>
    <ul class="picks">
${curated.map((c) => curatedCard(c, countryName)).join('\n')}
    </ul>\n`
    : '';

  const germanSection = german.length
    ? `    <h2 id="weihnachtsradio">Weihnachtsradio — German Christmas stations</h2>
    <p>Weihnachtsradio kostenlos und werbefrei direkt im Browser hören — ohne Anmeldung, ohne App-Zwang. Beliebte deutsche Weihnachtssender von Pop bis Klassik.</p>
    <ul class="stations">
${german.map((s) => stationRow(s, countryName)).join('\n')}
    </ul>\n`
    : '';

  const worldSection = world.length
    ? `    <h2>More Christmas radio stations worldwide</h2>
    <ul class="stations">
${world.map((s) => stationRow(s, countryName)).join('\n')}
    </ul>\n`
    : '';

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
    <script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>
    <script type="application/ld+json">${JSON.stringify(breadcrumb).replace(/</g, '\\u003c')}</script>
    <style>${STYLE}</style>
  </head>
  <body>
    <h1>Christmas radio stations — listen live free</h1>
    <p>Stream ${esc(total.toLocaleString('en-US'))} live Christmas and holiday radio stations on <a href="/">rrradio.org</a> — free, ad-free, and signup-free in your browser or <a href="/ios/">iPhone app</a>. From classic carols and orchestral concerts to Christmas lounge, rock, and German Weihnachtsradio.</p>
    <div class="actions">
      <a class="open" href="/?q=christmas">Open Christmas radio in the player →</a>
      ${german.length ? '<a class="jump" href="#weihnachtsradio">Weihnachtsradio (DE) ↓</a>' : ''}
    </div>
${curatedSection}${germanSection}${worldSection}    <nav><a href="/genre/">Radio by genre</a> · <a href="/country/">Radio by country</a> · <a href="/ad-free/">Radio without ads</a> · <a href="/recently-added/">Recently added</a> · <a href="/">Browse all stations</a> · <a href="/ios/">iPhone app</a></nav>
  </body>
</html>
`);
}
