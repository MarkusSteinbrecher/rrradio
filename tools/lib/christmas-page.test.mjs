import { describe, expect, it } from 'vitest';
import {
  isChristmasStation,
  isGermanChristmasStation,
  renderChristmasPage,
  selectChristmasStations,
} from './christmas-page.mjs';

const st = (id, name, extra = {}) => ({
  id,
  name,
  country: 'US',
  status: 'stream-only',
  streamUrl: `https://x/${id}`,
  ...extra,
});

describe('Christmas station matchers', () => {
  it('matches English, German, French, and Nordic Christmas stations without false positives', () => {
    expect(isChristmasStation(st('a', 'Christmas FM'))).toBe(true);
    expect(isChristmasStation(st('b', 'Antenne Bayern Weihnachtshits', { country: 'DE' }))).toBe(true);
    expect(isChristmasStation(st('c', 'ROCK ANTENNE Xmas Rock', { country: 'DE' }))).toBe(true);
    expect(isChristmasStation(st('d', 'Star FM Julmusik', { country: 'SE' }))).toBe(true);
    expect(isChristmasStation(st('e', 'Radio Noël', { country: 'FR' }))).toBe(true);
    expect(isChristmasStation(st('f', 'Bayern 1', { country: 'DE', tags: ['pop'] }))).toBe(false);
  });

  it('identifies German/DACH Weihnachtsradio stations', () => {
    expect(isGermanChristmasStation(st('a', 'Klassik Radio Christmas', { country: 'DE' }))).toBe(true);
    expect(isGermanChristmasStation(st('b', 'Weihnachtshits', { country: 'US' }))).toBe(true);
    expect(isGermanChristmasStation(st('c', 'Christmas FM', { country: 'IE' }))).toBe(false);
  });
});

describe('selectChristmasStations', () => {
  it('excludes stream-bad stations, deduplicates by country+name, and partitions curated/german/world', () => {
    const stations = [
      st('de-noisy', '__THE CHRISTMAS CHANNEL__', { country: 'DE', favicon: 'f' }),
      st('de-clean', 'Antenne Bayern Weihnachtshits', { country: 'DE', favicon: 'f', bitrate: 128 }),
      st('de-dup', 'antenne bayern weihnachtshits', { country: 'DE' }),
      st('ie-xmas', 'Christmas FM', { country: 'IE', favicon: 'f', bitrate: 128 }),
      st('us-bad', 'Broken Christmas', { country: 'US' }),
      st('us-world', 'SomaFM Christmas Lounge', { country: 'US', favicon: 'f', bitrate: 256 }),
      st('us-regular', 'KEXP', { country: 'US', tags: ['indie'] }),
    ];

    const result = selectChristmasStations(stations, {
      isStreamBad: (id) => id === 'us-bad',
      highlights: [
        {
          station: 'ie-xmas',
          badge: { label: 'Christmas hits' },
          blurb: 'Volunteer-run Irish station.',
        },
      ],
    });

    expect(result.all.map((s) => s.id)).not.toContain('us-bad');
    expect(result.all.map((s) => s.id)).not.toContain('de-dup');
    expect(result.all.map((s) => s.id)).not.toContain('us-regular');
    expect(result.curated.map((c) => c.station.id)).toEqual(['ie-xmas']);
    expect(result.german[0].id).toBe('de-clean');
    expect(result.world.map((s) => s.id)).toEqual(['us-world']);
  });
});

describe('renderChristmasPage', () => {
  it('renders canonical, JSON-LD, CSP hashes, curated blurbs, German section, and Play deep links', () => {
    const data = selectChristmasStations(
      [
        st('ie-christmas-fm', 'Christmas FM', { country: 'IE', tags: ['christmas'], bitrate: 128, codec: 'MP3' }),
        st('de-antenne-bayern-weihnachtshits', 'Antenne Bayern Weihnachtshits', { country: 'DE', tags: ['weihnachten'] }),
        st('us-king-fm-christmas-channel', 'KING FM Christmas Channel', { country: 'US', tags: ['classical', 'christmas'] }),
      ],
      {
        highlights: [
          {
            station: 'ie-christmas-fm',
            badge: { label: 'Christmas hits' },
            blurb: 'Ireland seasonal charity radio.',
          },
        ],
      },
    );

    const html = renderChristmasPage(data, {
      site: 'https://rrradio.org',
      countryName: (c) => ({ IE: 'Ireland', DE: 'Germany', US: 'United States' })[c] ?? c,
    });

    expect(html).toContain('<link rel="canonical" href="https://rrradio.org/christmas/" />');
    expect(html).toContain('<meta name="robots" content="index, follow" />');
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain('"@type":"CollectionPage"');
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain('Ireland seasonal charity radio.');
    expect(html).toContain('id="weihnachtsradio"');
    expect(html).toContain('href="/station/de-antenne-bayern-weihnachtshits/"');
    expect(html).toContain('href="/?play=ie-christmas-fm"');
    expect(html).toContain('href="/?q=christmas"');
    expect(html).toContain('href="/genre/"');
    expect(html).toContain('href="/country/"');
  });
});
