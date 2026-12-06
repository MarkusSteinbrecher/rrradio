import { describe, expect, it } from 'vitest';
import { RADIOKING_STALE_MS, parseRadioking, radiokingOverride, radiokingRef, radiokingUrl } from './radioking';

const NOW = Date.parse('2026-12-06T11:19:00Z');

const TRACK = {
  id: 71285143,
  artist: 'Juca Chaves',
  title: 'Presidente Bossa Nova',
  album: 'Sátira Inteligente',
  started_at: '2026-12-06T11:18:11+0000',
  end_at: '2026-12-06T11:20:22+0000',
  is_live: false,
  cover: 'https://image.radioking.io/radios/669715/cover/id3/f1621e53.jpeg',
  default_cover: false,
};

describe('radiokingRef', () => {
  it('reads the numeric id off a listen address', () => {
    expect(radiokingRef('https://listen.radioking.com/radio/882256/stream/952821')).toEqual({ id: '882256' });
  });
  it('reads the slug off the two play addresses', () => {
    expect(radiokingRef('https://play.radioking.io/radio-with-good-news/952821')).toEqual({
      slug: 'radio-with-good-news',
    });
    expect(radiokingRef('https://play.radioking.io/875')).toEqual({ slug: '875' });
    expect(radiokingRef('https://www.radioking.com/play/Alles-Deutsch/599126')).toEqual({ slug: 'alles-deutsch' });
    expect(radiokingRef('https://www.radioking.com/play/dream-chimney-radio')).toEqual({
      slug: 'dream-chimney-radio',
    });
  });
  it('is null for other hosts and shapes', () => {
    expect(radiokingRef('https://listen.radioking.com/radio/abc/stream/1')).toBeNull();
    expect(radiokingRef('https://listen.radioking.com/')).toBeNull();
    expect(radiokingRef('https://www.radioking.com/radio/some-station')).toBeNull();
    expect(radiokingRef('https://play.radioking.io/')).toBeNull();
    expect(radiokingRef('https://listen.radioking.com.evil.example/radio/1/stream/2')).toBeNull();
    expect(radiokingRef('https://stream.radiokingston.org/rk.mp3')).toBeNull();
    expect(radiokingRef('not a url')).toBeNull();
    expect(radiokingRef(undefined)).toBeNull();
  });
});

describe('radiokingOverride', () => {
  it('takes a slug and nothing else', () => {
    expect(radiokingOverride(' radio-with-good-news ')).toEqual({ slug: 'radio-with-good-news' });
    expect(radiokingOverride('https://api.radioking.io/x')).toBeNull();
    expect(radiokingOverride(undefined)).toBeNull();
  });
});

describe('radiokingUrl', () => {
  it('uses the id path for ids and the slug path for slugs', () => {
    expect(radiokingUrl({ id: '882256' })).toBe('https://api.radioking.io/widgets/api/v1/radio/882256/track/current');
    expect(radiokingUrl({ slug: 'radio-with-good-news' })).toBe(
      'https://api.radioking.io/widget/radio/radio-with-good-news/track/current',
    );
  });
});

describe('parseRadioking', () => {
  it('returns artist, track and cover', () => {
    expect(parseRadioking(TRACK, { now: NOW })).toEqual({
      artist: 'Juca Chaves',
      track: 'Presidente Bossa Nova',
      raw: 'Juca Chaves - Presidente Bossa Nova',
      coverUrl: TRACK.cover,
    });
  });
  it('leaves out the default cover and a non-https one', () => {
    expect(parseRadioking({ ...TRACK, default_cover: true }, { now: NOW })?.coverUrl).toBeUndefined();
    expect(parseRadioking({ ...TRACK, cover: 'http://x.example/a.png' }, { now: NOW })?.coverUrl).toBeUndefined();
  });
  it('keeps a title without an artist', () => {
    expect(parseRadioking({ ...TRACK, artist: null, title: 'Kindness Matters' }, { now: NOW })).toMatchObject({
      artist: undefined,
      track: 'Kindness Matters',
      raw: 'Kindness Matters',
    });
  });
  it('splits "Artist - Title" when there is no artist field', () => {
    expect(parseRadioking({ ...TRACK, artist: null, title: 'Air - La femme d’argent' }, { now: NOW })).toMatchObject({
      artist: 'Air',
      track: 'La femme d’argent',
    });
  });
  it('title-cases a pair that is all caps, and only then', () => {
    expect(
      parseRadioking({ ...TRACK, artist: 'RICHARD JON SMITH', title: 'IN THE NIGHT' }, { now: NOW }),
    ).toMatchObject({ artist: 'Richard Jon Smith', track: 'In The Night' });
    expect(parseRadioking({ ...TRACK, artist: 'INXS', title: 'Good times' }, { now: NOW })).toMatchObject({
      artist: 'INXS',
      track: 'Good times',
    });
  });
  it('drops a station ident', () => {
    const ident = { ...TRACK, artist: null, title: 'This is Radio Good News' };
    expect(parseRadioking(ident, { now: NOW, stationName: 'Radio Good News' })).toBeNull();
    expect(parseRadioking(ident, { now: NOW })).not.toBeNull();
    expect(
      parseRadioking({ ...TRACK, title: 'Radio Good News' }, { now: NOW, stationName: 'Radio Good News' }),
    ).not.toBeNull();
  });
  it('drops an empty title, a stopped feed and junk', () => {
    expect(parseRadioking({ ...TRACK, title: '  ' }, { now: NOW })).toBeNull();
    const end = Date.parse('2026-12-06T11:20:22Z');
    expect(parseRadioking(TRACK, { now: end + RADIOKING_STALE_MS + 1 })).toBeNull();
    expect(parseRadioking(TRACK, { now: end + RADIOKING_STALE_MS - 1 })).not.toBeNull();
    expect(parseRadioking({ ...TRACK, end_at: null }, { now: NOW })).not.toBeNull();
    expect(parseRadioking(null)).toBeNull();
  });
});
