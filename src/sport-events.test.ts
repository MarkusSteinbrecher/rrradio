import { describe, expect, it } from 'vitest';
import { liveSportItems, searchSportItems, sportGameMatches, sportLabel, whenLabel, type SportGame } from './sport-events';
import type { Station } from './types';

const st = (id: string): Station => ({ id, name: id, streamUrl: `https://example.com/${id}` }) as Station;
const at = (iso: string) => Date.parse(iso);
const game = (title: string, from: string, to: string, extra: Partial<SportGame> = {}): SportGame => ({
  title,
  sport: 'football',
  station: st('a'),
  from: at(from),
  to: at(to),
  ...extra,
});

const GAMES: SportGame[] = [
  game('Bayern München gegen Hertha BSC', '2026-12-01T19:30:00Z', '2026-12-01T22:55:00Z', { subtitle: 'DFB-Pokal', station: st('zwei') }),
  game('VfB Stuttgart gegen Dynamo Dresden', '2026-12-01T16:45:00Z', '2026-12-01T20:10:00Z', { subtitle: 'DFB-Pokal' }),
  game('Bayer Leverkusen gegen RB Leipzig', '2026-12-02T16:45:00Z', '2026-12-02T20:10:00Z', { subtitle: 'DFB-Pokal' }),
  game('V-cup, langrenn', '2026-12-12T12:00:00Z', '2026-12-12T13:40:00Z', { subtitle: 'Sprint, finale', sport: 'winter', station: st('nrk') }),
  game('Aalesund – Bodø/Glimt', '2026-12-05T17:00:00Z', '2026-12-05T19:00:00Z', { subtitle: '4-4-2 Radiosporten', station: st('nrk') }),
];
const now = at('2026-12-01T17:00:00Z');

describe('liveSportItems', () => {
  it('lists games on air first, then the ones starting within the window', () => {
    expect(liveSportItems(GAMES, now).map((i) => [i.station.id, i.live, i.title])).toEqual([
      ['a', true, 'VfB Stuttgart gegen Dynamo Dresden'],
      ['zwei', false, 'Bayern München gegen Hertha BSC'],
      ['a', false, 'Bayer Leverkusen gegen RB Leipzig'],
    ]);
  });

  it('leaves out finished games and games too far ahead, and caps the cards', () => {
    expect(liveSportItems(GAMES, at('2026-11-29T12:00:00Z'))).toEqual([]);
    expect(liveSportItems(GAMES, at('2026-12-20T12:00:00Z'))).toEqual([]);
    expect(liveSportItems([], now)).toEqual([]);
    expect(liveSportItems(GAMES, now, undefined, 2)).toHaveLength(2);
  });
});

describe('game search', () => {
  it('matches on teams, competition and sport, whatever the case, accents or hyphens', () => {
    expect(sportGameMatches(GAMES[0], 'DFB-Pokal')).toBe(true);
    expect(sportGameMatches(GAMES[0], 'dfb pokal')).toBe(true);
    expect(sportGameMatches(GAMES[0], 'bayern munchen')).toBe(true);
    expect(sportGameMatches(GAMES[0], 'hertha pokal')).toBe(true);
    expect(sportGameMatches(GAMES[0], 'Fußball')).toBe(true);
    expect(sportGameMatches(GAMES[0], 'dortmund')).toBe(false);
    expect(sportGameMatches(GAMES[0], '  ')).toBe(false);
    expect(sportGameMatches(GAMES[4], 'bodo glimt')).toBe(true);
    expect(sportGameMatches(GAMES[3], 'winter sports')).toBe(true);
    expect(sportGameMatches(GAMES[3], 'football')).toBe(false);
    const serieA = game('Bologna – Roma', '2026-12-04T19:45:00Z', '2026-12-04T21:35:00Z', { subtitle: 'Serie A' });
    const serierunde = game('4-4-2 Radiosporten', '2026-12-06T15:20:00Z', '2026-12-06T16:00:00Z', { subtitle: 'Før 29. serierunde, alle kamper' });
    expect(sportGameMatches(serieA, 'serie a')).toBe(true);
    expect(sportGameMatches(serierunde, 'serie a')).toBe(false);
    expect(sportGameMatches(GAMES[0], 'ayern')).toBe(false);
  });

  it('finds games beyond the rail window, on air first', () => {
    expect(searchSportItems(GAMES, 'pokal', at('2026-11-25T12:00:00Z')).map((i) => i.title)).toEqual([
      'VfB Stuttgart gegen Dynamo Dresden',
      'Bayern München gegen Hertha BSC',
      'Bayer Leverkusen gegen RB Leipzig',
    ]);
    expect(searchSportItems(GAMES, 'langrenn', now).map((i) => i.station.id)).toEqual(['nrk']);
    expect(searchSportItems(GAMES, 'football', now)).toHaveLength(4);
    expect(searchSportItems(GAMES, 'jazz', now)).toEqual([]);
  });
});

describe('labels', () => {
  it('names the sport', () => {
    expect(sportLabel('winter')).toBe('Winter sports');
    expect(sportLabel('other')).toBe('Sport');
  });

  it('adds the date only for a game more than six days off', () => {
    const noon = at('2026-12-01T12:00:00Z');
    expect(whenLabel(at('2026-12-05T14:30:00Z'), 'en-GB', noon)).not.toMatch(/Dec/);
    expect(whenLabel(at('2026-12-12T14:30:00Z'), 'en-GB', noon)).toMatch(/12 Dec/);
  });
});
