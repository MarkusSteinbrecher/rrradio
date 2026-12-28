import { describe, expect, it } from 'vitest';
import { currentSeason, pixelNumberPath, seasonOn, yearWelcomed } from './season';

describe('seasonOn', () => {
  it('is Christmas from 1 to 30 December', () => {
    expect(seasonOn(new Date(2026, 10, 30))).toBeNull();
    expect(seasonOn(new Date(2026, 11, 1))).toBe('christmas');
    expect(seasonOn(new Date(2026, 11, 30, 23, 59))).toBe('christmas');
  });
  it('is New Year from 31 December through 6 January', () => {
    expect(seasonOn(new Date(2026, 11, 31, 0, 0))).toBe('newyear');
    expect(seasonOn(new Date(2027, 0, 6, 23, 59))).toBe('newyear');
    expect(seasonOn(new Date(2027, 0, 7))).toBeNull();
  });
});

describe('currentSeason', () => {
  it('lets the URL force a season', () => {
    const july = new Date(2026, 6, 15);
    expect(currentSeason(july, '')).toBeNull();
    expect(currentSeason(july, '?newyear')).toBe('newyear');
    expect(currentSeason(new Date(2026, 11, 31), '?snow')).toBe('christmas');
  });
});

describe('yearWelcomed', () => {
  it('is the next year in December and the current one in January', () => {
    expect(yearWelcomed(new Date(2026, 11, 31))).toBe(2027);
    expect(yearWelcomed(new Date(2027, 0, 1))).toBe(2027);
  });
});

describe('pixelNumberPath', () => {
  it('draws one square per lit pixel, digits four units apart', () => {
    expect(pixelNumberPath(1).match(/M/g)).toHaveLength(8);
    expect(pixelNumberPath(27)).toContain('M4 0h1v1h-1z');
  });
});
