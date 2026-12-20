import { describe, expect, it } from 'vitest';
import {
  buildStationBreadcrumbJsonLd,
  buildStationDescription,
  buildStationListenAction,
  buildStationTitle,
  isOpaqueStationId,
  renderSitemapIndex,
  renderUrlset,
  selectIndexableStations,
  streamMimeType,
} from './seo-tiering.mjs';

const st = (id, extra = {}) => ({
  id,
  name: id,
  country: 'DE',
  status: 'stream-only',
  streamUrl: `https://x/${id}`,
  ...extra,
});

describe('isOpaqueStationId', () => {
  it('flags bare country-station and 8-hex-hash slugs', () => {
    expect(isOpaqueStationId('eg-station')).toBe(true);
    expect(isOpaqueStationId('cn-station-2e4e4cab')).toBe(true);
    expect(isOpaqueStationId('de-antenne-bayern-relax-81494039')).toBe(true);
    expect(isOpaqueStationId('eg-5e1c31e7')).toBe(true);
  });

  it('allows clean human-readable station slugs', () => {
    expect(isOpaqueStationId('builtin-grrif')).toBe(false);
    expect(isOpaqueStationId('de-bayern-1')).toBe(false);
    expect(isOpaqueStationId('us-x96')).toBe(false);
  });
});

describe('selectIndexableStations', () => {
  it('excludes stream-bad, uncurated long-tail, opaque slugs, and duplicate variants', () => {
    const stations = [
      st('de-good-working', { name: 'Bayern 1', status: 'working' }),
      st('de-bayern-1-90613b8c', { name: 'bayern 1', status: 'stream-only' }),
      st('de-bad-working', { name: 'Dead FM', status: 'working' }),
      st('de-hub-clean', { name: 'Rock Antenne', favicon: 'f' }),
      st('cn-station-2e4e4cab', { name: 'CN 901', country: 'CN', favicon: 'f' }),
      st('de-longtail', { name: 'Obscure Stream' }),
      st('de-profiled', { name: 'Profiled Radio' }),
      st('de-highlighted', { name: 'Seasonal Pick' }),
    ];

    const { indexableIds, canonicalById } = selectIndexableStations(stations, {
      isStreamBad: (id) => id === 'de-bad-working',
      profileIds: new Set(['de-profiled']),
      highlightedIds: new Set(['de-highlighted']),
      hubStationIds: new Set(['de-hub-clean', 'cn-station-2e4e4cab']),
      recentlyAddedIds: new Set(),
    });

    expect([...indexableIds].sort()).toEqual([
      'de-good-working',
      'de-highlighted',
      'de-hub-clean',
      'de-profiled',
    ]);
    // Duplicate points canonical to the working primary station.
    expect(canonicalById.get('de-bayern-1-90613b8c')).toBe('de-good-working');
    expect(canonicalById.get('de-good-working')).toBe('de-good-working');
  });
});

describe('station title and description', () => {
  it('builds compact intent-driven titles', () => {
    expect(buildStationTitle({ name: 'X96' }, { country: 'United States', tags: ['rock'] })).toBe(
      'Listen to X96 Live Free — Rock Radio | rrradio',
    );
    const longTitle = buildStationTitle(
      { name: 'Super Very Extremely Long Community Radio Station Name Worldwide' },
      { country: 'Germany', tags: ['alternative'] },
    );
    expect(longTitle).toBe('Listen to Super Very Extremely Long Community Radio Station Name Worldwide Live Free | rrradio');
  });

  it('uses editorial profile description when present', () => {
    const desc = buildStationDescription(
      { name: 'Grrif' },
      {
        country: 'Switzerland',
        tags: ['indie'],
        profile: { profile: { description: 'Swiss independent rock and alternative station.' } },
      },
    );
    expect(desc).toContain('Swiss independent rock and alternative station.');
    expect(desc).toContain('rrradio');
  });
});

