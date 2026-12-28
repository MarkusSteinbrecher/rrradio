import { describe, expect, it } from 'vitest';
import { makeBurst, sparkAlpha } from './fireworks';

describe('makeBurst', () => {
  it('starts every spark at the burst point, moving outwards', () => {
    const sparks = makeBurst(100, 50, 80, 0);
    expect(sparks).toHaveLength(30);
    for (const s of sparks) {
      expect([s.x, s.y, s.age]).toEqual([100, 50, 0]);
      expect(Math.hypot(s.vx, s.vy)).toBeGreaterThan(0);
    }
  });
});

describe('sparkAlpha', () => {
  it('fades in from nothing and out to nothing', () => {
    expect(sparkAlpha(0, 2)).toBe(0);
    expect(sparkAlpha(0.15, 2)).toBeGreaterThan(0.7);
    expect(sparkAlpha(1.5, 2)).toBeLessThan(sparkAlpha(0.5, 2));
    expect(sparkAlpha(2, 2)).toBe(0);
  });
});
