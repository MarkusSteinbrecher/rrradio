import { describe, expect, it } from 'vitest';
import type { Station } from './types';
import { whenLabel } from './sport-events';
import { parseSportschau, sportschauChannel, sportschauGames, sportschauSchedule, type SportschauResponse } from './sportschau';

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

describe('sportschauGames', () => {
  const st = (id: string, streamUrl: string, extra: Partial<Station> = {}): Station => ({ id, name: id, streamUrl, ...extra }) as Station;
  const url = (ch: string) => `https://wdr-sportschau-${ch}.icecastssl.wdr.de/wdr/sportschau/${ch}/mp3/high`;
  const stations = [
    st('music', 'https://example.com/stream'),
    st('spiel1', url('liga1spiel1')),
    st('zwei', 'https://example.com/other', { streams: [{ url: 'https://example.com/other' }, { url: url('liga2spiel1') }] }),
  ];

  it('pairs each game with the station on its channel, also through a stream variant', () => {
    const games = sportschauGames(DATA, stations);
    expect(games.map((g) => [g.station.id, g.title, g.subtitle, g.sport])).toEqual([
      ['zwei', 'Bayern München gegen Hertha BSC', 'DFB-Pokal', 'football'],
      ['spiel1', 'VfB Stuttgart gegen Dynamo Dresden', 'DFB-Pokal', 'football'],
      ['spiel1', 'Bayer Leverkusen gegen RB Leipzig', 'DFB-Pokal', 'football'],
    ]);
    expect(games[0].from).toBe(Date.parse('2026-12-01T19:30:00Z'));
    expect(games[0].to).toBe(Date.parse('2026-12-01T22:55:00Z'));
  });

  it('leaves out games on channels the catalog lacks, and bad rows', () => {
    expect(sportschauGames(DATA, [stations[0]])).toEqual([]);
    expect(sportschauGames({}, stations)).toEqual([]);
  });
});
