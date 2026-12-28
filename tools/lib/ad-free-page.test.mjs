import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { renderAdFreePage, selectAdFreeChannels } from './ad-free-page.mjs';

const NAMES = { CH: 'Switzerland', DE: 'Germany', GB: 'United Kingdom' };
const countryName = (c) => NAMES[c];
const st = (id, name, country, extra = {}) => ({ id, name, country, ads: 'none', ...extra });

describe('selectAdFreeChannels', () => {
  it('keeps only healthy `ads: none` channels', () => {
    const { groups, total } = selectAdFreeChannels(
      [
        st('a', 'A', 'DE'),
        st('sponsored', 'B', 'DE', { ads: 'sponsors' }),
        st('unlabelled', 'C', 'DE', { ads: undefined }),
        st('bad', 'D', 'DE'),
      ],
      { countryName, isStreamBad: (id) => id === 'bad' },
    );
    expect(total).toBe(1);
    expect(groups.flatMap((g) => g.items.map((s) => s.id))).toEqual(['a']);
  });

  it('groups by country, largest first, sorts names and collapses repeats', () => {
    const { groups, total } = selectAdFreeChannels(
      [
        st('ch', 'GDS.FM', 'CH'),
        st('de-2', 'Zwiebel', 'de'),
        st('de-1', 'coloRadio', 'DE'),
        st('de-dup', 'COLORADIO', 'DE'),
        st('none', 'Nowhere', undefined),
      ],
      { countryName },
    );
    expect(groups.map((g) => g.name)).toEqual(['Germany', 'Other', 'Switzerland']);
    expect(groups[0].items.map((s) => s.id)).toEqual(['de-1', 'de-2']);
    expect(total).toBe(4);
  });
});

describe('renderAdFreePage', () => {
  const html = renderAdFreePage(
    selectAdFreeChannels(
      [st('ch-gds-fm', 'GDS.FM', 'CH', { tags: ['eclectic'] }), st('gb-x', 'Rock & <Roll>', 'GB')],
      { countryName },
    ),
    { site: 'https://rrradio.org' },
  );

  it('renders metadata, anchors, station links and landing-page links', () => {
    expect(html).toContain('<link rel="canonical" href="https://rrradio.org/ad-free/" />');
    expect(html).toContain('<meta name="robots" content="index, follow" />');
    expect(html).toContain('"@type":"CollectionPage"');
    expect(html).toContain('"numberOfItems":2');
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain('href="#ch"');
    expect(html).toContain('<h2 id="ch">Switzerland');
    expect(html).toContain('href="/station/ch-gds-fm/"');
    expect(html).toContain('Rock &amp; &lt;Roll&gt;');
    expect(html).toContain('href="/genre/"');
    expect(html).toContain('href="/country/"');
  });

  it('states what the list rests on and that it is incomplete', () => {
    expect(html).toContain('2 ad-free channels');
    expect(html).toContain('own statements, not on measured audio');
    expect(html).toContain('The list is not complete.');
  });

  it('hashes its inline scripts and styles and has no unsafe-inline', () => {
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
    expect(csp).not.toContain('unsafe');
    const bodies = [...html.matchAll(/<(?:script|style)[^>]*>([\s\S]*?)<\/(?:script|style)>/g)].map((m) => m[1]);
    expect(bodies).toHaveLength(3);
    for (const b of bodies) {
      expect(csp).toContain(`'sha256-${createHash('sha256').update(b, 'utf8').digest('base64')}'`);
    }
    expect(html).not.toContain(' style="');
  });
});
