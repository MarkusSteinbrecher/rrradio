import { describe, expect, it } from 'vitest';
import { rac1Games, type Rac1Response } from './rac1Sport';
import type { Station } from './types';

const stations: Record<string, Station> = {
  'es-rac1': { id: 'es-rac1', name: 'RAC1', streamUrl: 'https://example.com/rac1' } as Station,
};
const byId = (id: string) => stations[id];

const DATA: Rac1Response = {
  events: [
    { station: 'rac1', title: 'Barça – At. Madrid', subtitle: 'El Barça juga a RAC1', start: '2026-12-01T19:30:00.000Z', end: '2026-12-01T23:30:00.000Z' },
    { station: 'rac1plus', title: 'L’Espanyol juga a RAC+1', start: '2026-12-07T19:30:00.000Z', end: '2026-12-07T21:00:00.000Z' },
    { station: 'rac1', title: ' ', start: '2026-12-07T19:30:00.000Z', end: '2026-12-07T21:00:00.000Z' },
    { station: 'rac1', title: 'Bad – Times', start: 'soon', end: 'later' },
    { station: 'other', title: 'X – Y', start: '2026-12-07T19:30:00.000Z', end: '2026-12-07T21:00:00.000Z' },
  ],
};

describe('rac1Games', () => {
  it('pairs each game with its catalog station and skips what it cannot place', () => {
    const games = rac1Games(DATA, byId);
    expect(games.map((g) => [g.station.id, g.title, g.subtitle, g.sport])).toEqual([
      ['es-rac1', 'Barça – At. Madrid', 'El Barça juga a RAC1', 'football'],
    ]);
    expect(games[0].from).toBe(Date.parse('2026-12-01T19:30:00Z'));
  });

  it('copes with nothing', () => {
    expect(rac1Games({}, byId)).toEqual([]);
  });
});
