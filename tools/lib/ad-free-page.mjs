/**
 * Static landing page /ad-free/: every channel whose `ads` label is `none`,
 * grouped by country. tools/build-station-pages.mjs puts it into the app's own
 * page, inside `#content`; once the catalog has loaded the app shows the same
 * channels as station cards (src/ad-free.ts reads the ids from the list).
 *
 * The label rests on the broadcasters' own statements, not on measured audio
 * (docs/operations.md, "Advertising"), and the page says so. `ads: sponsors`
 * is left out.
 */
import { esc } from './genre-pages.mjs';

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

function channelLi(s) {
  const tags = (Array.isArray(s.tags) ? s.tags : []).slice(0, 3).join(', ');
  return `              <li data-station-id="${esc(s.id)}"><a href="/station/${esc(s.id)}/">${esc(s.name)}</a>${tags ? ` <span>${esc(tags)}</span>` : ''}</li>`;
}

/** Metadata, JSON-LD and list markup of `/ad-free/`. */
export function renderAdFreePage({ groups, total }, { site }) {
  const url = `${site}/ad-free/`;
  const title = 'Radio Without Ads — Ad-Free Channels by Country | rrradio';
  const description = `${total.toLocaleString('en-US')} radio channels without advertising. Based on the broadcasters’ own statements. Listen live in your browser or iPhone app.`;
  const channels = groups.flatMap((g) => g.items);
  const jsonld = [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Radio without ads',
      url,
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
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'rrradio', item: `${site}/` },
        { '@type': 'ListItem', position: 2, name: 'Radio without ads', item: url },
      ],
    },
  ];
  const sections = groups
    .map(
      (g) => `            <h2>${esc(g.name)}</h2>
            <ul>
${g.items.map(channelLi).join('\n')}
            </ul>`,
    )
    .join('\n');
  const html = `          <section class="ad-free" id="ad-free">
            <div class="ad-free__intro">
              <h1>Radio without ads</h1>
              <p>Based on the broadcasters’ own statements, not on measured audio. The list is not complete.</p>
            </div>
${sections}
            <p><a href="/genre/">Radio by genre</a> · <a href="/country/">Radio by country</a> · <a href="/recently-added/">Recently added</a> · <a href="/">Browse all stations</a> · <a href="/ios/">iPhone app</a></p>
          </section>`;
  return { url, title, description, jsonld, html };
}
