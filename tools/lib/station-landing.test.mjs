import { describe, expect, it } from 'vitest';
import { renderStationLanding } from './station-landing.mjs';

describe('renderStationLanding', () => {
  it('renders visible H1, breadcrumbs, play CTA, facts, editorial copy, and related links', () => {
    const html = renderStationLanding(
      { id: 'builtin-grrif', name: 'Grrif' },
      {
        country: 'Switzerland',
        countryCode: 'CH',
        hasCountryHub: true,
        tags: ['rock', 'indie'],
        genreForTag: (t) => (t === 'rock' ? { id: 'rock', label: 'Rock' } : undefined),
        primaryGenre: { id: 'rock', label: 'Rock' },
        facts: [
          { label: 'Country', text: 'Switzerland' },
          { label: 'Stream quality', text: 'AAC · 128 kbps' },
          { label: 'Official website', text: 'grrif.ch', href: 'https://www.grrif.ch/' },
        ],
        logoSrc: '/stations/grrif.png?v=1',
        profile: {
          profile: {
            description: 'Independent Swiss rock and alternative station.',
            distinctive: 'No ads, curated music.',
          },
        },
        countryRelated: [{ id: 'builtin-srf-1', name: 'SRF 1' }],
        relatedTag: 'rock',
        tagRelated: [{ id: 'de-rock-antenne', name: 'Rock Antenne' }],
      },
    );

    expect(html).toContain('id="station-landing"');
    expect(html).not.toContain('seo-prose');
    expect(html).not.toMatch(/<article[^>]*aria-hidden/);
    expect(html).toContain('<h1 class="station-landing__title">Grrif</h1>');
    expect(html).toContain('id="station-landing-play"');
    expect(html).toContain('id="station-landing-contact" data-station-id="builtin-grrif" data-station-name="Grrif"');
    expect(html).toContain('href="/country/ch/"');
    expect(html).toContain('href="/genre/rock/"');
    expect(html).toContain('Independent Swiss rock and alternative station.');
    expect(html).toContain('No ads, curated music.');
    expect(html).toContain('AAC · 128 kbps');
    expect(html).toContain('href="https://www.grrif.ch/"');
    expect(html).toContain('href="/station/builtin-srf-1/"');
    expect(html).toContain('href="/station/de-rock-antenne/"');
    expect(html).toContain('href="/ios/"');
  });

  it('escapes HTML in station names and profile text', () => {
    const html = renderStationLanding(
      { id: 'x', name: '<img src=x onerror=alert(1)>' },
      {
        country: 'Germany',
        countryCode: 'DE',
        profile: { profile: { description: '</script><b>bad</b>' } },
      },
    );
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('</script><b>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
