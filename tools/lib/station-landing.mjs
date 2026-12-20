/**
 * Visible landing section rendered into pre-rendered `/station/<id>/` pages
 * inside `.stage` (replaces the visually-hidden `.seo-prose` block on station
 * pages). Paints immediately from static HTML before the 21 MB catalog bundle
 * loads, giving both visitors from search and crawlers real visible facts:
 * breadcrumb trail, station name + logo, Play CTA, editorial profile copy,
 * stream details, genre/country hub links, and related stations.
 */

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function renderBreadcrumbs({ country, countryCode, hasCountryHub, primaryGenre, stationName }) {
  const parts = [`<a href="/">rrradio</a>`];
  if (hasCountryHub && country && countryCode) {
    parts.push(`<a href="/country/${esc(countryCode.toLowerCase())}/">${esc(country)}</a>`);
  }
  if (primaryGenre) {
    parts.push(`<a href="/genre/${esc(primaryGenre.id)}/">${esc(primaryGenre.label)}</a>`);
  }
  parts.push(`<span aria-current="page">${esc(stationName)}</span>`);
  return `      <nav class="station-landing__crumbs" aria-label="Breadcrumb">${parts.join('<span class="station-landing__sep" aria-hidden="true">›</span>')}</nav>`;
}

function renderGenreChips(tags, genreForTag) {
  if (!tags.length) return '';
  const items = tags
    .map((t) => {
      const g = genreForTag(t);
      return g
        ? `<a class="station-landing__chip" href="/genre/${esc(g.id)}/">${esc(t)}</a>`
        : `<span class="station-landing__chip station-landing__chip--plain">${esc(t)}</span>`;
    })
    .join('\n          ');
  return `      <div class="station-landing__chips" aria-label="Genres">\n          ${items}\n      </div>`;
}

function renderFactsCard(facts, { country, countryCode, hasCountryHub }) {
  if (!facts.length) return '';
  const rows = facts
    .map((f) => {
      let value;
      if (f.href) {
        value = `<a href="${esc(f.href)}" rel="noopener" target="_blank">${esc(f.text)} ↗</a>`;
      } else if (f.label === 'Country' && hasCountryHub && country && countryCode) {
        value = `<a href="/country/${esc(countryCode.toLowerCase())}/">${esc(f.text)}</a>`;
      } else {
        value = esc(f.text);
      }
      return `          <div class="station-landing__fact"><dt>${esc(f.label)}</dt><dd>${value}</dd></div>`;
    })
    .join('\n');
  return `      <section class="station-landing__card" aria-labelledby="station-facts-heading">
        <h2 class="station-landing__section-title" id="station-facts-heading">Station details</h2>
        <dl class="station-landing__facts">
${rows}
        </dl>
      </section>`;
}

function renderRelatedBlock(heading, items, headingId) {
  if (!items.length) return '';
  const lis = items
    .map(
      (o) =>
        `          <li><a class="station-landing__related-link" href="/station/${esc(o.id)}/">${esc(o.name)}</a></li>`,
    )
    .join('\n');
  return `      <section class="station-landing__related" aria-labelledby="${esc(headingId)}">
        <h2 class="station-landing__section-title" id="${esc(headingId)}">${esc(heading)}</h2>
        <ul class="station-landing__related-list">
${lis}
        </ul>
      </section>`;
}

/**
 * Render the visible `<article class="station-landing" id="station-landing">`
 * markup for a single station page.
 */
export function renderStationLanding(
  station,
  {
    country,
    countryCode,
    hasCountryHub = false,
    tags = [],
    genreForTag = () => undefined,
    primaryGenre = null,
    facts = [],
    logoSrc = null,
    profile = null,
    countryRelated = [],
    relatedTag = null,
    tagRelated = [],
  } = {},
) {
  const editorialDesc =
    typeof profile?.profile?.description === 'string' ? profile.profile.description.trim() : '';
  const editorialDistinctive =
    typeof profile?.profile?.distinctive === 'string' ? profile.profile.distinctive.trim() : '';

  const fallbackLead = `${station.name} is a live${tags.length ? ` ${tags.join(', ')}` : ''} radio station${country ? ` from ${country}` : ''}. Stream free in your browser or on the rrradio iPhone app — no ads, no signup, no tracking.`;
  const leadParagraphs = editorialDesc
    ? [editorialDesc, editorialDistinctive].filter(Boolean)
    : [fallbackLead];

  const subtitleParts = [country, tags.join(' · ')].filter(Boolean);
  const logoHtml = logoSrc
    ? `        <img class="station-landing__logo" src="${esc(logoSrc)}" alt="${esc(`${station.name} logo`)}" width="64" height="64" loading="eager" />`
    : '';

  const crumbsHtml = renderBreadcrumbs({
    country,
    countryCode,
    hasCountryHub,
    primaryGenre,
    stationName: station.name,
  });
  const chipsHtml = renderGenreChips(tags, genreForTag);
  const factsHtml = renderFactsCard(facts, { country, countryCode, hasCountryHub });
  const countryNav = country
    ? renderRelatedBlock(`More radio from ${country}`, countryRelated, 'station-related-country')
    : '';
  const tagNav = relatedTag
    ? renderRelatedBlock(`More ${relatedTag} stations`, tagRelated, 'station-related-genre')
    : '';

  return `<article class="station-landing" id="station-landing" data-station-id="${esc(station.id)}">
    <div class="station-landing__inner">
${crumbsHtml}
      <header class="station-landing__hero">
${logoHtml}
        <div class="station-landing__head">
          <h1 class="station-landing__title">${esc(station.name)}</h1>
          ${subtitleParts.length ? `<p class="station-landing__sub">${esc(subtitleParts.join(' · '))}</p>` : ''}
        </div>
      </header>
      <div class="station-landing__actions">
        <button type="button" class="station-landing__play" id="station-landing-play" data-station-id="${esc(station.id)}">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a.75.75 0 0 0 1.16.63l12-7.5a.75.75 0 0 0 0-1.27l-12-7.5A.75.75 0 0 0 7 4.5z"/></svg>
          <span class="station-landing__play-label">Play ${esc(station.name)}</span>
        </button>
        <button type="button" class="station-landing__browse" id="station-landing-browse">Browse all stations</button>
      </div>
      <div class="station-landing__copy">
${leadParagraphs.map((p) => `        <p>${esc(p)}</p>`).join('\n')}
      </div>
${chipsHtml}
${factsHtml}
      <p class="station-landing__staff">
        <button type="button" class="station-landing__staff-link" id="station-landing-contact" data-station-id="${esc(station.id)}" data-station-name="${esc(station.name)}">Is this your station?</button>
      </p>
${countryNav}
${tagNav}
      <nav class="station-landing__foot" aria-label="Explore rrradio">
        <a href="/">Browse all stations</a>
        <a href="/genre/">Radio by genre</a>
        <a href="/country/">Radio by country</a>
        <a href="/ios/">iPhone &amp; Apple Watch app</a>
      </nav>
    </div>
  </article>`;
}
