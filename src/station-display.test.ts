import { describe, expect, it } from 'vitest';
import {
  documentTitle,
  faviconClass,
  stationInitials,
  stationRowLabel,
} from './station-display';

describe('stationInitials', () => {
  it('takes the first letter of up to two words', () => {
    expect(stationInitials('Bayern 1')).toBe('B1');
    expect(stationInitials('Radio Eins')).toBe('RE');
    expect(stationInitials('BBC')).toBe('B');
  });

  it('uppercases', () => {
    expect(stationInitials('soma fm')).toBe('SF');
  });

  it('strips punctuation', () => {
    expect(stationInitials('FM-4')).toBe('F4');
    expect(stationInitials('98.8 Kiss FM')).toBe('98');
  });

  it('falls back to "··" when nothing usable', () => {
    expect(stationInitials('')).toBe('··');
    expect(stationInitials('!@#$%')).toBe('··');
  });

  it('caps at 2 letters', () => {
    expect(stationInitials('Three Word Title')).toBe('TW');
  });
});

describe('faviconClass', () => {
  it('returns "fav" for empty id', () => {
    expect(faviconClass('')).toBe('fav');
  });

  it('returns one of four broadcaster classes deterministically', () => {
    const c = faviconClass('bbc');
    expect(['fav', 'fav fav-bbc', 'fav fav-soma', 'fav fav-fip']).toContain(c);
  });

  it('the same id maps to the same class across calls', () => {
    expect(faviconClass('bbc')).toBe(faviconClass('bbc'));
    expect(faviconClass('builtin-fm4')).toBe(faviconClass('builtin-fm4'));
  });
});

describe('stationRowLabel', () => {
  it('names the action, the station and its country', () => {
    expect(stationRowLabel('FM4', 'Austria')).toBe('Play FM4, Austria');
    expect(stationRowLabel('FM4', 'Austria', 'pause')).toBe('Pause FM4, Austria');
    expect(stationRowLabel('FM4', 'Austria', 'select')).toBe('Select FM4, Austria');
  });

  it('leaves the country out when unknown', () => {
    expect(stationRowLabel('My stream', undefined)).toBe('Play My stream');
    expect(stationRowLabel('My stream', '  ')).toBe('Play My stream');
  });

  it('never yields a bare verb', () => {
    expect(stationRowLabel('', undefined)).toBe('Play station');
  });
});

describe('documentTitle', () => {
  const page = 'rrradio — Free Ad-Free Internet Radio Online (No Signup)';
  const np = (state: string, name = 'FM4') => ({ state, station: { name } });

  it('names the station while it plays', () => {
    expect(documentTitle(np('playing'), page)).toBe('FM4 · rrradio');
  });

  it('keeps the page title when nothing is on air', () => {
    for (const state of ['idle', 'loading', 'paused', 'error']) {
      expect(documentTitle(np(state), page)).toBe(page);
    }
    expect(documentTitle(np('idle', ''), page)).toBe(page);
  });

  it('restores a station landing page\'s own title', () => {
    const landing = 'FM4 — Listen Live | rrradio';
    expect(documentTitle(np('paused'), landing)).toBe(landing);
    expect(documentTitle(np('playing', 'Radio Swiss Jazz'), landing)).toBe('Radio Swiss Jazz · rrradio');
  });
});
