import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  COUNTRY_MIN_STATIONS,
  COUNTRY_PAGE_LIMIT,
  buildCountryEntries,
  countryStations,
  renderCountryIndex,
  renderCountryPage,
} from './country-pages.mjs';

const st = (id, extra = {}) => ({
  id,
  name: id,
  streamUrl: `https://x/${id}`,
  country: 'DE',
  tags: ['rock'],
  ...extra,
});
const countryName = (code) => ({ DE: 'Germany', CH: 'Switzerland', US: 'United States' }[code] ?? code);

describe('countryStations', () => {
  it('ranks curated and healthy stations first and drops stream-bad & same-name repeats', () => {
    const list = [
      st('plain', { name: 'Plain', status: 'stream-only' }),
      st('logo', { name: 'Logo', status: 'stream-only', favicon: 'f' }),
      st('icy', { name: 'Icy', status: 'icy-only' }),
      st('work', { name: 'Work', status: 'working' }),
      st('feat', { name: 'Feat', status: 'stream-only', featured: true }),
      st('dup', { name: 'work ', status: 'stream-only' }),
      st('bad', { name: 'Bad', status: 'working' }),
      st('other', { name: 'Other', country: 'US' }),
    ];
    expect(countryStations(list, 'de', (id) => id === 'bad').map((s) => s.id)).toEqual([
      'feat',
      'work',
      'icy',
      'logo',
      'plain',
    ]);
  });
});

describe('buildCountryEntries', () => {
  it('filters out countries below minStations and sorts by station count descending', () => {
    const stations = [
      ...Array.from({ length: 6 }, (_, i) => st(`ch-${i}`, { country: 'CH' })),
      ...Array.from({ length: 8 }, (_, i) => st(`de-${i}`, { country: 'DE' })),
      ...Array.from({ length: 3 }, (_, i) => st(`us-${i}`, { country: 'US' })),
    ];
    const entries = buildCountryEntries(stations, { countryName, minStations: COUNTRY_MIN_STATIONS });
    expect(entries.map((e) => [e.code, e.slug, e.total])).toEqual([
      ['DE', 'de', 8],
      ['CH', 'ch', 6],
    ]);
  });
});

describe('renderCountryPage', () => {
  const items = Array.from({ length: COUNTRY_PAGE_LIMIT + 5 }, (_, i) =>
    st(`de-${i}`, { name: `Station ${i}`, codec: 'MP3', bitrate: 128 }),
  );
  const entry = { code: 'DE', slug: 'de', name: 'Germany', total: items.length, items };
  const html = renderCountryPage(entry, { site: 'https://rrradio.org' });

  it('has canonical, og, open-in-app country deep link, and cross-hub nav', () => {
    expect(html).toContain('<link rel="canonical" href="https://rrradio.org/country/de/" />');
    expect(html).toContain('<meta property="og:url" content="https://rrradio.org/country/de/" />');
    expect(html).toContain('href="/?country=DE"');
    expect(html).toContain('href="/country/"');
    expect(html).toContain('href="/genre/"');
    expect(html).toContain('href="/ios/"');
  });

  it('links stations capped at COUNTRY_PAGE_LIMIT', () => {
    expect(html.match(/href="\/station\//g)?.length).toBe(COUNTRY_PAGE_LIMIT);
  });

  it('ships strict CSP hashing both CollectionPage and BreadcrumbList scripts plus style', () => {
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
    expect(csp).not.toContain('unsafe-inline');
    const sha = (b) => `sha256-${createHash('sha256').update(b, 'utf8').digest('base64')}`;
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts).toHaveLength(2);
    expect(JSON.parse(scripts[0])['@type']).toBe('CollectionPage');
    expect(JSON.parse(scripts[1])['@type']).toBe('BreadcrumbList');
    for (const s of scripts) expect(csp).toContain(sha(s));
    const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
    expect(csp).toContain(sha(style));
  });

  it('escapes station names safely', () => {
    const evil = renderCountryPage(
      { code: 'DE', slug: 'de', name: 'Germany', total: 1, items: [st('x', { name: '</script><b>' })] },
      { site: 'https://rrradio.org' },
    );
    expect(evil).not.toContain('</script><b>');
  });
});

describe('renderCountryIndex', () => {
  it('links every qualifying country page with canonical and BreadcrumbList', () => {
    const html = renderCountryIndex(
      [{ code: 'DE', slug: 'de', name: 'Germany', total: 3400, items: [] }],
      { site: 'https://rrradio.org' },
    );
    expect(html).toContain('href="/country/de/"');
    expect(html).toContain('<link rel="canonical" href="https://rrradio.org/country/" />');
    expect(html).toContain('"@type":"BreadcrumbList"');
  });
});
