import { describe, expect, it } from 'vitest';
import { listenerFigures } from './listeners';

describe('listenerFigures', () => {
  it('shows dashes worth of nulls when the Worker gave nothing', () => {
    const f = listenerFigures(null);
    expect(f.map((x) => x.key)).toEqual(['plays', 'visits', 'stations']);
    expect(f.every((x) => x.value === null)).toBe(true);
    expect(f[0].title).toBe('Plays, last 7 days');
  });

  it('splits plays into web and iOS and adds downloads when known', () => {
    const f = listenerFigures({
      range_days: 7,
      days: ['2026-12-19'],
      totals: { total: 900 },
      top_stations: { items: [], total: 1200, distinct_stations: 80 },
      platforms: {
        totals: { all: 1200, ios: 200 },
        distinct: { all: 85, ios: 20, web: 70 },
        plays_per_day: { all: [1200], ios: [200] },
        stations: [],
      },
      app_store: { downloads: 3210, through: '2026-12-18' },
    });
    expect(f.map((x) => [x.key, x.value])).toEqual([
      ['plays', 1200],
      ['visits', 900],
      ['stations', 85],
      ['downloads', 3210],
    ]);
    expect(f[0].sub).toBe('Web 1,000 · iOS 200');
  });

  it('falls back to the undivided count from an older Worker', () => {
    const f = listenerFigures({ top_stations: { items: [], total: 50, distinct_stations: 9 } });
    expect(f[0].value).toBe(50);
    expect(f[0].sub).toBe('Web and iOS app');
    expect(f[2].value).toBe(9);
  });
});