describe('buildStationBreadcrumbJsonLd', () => {
  it('includes Home, Country hub, primary Genre, and Station in order', () => {
    const ld = buildStationBreadcrumbJsonLd(
      { id: 'builtin-grrif', name: 'Grrif' },
      {
        site: 'https://rrradio.org',
        country: 'Switzerland',
        countryCode: 'CH',
        hasCountryHub: true,
        primaryGenre: { id: 'rock', label: 'Rock' },
      },
    );
    expect(ld['@type']).toBe('BreadcrumbList');
    expect(ld.itemListElement.map((x) => [x.position, x.name, x.item])).toEqual([
      [1, 'rrradio', 'https://rrradio.org/'],
      [2, 'Switzerland', 'https://rrradio.org/country/ch/'],
      [3, 'Rock', 'https://rrradio.org/genre/rock/'],
      [4, 'Grrif', 'https://rrradio.org/station/builtin-grrif/'],
    ]);
  });
});

describe('buildStationListenAction', () => {
  const fm4 = {
    id: 'builtin-fm4',
    name: 'FM4',
    streamUrl: 'https://orf-live.ors-shoutcast.at/fm4-q2a',
    codec: 'MP3',
    bitrate: 192,
  };

  it('targets the play deep link and carries the stream as an AudioObject', () => {
    expect(buildStationListenAction(fm4, { site: 'https://rrradio.org' })).toEqual({
      '@type': 'ListenAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: 'https://rrradio.org/?play=builtin-fm4',
        actionPlatform: [
          'https://schema.org/DesktopWebPlatform',
          'https://schema.org/MobileWebPlatform',
        ],
      },
      object: {
        '@type': 'AudioObject',
        name: 'FM4 live stream',
        contentUrl: 'https://orf-live.ors-shoutcast.at/fm4-q2a',
        encodingFormat: 'audio/mpeg',
        bitrate: '192 kbps',
      },
    });
  });

  it('leaves out format and bitrate when the catalog does not know them', () => {
    const ld = buildStationListenAction(
      { id: 'x', name: 'X', streamUrl: 'https://x/live', codec: 'UNKNOWN' },
      { site: 'https://rrradio.org' },
    );
    expect(ld.object).toEqual({
      '@type': 'AudioObject',
      name: 'X live stream',
      contentUrl: 'https://x/live',
    });
  });

  it('returns null without a usable stream URL', () => {
    expect(buildStationListenAction({ id: 'x', name: 'X' }, { site: 'https://s' })).toBeNull();
    expect(
      buildStationListenAction({ id: 'x', name: 'X', streamUrl: 'javascript:1' }, { site: 'https://s' }),
    ).toBeNull();
  });
});

describe('streamMimeType', () => {
  it('maps catalog codecs, with HLS playlists recognised by URL', () => {
    expect(streamMimeType('MP3')).toBe('audio/mpeg');
    expect(streamMimeType('AAC+')).toBe('audio/aac');
    expect(streamMimeType('OGG')).toBe('audio/ogg');
    expect(streamMimeType('AAC', 'https://x/live.m3u8?t=1')).toBe('application/vnd.apple.mpegurl');
    expect(streamMimeType('UNKNOWN')).toBeNull();
    expect(streamMimeType(undefined)).toBeNull();
  });
});

describe('sitemap helpers', () => {
  it('renders sitemapindex and urlset XML cleanly', () => {
    const idx = renderSitemapIndex([
      { loc: 'https://rrradio.org/sitemap-core.xml', lastmod: '2026-11-28' },
      { loc: 'https://rrradio.org/sitemap-stations.xml', lastmod: '2026-11-28' },
    ]);
    expect(idx).toContain('<sitemapindex');
    expect(idx).toContain('<loc>https://rrradio.org/sitemap-core.xml</loc>');
    expect(idx).toContain('<loc>https://rrradio.org/sitemap-stations.xml</loc>');

    const urlset = renderUrlset([
      { loc: 'https://rrradio.org/', lastmod: '2026-11-28', changefreq: 'weekly', priority: '1.0' },
    ]);
    expect(urlset).toContain('<urlset');
    expect(urlset).toContain('<loc>https://rrradio.org/</loc>');
  });
});
