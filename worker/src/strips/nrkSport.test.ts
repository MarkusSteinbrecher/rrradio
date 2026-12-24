import { describe, expect, it } from 'vitest';
import { nrkSportDates, nrkSportGames, splitNrkTitle, type NrkEpgDay } from './nrkSport';

const station = 'no-nrk-sport';
const date = (iso: string) => `/Date(${Date.parse(iso)}+0100)/`;
const sport = { id: 'sport' };

const DAYS: NrkEpgDay[] = [
  {
    entries: [
      { title: 'NRK Nyheter 09:00', category: { id: 'nyheter' }, actualStart: date('2026-12-05T08:00:00Z'), duration: 'PT3M', reRun: true },
      { title: 'NRK Sport musikkmiks', category: { id: 'musikk' }, actualStart: date('2026-12-05T08:03:00Z'), duration: 'PT27M' },
      { title: 'V-cup, langrenn: Sprint, finale', seriesId: 'langrenn-radio', category: sport, actualStart: date('2026-12-05T11:30:00Z'), duration: 'PT1H40M' },
      { title: 'Sportslørdag', seriesId: 'sportslordag', category: sport, actualStart: date('2026-12-05T10:15:00Z'), duration: 'PT25M' },
      { title: 'Premier League: Brentford - Man City', seriesId: 'fotball-radio', category: sport, plannedStart: date('2026-12-05T20:00:00Z'), duration: 'PT2H' },
      { title: 'Europaligaen: Elverum - Saint Raphaël Var', seriesId: 'haandball-radio', category: sport, actualStart: date('2026-12-05T17:00:00Z'), duration: 'PT2H' },
      { title: 'Premier League: Old - Game', seriesId: 'fotball-radio', category: sport, actualStart: date('2026-12-05T02:00:00Z'), duration: 'PT2H', reRun: true },
      { title: 'Sjakk: VM', seriesId: 'sjakk-radio', category: sport, actualStart: 'soon', duration: 'PT2H' },
      { title: 'Sjakk: VM', seriesId: 'sjakk-radio', category: sport, actualStart: date('2026-12-05T22:30:00Z'), duration: 'two hours' },
    ],
  },
  { entries: [{ title: 'Premier League: Brentford - Man City', seriesId: 'fotball-radio', category: sport, actualStart: date('2026-12-05T20:00:00Z'), duration: 'PT2H' }] },
  {},
];

describe('splitNrkTitle', () => {
  it('puts the teams first when there are teams, the event otherwise', () => {
    expect(splitNrkTitle('Premier League: Liverpool - Leeds')).toEqual({ title: 'Liverpool – Leeds', subtitle: 'Premier League' });
    expect(splitNrkTitle('V-cup, langrenn: Sprint, finale')).toEqual({ title: 'V-cup, langrenn', subtitle: 'Sprint, finale' });
    expect(splitNrkTitle('Sportslørdag')).toEqual({ title: 'Sportslørdag' });
  });
});

describe('nrkSportGames', () => {
  it('keeps first-run sport broadcasts that name an event, in time order, once each', () => {
    const games = nrkSportGames(DAYS, station);
    expect(games.map((g) => [g.title, g.subtitle, g.sport])).toEqual([
      ['V-cup, langrenn', 'Sprint, finale', 'winter'],
      ['Elverum – Saint Raphaël Var', 'Europaligaen', 'handball'],
      ['Brentford – Man City', 'Premier League', 'football'],
    ]);
    expect(games[0].from).toBe(Date.parse('2026-12-05T11:30:00Z'));
    expect(games[0].to).toBe(Date.parse('2026-12-05T13:10:00Z'));
    expect(games.every((g) => g.stationId === station)).toBe(true);
  });

  it('tells the sport from the competition when the series does not', () => {
    const entry = { title: 'Ishockey: Storhamar - Vålerenga', seriesId: 'radiosporten', category: sport, actualStart: date('2026-12-30T18:00:00Z'), duration: 'PT1H30M' };
    expect(nrkSportGames([{ entries: [entry] }], station)[0].sport).toBe('icehockey');
  });

  it('copes with nothing', () => {
    expect(nrkSportGames([], station)).toEqual([]);
  });
});

describe('nrkSportDates', () => {
  it('counts days in Oslo time', () => {
    expect(nrkSportDates(Date.parse('2026-12-01T23:30:00Z'), 3)).toEqual(['2026-12-02', '2026-12-03', '2026-12-04']);
  });
});
