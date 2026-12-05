import { describe, expect, it } from 'vitest';
import { carriesDjChannel, djItems, liveDjItems, searchDjItems, type DjShowsResponse } from './djShows';
import type { Station } from './types';

const st = (id: string, streamUrl: string, name = id): Station => ({ id, name, streamUrl }) as Station;
const STATIONS = [
  st('gb-nts-radio-1', 'https://stream-relay-geo.ntslive.net/stream', 'NTS Radio 1'),
  st('gb-nts-radio-2', 'https://stream-relay-geo.ntslive.net/stream2', 'NTS Radio 2'),
  st('gb-kool-fm', 'https://admin.stream.rinse.fm/proxy/kool/stream', 'Kool FM'),
  st('de-refuge-worldwide', 'https://streaming.radio.co/s3699c5e49/listen', 'Refuge Worldwide'),
  st('be-kiosk-radio', 'https://kioskradiobxl.out.airtime.pro/kioskradiobxl_b', 'Kiosk Radio'),
  st('de-radio-80000', 'https://radio80k.out.airtime.pro:8000/radio80k_a', 'Radio 80000'),
  st('gb-worldwide-fm', 'https://worldwide-fm.radiocult.fm/stream', 'Worldwide FM'),
];
const at = (iso: string) => Date.parse(iso);
const NOW = at('2026-12-01T23:00:00Z');

const DATA: DjShowsResponse = {
  shows: [
    { source: 'nts', channel: '1', title: 'Circuits w/ Olly Chubb', genres: ['Detroit House'], image: 'https://media.ntslive.co.uk/a.jpeg', start: '2026-12-01T22:00:00.000Z', end: '2026-12-02T00:00:00.000Z' },
    { source: 'nts', channel: '2', title: 'Colombian Drone Mafia', start: '2026-12-01T23:00:00.000Z', end: '2026-12-02T00:00:00.000Z' },
    { source: 'rinse', channel: 'kool', title: 'Enta', genres: ['Drum & Bass', 'Jungle'], start: '2026-12-02T00:30:00.000Z', end: '2026-12-02T02:00:00.000Z' },
    { source: 'airtime', channel: 'kioskradiobxl', title: 'Outsiders', start: '2026-12-02T08:00:00.000Z', end: '2026-12-02T10:00:00.000Z' },
    { source: 'airtime', channel: 'unknownslug', title: 'Nowhere', start: '2026-12-01T22:00:00.000Z', end: '2026-12-02T00:00:00.000Z' },
    { source: 'refuge', channel: '1', title: 'Finished', start: '2026-12-01T20:00:00.000Z', end: '2026-12-01T22:00:00.000Z' },
    { source: 'refuge', channel: '1', title: ' ', start: '2026-12-01T22:00:00.000Z', end: '2026-12-02T00:00:00.000Z' },
    { source: 'radiocult', channel: 'worldwide-fm', title: 'Bad times', start: 'soon', end: 'later' },
  ],
};

describe('carriesDjChannel', () => {
  it('tells the two NTS channels apart and finds hosted stations by slug', () => {
    expect(carriesDjChannel(STATIONS[0], 'nts', '1')).toBe(true);
    expect(carriesDjChannel(STATIONS[1], 'nts', '1')).toBe(false);
    expect(carriesDjChannel(STATIONS[1], 'nts', '2')).toBe(true);
    expect(carriesDjChannel(STATIONS[5], 'airtime', 'radio80k')).toBe(true);
    expect(carriesDjChannel(STATIONS[6], 'radiocult', 'worldwide-fm')).toBe(true);
    expect(carriesDjChannel(STATIONS[3], 'refuge', '1')).toBe(true);
    expect(carriesDjChannel(STATIONS[2], 'rinse', 'uk')).toBe(false);
    expect(carriesDjChannel(STATIONS[2], 'elsewhere', 'kool')).toBe(false);
  });
});

describe('djItems', () => {
  it('pairs shows with stations, on air first, and skips what it cannot place', () => {
    expect(djItems(DATA, STATIONS, NOW).map((i) => [i.station.id, i.title, i.live])).toEqual([
      ['gb-nts-radio-1', 'Circuits w/ Olly Chubb', true],
      ['gb-nts-radio-2', 'Colombian Drone Mafia', true],
      ['gb-kool-fm', 'Enta', false],
      ['be-kiosk-radio', 'Outsiders', false],
    ]);
  });
});

describe('liveDjItems', () => {
  it('keeps what is on or starts within three hours', () => {
    expect(liveDjItems(DATA, STATIONS, NOW).map((i) => i.title)).toEqual(['Circuits w/ Olly Chubb', 'Colombian Drone Mafia', 'Enta']);
    expect(liveDjItems(DATA, STATIONS, NOW, undefined, 1)).toHaveLength(1);
    expect(liveDjItems({}, STATIONS, NOW)).toEqual([]);
    expect(liveDjItems(DATA, [], NOW)).toEqual([]);
  });
});

describe('searchDjItems', () => {
  it('finds shows by DJ, genre or station, beyond the rail window', () => {
    expect(searchDjItems(DATA, STATIONS, 'olly chubb', NOW).map((i) => i.title)).toEqual(['Circuits w/ Olly Chubb']);
    expect(searchDjItems(DATA, STATIONS, 'jungle', NOW).map((i) => i.title)).toEqual(['Enta']);
    expect(searchDjItems(DATA, STATIONS, 'kiosk', NOW).map((i) => i.title)).toEqual(['Outsiders']);
    expect(searchDjItems(DATA, STATIONS, 'football', NOW)).toEqual([]);
  });
});
