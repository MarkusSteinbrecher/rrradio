import { describe, expect, it } from 'vitest';
import { raiSportDates, raiSportEvent, raiSportGames, zonedMs, type RaiGuideDay } from './raiSport';
import type { Station } from './types';

const station = { id: 'builtin-rai-radio-1', name: 'Rai Radio 1', streamUrl: 'https://example.com/1.mp3' } as Station;
const ev = (name: string, hour: string, duration: string, date = '05/12/2026') => ({ name, date, hour, duration });

const DAYS: RaiGuideDay[] = [
  {
    events: [
      ev('GR1 SPORT', '08:25', '00:05:00'),
      ev('SABATO SPORT', '14:05', '00:45:00'),
      ev('TUTTO IL CALCIO MINUTO PER MINUTO - SERIE B  SERIE A - ANTICIPO (MONZA - COMO)', '14:50', '02:10:00'),
      ev('segue SABATO SPORT', '17:07', '00:53:00'),
      ev('SERIE A - ANTICIPO CAMPIONATO (FROSINONE - INTER)', '18:00', '01:52:00'),
      ev('SERIE A - ANTICIPO CAMPIONATO (NAPOLI - LECCE)', 'late', '01:50:00'),
    ],
  },
  { events: [ev('TUTTO IL CALCIO MINUTO PER MINUTO - SERIE A', '14:50', '02:10:00', '06/12/2026'), ev('SERIE A - ANTICIPO CAMPIONATO (FROSINONE - INTER)', '18:00', '01:52:00')] },
  {},
];

describe('zonedMs', () => {
  it('reads a wall-clock time in its zone, winter and summer', () => {
    expect(zonedMs(2026, 12, 5, 18, 0, 'Europe/Rome')).toBe(Date.parse('2026-12-05T17:00:00Z'));
    expect(zonedMs(2026, 7, 5, 18, 0, 'Europe/Rome')).toBe(Date.parse('2026-07-05T16:00:00Z'));
  });
});

describe('raiSportEvent', () => {
  it('takes the fixture out of the brackets and the league before it', () => {
    expect(raiSportEvent('SERIE A - ANTICIPO CAMPIONATO (FROSINONE - INTER)')).toEqual({ title: 'Frosinone – Inter', subtitle: 'Serie A' });
    expect(raiSportEvent('TUTTO IL CALCIO MINUTO PER MINUTO - SERIE B  SERIE A - ANTICIPO (MONZA - COMO)')).toEqual({ title: 'Monza – Como', subtitle: 'Serie A' });
  });

  it('lists the conference show as itself, and nothing else', () => {
    expect(raiSportEvent('TUTTO IL CALCIO MINUTO PER MINUTO - SERIE A')).toEqual({ title: 'Tutto il calcio minuto per minuto', subtitle: 'Serie A' });
    expect(raiSportEvent('SABATO SPORT')).toBeNull();
    expect(raiSportEvent('GR1 SPORT')).toBeNull();
    expect(raiSportEvent('')).toBeNull();
  });
});

describe('raiSportGames', () => {
  it('lists the football broadcasts in time order, once each', () => {
    const games = raiSportGames(DAYS, station);
    expect(games.map((g) => [g.title, g.subtitle, g.sport])).toEqual([
      ['Monza – Como', 'Serie A', 'football'],
      ['Frosinone – Inter', 'Serie A', 'football'],
      ['Tutto il calcio minuto per minuto', 'Serie A', 'football'],
    ]);
    expect(games[1].from).toBe(Date.parse('2026-12-05T17:00:00Z'));
    expect(games[1].to).toBe(Date.parse('2026-12-05T18:52:00Z'));
  });
});

describe('raiSportDates', () => {
  it('counts days in Rome time', () => {
    expect(raiSportDates(Date.parse('2026-12-01T23:30:00Z'), 2)).toEqual(['02-12-2026', '03-12-2026']);
  });
});
