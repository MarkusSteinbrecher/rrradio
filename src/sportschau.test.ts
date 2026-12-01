import { describe, expect, it } from 'vitest';
import type { Station } from './types';
import { liveSportItems, parseSportschau, searchSportItems, sportEventMatches, sportschauChannel, sportschauSchedule, whenLabel, type SportschauResponse } from './sportschau';

const DATA: SportschauResponse = {
  events: [
    { channel: 'liga2spiel1', title: 'Bayern München gegen Hertha BSC', subtitle: 'DFB-Pokal', start: '2026-12-01T19:30:00.000Z', end: '2026-12-01T22:55:00.000Z' },
    { channel: 'liga1spiel1', title: 'VfB Stuttgart gegen Dynamo Dresden', subtitle: 'DFB-Pokal', start: '2026-12-01T16:45:00.000Z', end: '2026-12-01T20:10:00.000Z' },
    { channel: 'liga1spiel1', title: 'Bayer Leverkusen gegen RB Leipzig', subtitle: 'DFB-Pokal', start: '2026-12-02T16:45:00.000Z', end: '2026-12-02T20:10:00.000Z' },
    { channel: 'liga1spiel1', title: '', start: '2026-12-03T16:45:00.000Z', end: '2026-12-03T20:10:00.000Z' },
    { channel: 'liga1spiel1', title: 'bad times', start: 'soon', end: 'later' },
  ],
};
const at = (iso: string): number => Date.parse(iso);

describe('sportschauChannel', () => {
  it('reads the channel off a catalog stream address', () => {
    expect(sportschauChannel('https://wdr-sportschau-liga1spiel7.icecastssl.wdr.de/wdr/sportschau/liga1spiel7/mp3/high?file=.mp3')).toBe('liga1spiel7');
    expect(sportschauChannel('https://wdr-sportschau-liga2konferenz.icecastssl.wdr.de/wdr/sportschau/liga2konferenz/mp3/high')).toBe('liga2konferenz');
  });

  it('ignores every other stream', () => {
    expect(sportschauChannel('https://wdr-wdr2-rheinland.icecastssl.wdr.de/wdr/wdr2/rheinland/mp3/128/stream.mp3')).toBeNull();
    expect(sportschauChannel(undefined)).toBeNull();
  });
});

describe('parseSportschau', () => {
  it('shows the game that is on', () => {
    expect(parseSportschau(DATA, 'liga1spiel1', at('2026-12-01T18:00:00Z'))).toEqual({
      raw: '',
      program: { name: 'VfB Stuttgart gegen Dynamo Dresden', subtitle: 'DFB-Pokal' },
    });
  });

  it('shows the next game with its start time while the channel is idle', () => {
    const parsed = parseSportschau(DATA, 'liga1spiel1', at('2026-12-01T21:00:00Z'), 'en-GB');
    expect(parsed?.program?.name).toBe('Next: Bayer Leverkusen gegen RB Leipzig');
    expect(parsed?.program?.subtitle).toBe(`${whenLabel(at('2026-12-02T16:45:00Z'), 'en-GB')} · DFB-Pokal`);
    expect(parsed?.track).toBeUndefined();
  });

  it('answers null when the channel has nothing scheduled', () => {
    expect(parseSportschau(DATA, 'liga1spiel9', at('2026-12-01T18:00:00Z'))).toBeNull();
    expect(parseSportschau(DATA, 'liga1spiel1', at('2026-12-05T00:00:00Z'))).toBeNull();
    expect(parseSportschau({}, 'liga1spiel1')).toBeNull();
  });
});

describe('sportschauSchedule', () => {
  it('groups the channel games by day and drops finished ones', () => {
    const days = sportschauSchedule(DATA, 'liga1spiel1', at('2026-12-01T21:00:00Z'));
    expect(days).toHaveLength(1);
    expect(days?.[0].broadcasts).toEqual([
      { start: at('2026-12-02T16:45:00Z'), end: at('2026-12-02T20:10:00Z'), title: 'Bayer Leverkusen gegen RB Leipzig', subtitle: 'DFB-Pokal' },
    ]);
    const all = sportschauSchedule(DATA, 'liga1spiel1', at('2026-12-01T12:00:00Z'));
    expect(all?.flatMap((d) => d.broadcasts.map((b) => b.title))).toEqual([
      'VfB Stuttgart gegen Dynamo Dresden',
      'Bayer Leverkusen gegen RB Leipzig',
    ]);
  });

  it('answers null for a channel without games', () => {
    expect(sportschauSchedule(DATA, 'liga2spiel9', at('2026-12-01T12:00:00Z'))).toBeNull();
  });
});

