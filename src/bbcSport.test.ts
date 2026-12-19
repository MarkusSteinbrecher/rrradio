import { describe, expect, it } from 'vitest';
import { bbcSportEvent, bbcSportGames, bbcSportLaterDates, bbcSportStations, mergeBbcSchedules, type BbcSchedule } from './bbcSport';
import type { Station } from './types';

const st = (id: string, metadataUrl?: string, metadata = 'bbc'): Station =>
  ({ id, name: id, streamUrl: `https://example.com/${id}`, metadata, metadataUrl }) as Station;
const row = (start: string, end: string, primary: string, secondary = '', tertiary = '') => ({
  start,
  end,
  titles: { primary, secondary, tertiary },
});

const STATIONS = [
  st('five', 'bbc_radio_five_live'),
  st('extra', 'bbc_radio_five_live_sports_extra'),
  st('six', 'bbc_6music'),
  st('fake', 'bbc_radio_five_live', 'icy'),
];

const FIVE: BbcSchedule = {
  data: [
    {
      data: [
        row('2026-12-01T16:00:00Z', '2026-12-01T19:00:00Z', '5 Live Drive', '01/12/2026'),
        row('2026-12-01T19:30:00Z', '2026-12-01T22:00:00Z', '5 Live Sport', 'Around the Grounds and Coventry v Ipswich updates'),
        row('2026-12-02T19:30:00Z', '2026-12-02T22:00:00Z', '5 Live Sport', 'Premier League: Arsenal v Chelsea'),
        row('soon', 'later', '5 Live Sport', 'Premier League: A v B'),
      ],
    },
  ],
};
const EXTRA: BbcSchedule = {
  data: [
    {
      data: [
        row('2026-12-01T00:00:00Z', '2026-12-01T06:00:00Z', 'This Is Sports Extra', '01/12/2026'),
        row('2026-12-01T08:00:00Z', '2026-12-01T12:00:00Z', 'Big Bash League', "Women's Big Bash League 2026", 'The Knockout: Melbourne Renegades v Brisbane Heat'),
        row('2026-12-01T16:45:00Z', '2026-12-01T19:05:00Z', "Women's International Football", '2026-27', 'Ukraine v England'),
        row('2026-12-06T12:00:00Z', '2026-12-06T15:00:00Z', '5 Live Formula 1', 'Abu Dhabi Grand Prix', 'Race'),
      ],
    },
  ],
};

describe('bbcSportStations', () => {
  it('finds the stations wired to a sport service', () => {
    expect([...bbcSportStations(STATIONS)].map(([slug, s]) => [slug, s.id])).toEqual([
      ['bbc_radio_five_live', 'five'],
      ['bbc_radio_five_live_sports_extra', 'extra'],
    ]);
  });
});

describe('bbcSportEvent', () => {
  it('reads a fixture as the title, the programme as the competition', () => {
    expect(bbcSportEvent(EXTRA.data![0].data![2], true)).toEqual({
      title: 'Ukraine v England',
      subtitle: "Women's International Football",
      sport: 'football',
    });
    expect(bbcSportEvent(EXTRA.data![0].data![1], true)?.sport).toBe('cricket');
  });

  it('takes any event on Sports Extra, only fixtures on 5 Live', () => {
    const f1 = EXTRA.data![0].data![3];
    expect(bbcSportEvent(f1, true)).toEqual({ title: '5 Live Formula 1', subtitle: 'Abu Dhabi Grand Prix · Race', sport: 'motorsport' });
    expect(bbcSportEvent(f1, false)).toBeNull();
  });

  it('skips filler, ordinary programmes and score round-ups', () => {
    expect(bbcSportEvent(EXTRA.data![0].data![0], true)).toBeNull();
    expect(bbcSportEvent(FIVE.data![0].data![0], false)).toBeNull();
    expect(bbcSportEvent(FIVE.data![0].data![1], false)).toBeNull();
    expect(bbcSportEvent({}, true)).toBeNull();
  });
});

describe('Radio Scotland', () => {
  it('reads the Sportsound fixture, and only fixtures', () => {
    const scot = [st('scot', 'bbc_radio_scotland_fm')];
    const schedule: BbcSchedule = {
      data: [{ data: [
        row('2026-12-05T12:00:00Z', '2026-12-05T14:00:00Z', 'Off the Ball', '05/12/2026'),
        row('2026-12-05T14:00:00Z', '2026-12-05T17:00:00Z', 'Sportsound', 'Scottish Premiership: St Mirren v Hearts'),
      ] }],
    };
    expect(bbcSportGames(new Map([['bbc_radio_scotland_fm', schedule]]), scot).map((g) => [g.title, g.subtitle, g.sport])).toEqual([
      ['St Mirren v Hearts', 'Scottish Premiership', 'football'],
    ]);
  });
});

describe('bbcSportGames', () => {
  it('lists the commentaries of every wired service in time order', () => {
    const games = bbcSportGames(new Map([['bbc_radio_five_live', FIVE], ['bbc_radio_five_live_sports_extra', EXTRA]]), STATIONS);
    expect(games.map((g) => [g.station.id, g.title, g.sport])).toEqual([
      ['extra', 'Melbourne Renegades v Brisbane Heat', 'cricket'],
      ['extra', 'Ukraine v England', 'football'],
      ['five', 'Arsenal v Chelsea', 'football'],
      ['extra', '5 Live Formula 1', 'motorsport'],
    ]);
    expect(games[1].from).toBe(Date.parse('2026-12-01T16:45:00Z'));
    expect(games.map((g) => g.subtitle)).toEqual([
      'Big Bash League · The Knockout',
      "Women's International Football",
      'Premier League',
      'Abu Dhabi Grand Prix · Race',
    ]);
  });

  it('copes with a missing schedule and an empty catalog', () => {
    expect(bbcSportGames(new Map(), STATIONS)).toEqual([]);
    expect(bbcSportGames(new Map([['bbc_radio_five_live', FIVE]]), [])).toEqual([]);
  });
});

describe('several days', () => {
  it('names the days after today in London time', () => {
    expect(bbcSportLaterDates(Date.parse('2026-12-01T23:30:00Z'), 3)).toEqual(['2026-12-02', '2026-12-03']);
    expect(bbcSportLaterDates(Date.parse('2026-12-01T12:00:00Z'), 1)).toEqual([]);
  });

  it('joins the days of a service', () => {
    expect(mergeBbcSchedules([FIVE, {}, EXTRA]).data).toHaveLength(2);
  });
});
