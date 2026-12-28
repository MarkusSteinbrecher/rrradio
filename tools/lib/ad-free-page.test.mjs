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
  const page = renderAdFreePage(
    selectAdFreeChannels(
      [st('ch-gds-fm', 'GDS.FM', 'CH', { tags: ['eclectic'] }), st('gb-x', 'Rock & <Roll>', 'GB')],
      { countryName },
    ),
    { site: 'https://rrradio.org' },
  );

  it('returns the metadata and JSON-LD of the page', () => {
    expect(page.url).toBe('https://rrradio.org/ad-free/');
    expect(page.description).toContain('2 radio channels without advertising');
    expect(page.jsonld.map((b) => b['@type'])).toEqual(['CollectionPage', 'BreadcrumbList']);
    expect(page.jsonld[0].mainEntity.numberOfItems).toBe(2);
  });

  it('lists the channels by country with their ids and station links', () => {
    expect(page.html).toContain('<h2>Switzerland</h2>');
    expect(page.html).toContain('<li data-station-id="ch-gds-fm"><a href="/station/ch-gds-fm/">GDS.FM</a>');
    expect(page.html).toContain('Rock &amp; &lt;Roll&gt;');
  });

  it('states what the list rests on and that it is incomplete', () => {
    expect(page.html).toContain('own statements, not on measured audio. The list is not complete.');
  });
});
