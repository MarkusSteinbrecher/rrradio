import { describe, expect, it } from 'vitest';
import { flakeCount, isSnowSeason } from './snow';

describe('isSnowSeason', () => {
  it('covers 1 December through 6 January', () => {
    expect(isSnowSeason(new Date(2026, 10, 30))).toBe(false);
    expect(isSnowSeason(new Date(2026, 11, 1))).toBe(true);
    expect(isSnowSeason(new Date(2026, 11, 24))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 6))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 7))).toBe(false);
    expect(isSnowSeason(new Date(2026, 6, 15))).toBe(false);
  });
});

describe('flakeCount', () => {
  it('is zero for a canvas with no size', () => {
    expect(flakeCount(0, 88, 4000)).toBe(0);
  });
  it('scales with area and stays within its bounds', () => {
    expect(flakeCount(400, 88, 4000)).toBe(9);
    expect(flakeCount(100, 50, 4000)).toBe(6);
    expect(flakeCount(4000, 3000, 14000)).toBe(90);
  });
});
