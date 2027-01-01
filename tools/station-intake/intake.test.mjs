// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { streamCandidates, streamFromUrl } from './check.mjs';
import { buildIndex, findMatches, normName, ownDomain, slugify, verdict } from './match.mjs';
import { blocker, toEntry, toPublished, toYaml } from './prepare.mjs';
import { cleanPatch } from './server.mjs';
import { mergeLeads } from './store.mjs';

const index = buildIndex([
  { id: 'us-the-lake', name: 'the lake', homepage: 'https://thelake.us/', streamUrl: 'https://a.example/lake', country: 'US' },
  { id: 'de-pilot', name: 'Something', homepage: 'https://x.radio.fm/', streamUrl: 'https://s.example/live.mp3?x=1' },
]);

describe('catalog comparison', () => {
  it('normalises names', () => {
    expect(normName('Ràdio Mandra')).toBe('mandra');
    expect(normName('The Lake Radio')).toBe('lake');
  });
  it('reports a shared name as a hint only', () => {
    const matches = findMatches(index, { name: 'The Lake Radio', website: 'https://thelakeradio.com', stream: 'https://b.example/s' });
    expect(matches).toMatchObject([{ id: 'us-the-lake', why: 'name' }]);
    expect(verdict({ matches, stream: 'https://b.example/s', loudness: -20 })).toBe('ready');
  });
  it('finds the same site and the same stream', () => {
    expect(findMatches(index, { name: 'x', website: 'https://www.thelake.us/listen', stream: '' })[0].why).toBe('site');
    expect(findMatches(index, { name: 'x', website: '', stream: 'http://s.example/live.mp3' })[0].why).toBe('stream');
  });
  it('ignores the domain of shared hosts', () => {
    expect(ownDomain('https://pilot.radio.fm/')).toBe('');
    expect(ownDomain('https://www.bbc.co.uk/sounds')).toBe('bbc.co.uk');
  });
});

describe('verdict', () => {
  const stream = 'https://a.example/s';
  it.each([
    [{ stream, loudness: -18 }, 'ready'],
    [{ stream, loudness: -91 }, 'off-air'],
    [{ stream, loudness: -18, title: 'Airtime - offline' }, 'off-air'],
    [{ stream: 'http://a.example/s', loudness: -18 }, 'http-only'],
    [{ stream: '' }, 'no-stream'],
    [{ stream, loudness: -18, matches: [{ why: 'site' }] }, 'in-catalog'],
  ])('%j → %s', (input, expected) => expect(verdict(input)).toBe(expected));
});

describe('stream discovery', () => {
  it('maps player embeds to their stream', () => {
    expect(streamFromUrl('https://app.radiocult.fm/embed/schedule/area-3000?x=1')).toBe('https://area-3000.radiocult.fm/stream');
    expect(streamFromUrl('https://furkaradio.airtime.pro/embed')).toBe('https://furkaradio.out.airtime.pro/furkaradio_a');
  });
  it('tries https before http and skips pages and pictures', () => {
    expect(streamCandidates('src="http://a.example/live.mp3" href="https://a.example/listen/logo.png"')).toEqual(['https://a.example/live.mp3', 'http://a.example/live.mp3']);
  });
});

describe('leads', () => {
  it('adds only what the list does not know, keeping decisions', () => {
    const data = { stations: [] };
    const lead = { name: 'Brixton Radio', country: 'GB', website: 'https://brixtonradio.com/', instagram: '@brixton' };
    expect(mergeLeads(data, [lead, { name: 'No site', country: 'GB', instagram: '–' }], '2027-01-01')).toHaveLength(2);
    data.stations[0].decision = 'skip';
    expect(mergeLeads(data, [{ ...lead, name: 'Brixton' }, { name: 'No site', country: 'GB' }], '2027-02-01')).toHaveLength(0);
    expect(data.stations[0]).toMatchObject({ id: 'gb-brixton-radio', decision: 'skip', instagram: 'brixton' });
  });
  it('lets the page change the decision and note only', () => {
    expect(cleanPatch({ decision: 'nonsense', note: 'x', stream: 'y' })).toEqual({ note: 'x' });
    expect(cleanPatch({ decision: 'add' })).toMatchObject({ decision: 'add' });
  });
});

describe('catalog entry', () => {
  const station = {
    name: 'Sydhavnsbølgen: "Live"', country: 'DK', stream: 'https://a.example/stream', website: 'https://a.example/', tags: ['no', 'jazz'],
    logo: 'https://a.example/i.png', logoFrom: 'site', check: { verdict: 'ready', codec: 'MP3', kbps: 320, title: 'A - B' },
  };
  const ctx = { ids: new Set([slugify('DK-Sydhavnsbølgen: "Live"')]), uuids: new Set(), today: '2027-01-01' };
  it('round-trips through YAML with a free id', () => {
    const entry = toEntry(station, ctx);
    expect(entry).toMatchObject({ id: 'dk-sydhavnsbolgen-live-2', status: 'icy-only', source: 'manual' });
    expect(parse(toYaml(entry, 'Instagram'))).toEqual([entry]);
    expect(toPublished(entry)).not.toHaveProperty('source');
  });
  it('binds to Radio Browser unless the record is taken', () => {
    const rb = { stationuuid: 'u', changeuuid: 'c', geo_lat: 55.67612, geo_long: 12.5 };
    expect(toEntry(station, { ...ctx, rb })).toMatchObject({ stationuuid: 'u', geo: [55.676, 12.5] });
    expect(toEntry(station, { ...ctx, rb, uuids: new Set(['u']) })).not.toHaveProperty('stationuuid');
  });
  it('blocks what the catalog does not take', () => {
    expect(blocker(station, [])).toBe('');
    expect(blocker({ ...station, stream: 'http://a.example' }, [])).toBe('stream is HTTP only');
    expect(blocker(station, [{ id: 'x', why: 'stream' }])).toContain('already in the catalog');
  });
});
