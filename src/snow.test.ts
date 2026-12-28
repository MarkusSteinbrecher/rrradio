import { describe, expect, it } from 'vitest';
import { flakeCount } from './snow';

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
