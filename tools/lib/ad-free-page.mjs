/**
 * Static landing page /ad-free/: every channel whose `ads` label is `none`,
 * grouped by country. Rendered by tools/build-station-pages.mjs after
 * `vite build`; page shell, metadata and CSP come from genre-pages.mjs.
 *
 * The label rests on the broadcasters' own statements, not on measured audio
 * (docs/operations.md, "Advertising"), and the page says so. `ads: sponsors`
 * is left out.
 */
import { esc, shell } from './genre-pages.mjs';

/**
 * Healthy `ads: none` channels grouped by country: largest country first,
 * names in alphabetical order, same-name repeats within a country collapsed.
 */
export function selectAdFreeChannels(stations, { countryName, isStreamBad = () => false }) {
  const byCode = new Map();
  for (const s of stations) {
    if (s.ads !== 'none' || isStreamBad(s.id)) continue;
    const code = String(s.country ?? '').trim().toUpperCase();
    if (!byCode.has(code)) byCode.set(code, new Map());
    const names = byCode.get(code);
    const key = String(s.name ?? '').trim().toLowerCase();
    if (!names.has(key)) names.set(key, s);
  }
  const groups = [...byCode].map(([code, names]) => ({
    code,
    name: countryName(code) || 'Other',
    items: [...names.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
  }));
  groups.sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name, 'en'));
  return { groups, total: groups.reduce((n, g) => n + g.items.length, 0) };
}

// Dark values match the other landing pages; light follows the system setting.
const STYLE = `
      :root { color-scheme: dark light; --bg: #1a1a1a; --ink: #eee; --ink-2: #b8b8b8; --ink-3: #999; --line: #2a2a2a; --line-2: #3a3a3a; --link: #ffcc33; }
      @media (prefers-color-scheme: light) {
        :root { --bg: #f8f8f6; --ink: #0e0e0d; --ink-2: #3f3f3d; --ink-3: #666664; --line: #e4e4e1; --line-2: #c8c8c4; --link: #00702d; }
      }
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 2.5rem auto; padding: 0 1.25rem; background: var(--bg); color: var(--ink); line-height: 1.5; }
      h1 { font-size: 1.5rem; margin: 0 0 0.5rem; }
      h2 { font-size: 1.15rem; margin: 2rem 0 0.25rem; scroll-margin-top: 1rem; }
      p { margin: 0 0 1.25rem; color: var(--ink-2); }
      a { color: var(--link); text-decoration: none; }
      a:hover { text-decoration: underline; }
      ul { list-style: none; padding: 0; margin: 0; }
      li { padding: 0.65rem 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
      li a { font-weight: 500; }
      .meta { display: block; color: var(--ink-3); font-size: 0.85rem; margin-top: 0.15rem; }
      .count { color: var(--ink-3); font-size: 0.85rem; font-weight: 400; margin-left: 0.35rem; }
      .chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
      .chips li { padding: 0; border: 0; }
      .chips a { display: block; border: 1px solid var(--line-2); border-radius: 999px; padding: 0.35rem 0.8rem; }
      nav { margin-top: 1.75rem; font-size: 0.95rem; }
    `;

const anchor = (group) => (group.code ? group.code.toLowerCase() : 'other');

function channelLi(s) {
  const tags = (Array.isArray(s.tags) ? s.tags : []).slice(0, 3).join(', ');
  return `      <li>
        <a href="/station/${esc(s.id)}/">${esc(s.name)}</a>
        ${tags ? `<span class="meta">${esc(tags)}</span>` : ''}
      </li>`;
}

/** Render `/ad-free/` from selectAdFreeChannels(). */
export function renderAdFreePage({ groups, total }, { site }) {
  const path = '/ad-free/';
  const count = total.toLocaleString('en-US');
  const title = 'Radio Without Ads — Ad-Free Channels by Country | rrradio';
  const description = `${count} radio channels without advertising, by country. Based on the broadcasters’ own statements. Listen live in your browser or iPhone app.`;
  const channels = groups.flatMap((g) => g.items);
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Radio without ads',
    url: `${site}${path}`,
    description,
    isPartOf: { '@type': 'WebSite', name: 'rrradio', url: `${site}/` },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: channels.length,
      itemListElement: channels.map((s, i) => ({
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
      { '@type': 'ListItem', position: 2, name: 'Radio without ads', item: `${site}${path}` },
    ],
  };
  const chips = groups
    .map((g) => `      <li><a href="#${esc(anchor(g))}">${esc(g.name)}<span class="count">${g.items.length}</span></a></li>`)
    .join('\n');
  const sections = groups
    .map(
      (g) => `    <h2 id="${esc(anchor(g))}">${esc(g.name)}<span class="count">${g.items.length}</span></h2>
    <ul>
${g.items.map(channelLi).join('\n')}
    </ul>`,
    )
    .join('\n');
  const body = `    <h1>Radio without ads</h1>
    <p>${esc(count)} ad-free channels on <a href="/">rrradio.org</a>. Based on the broadcasters’ own statements, not on measured audio. The list is not complete.</p>
    <ul class="chips">
${chips}
    </ul>
${sections}
    <nav><a href="/genre/">Radio by genre</a> · <a href="/country/">Radio by country</a> · <a href="/recently-added/">Recently added</a> · <a href="/">Browse all stations</a> · <a href="/ios/">iPhone app</a></nav>`;
  return shell({ site, path, title, description, jsonld, breadcrumb, body, style: STYLE });
}