describe('liveSportItems', () => {
  const st = (id: string, streamUrl: string, extra: Partial<Station> = {}): Station => ({ id, name: id, streamUrl, ...extra }) as Station;
  const url = (ch: string) => `https://wdr-sportschau-${ch}.icecastssl.wdr.de/wdr/sportschau/${ch}/mp3/high`;
  const stations = [
    st('music', 'https://example.com/stream'),
    st('spiel1', url('liga1spiel1')),
    st('zwei', 'https://example.com/other', { streams: [{ url: 'https://example.com/other' }, { url: url('liga2spiel1') }] }),
  ];
  const at = (iso: string) => Date.parse(iso);

  it('lists games on air first, then the ones starting within the window', () => {
    const items = liveSportItems(DATA, stations, at('2026-12-01T17:00:00Z'));
    expect(items.map((i) => [i.station.id, i.live, i.event.title])).toEqual([
      ['spiel1', true, 'VfB Stuttgart gegen Dynamo Dresden'],
      ['zwei', false, 'Bayern München gegen Hertha BSC'],
      ['spiel1', false, 'Bayer Leverkusen gegen RB Leipzig'],
    ]);
  });

  it('leaves out finished games, games too far ahead and channels the catalog lacks', () => {
    expect(liveSportItems(DATA, stations, at('2026-11-29T12:00:00Z'))).toEqual([]);
    expect(liveSportItems(DATA, stations, at('2026-12-05T12:00:00Z'))).toEqual([]);
    expect(liveSportItems(DATA, [stations[0]], at('2026-12-01T17:00:00Z'))).toEqual([]);
    expect(liveSportItems({}, stations)).toEqual([]);
  });

  it('caps the number of cards', () => {
    expect(liveSportItems(DATA, stations, at('2026-12-01T17:00:00Z'), undefined, 2)).toHaveLength(2);
  });
});

describe('game search', () => {
  const st = (id: string, ch: string): Station =>
    ({ id, name: id, streamUrl: `https://wdr-sportschau-${ch}.icecastssl.wdr.de/wdr/sportschau/${ch}/mp3/high` }) as Station;
  const stations = [st('spiel1', 'liga1spiel1'), st('zwei', 'liga2spiel1')];
  const now = Date.parse('2026-12-01T17:00:00Z');
  const game = DATA.events![0];

  it('matches on teams and competition, whatever the case, accents or hyphens', () => {
    expect(sportEventMatches(game, 'DFB-Pokal')).toBe(true);
    expect(sportEventMatches(game, 'dfb pokal')).toBe(true);
    expect(sportEventMatches(game, 'bayern munchen')).toBe(true);
    expect(sportEventMatches(game, 'hertha pokal')).toBe(true);
    expect(sportEventMatches(game, 'dortmund')).toBe(false);
    expect(sportEventMatches(game, '  ')).toBe(false);
  });

  it('finds games beyond the rail window, on air first', () => {
    expect(searchSportItems(DATA, stations, 'pokal', Date.parse('2026-11-25T12:00:00Z')).map((i) => i.event.title)).toEqual([
      'VfB Stuttgart gegen Dynamo Dresden',
      'Bayern München gegen Hertha BSC',
      'Bayer Leverkusen gegen RB Leipzig',
    ]);
    expect(searchSportItems(DATA, stations, 'leipzig', now).map((i) => i.station.id)).toEqual(['spiel1']);
    expect(searchSportItems(DATA, stations, 'jazz', now)).toEqual([]);
  });
});

describe('whenLabel dates', () => {
  it('adds the date only for a game more than six days off', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    expect(whenLabel(Date.parse('2026-12-05T14:30:00Z'), 'en-GB', now)).not.toMatch(/Dec/);
    expect(whenLabel(Date.parse('2026-12-12T14:30:00Z'), 'en-GB', now)).toMatch(/12 Dec/);
  });
});
