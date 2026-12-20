import { describe, expect, it } from 'vitest';
import { appStoreView, listenerCharts, listenerCountries, listenerFigures } from './listeners';

describe('listenerFigures', () => {
  it('shows dashes worth of nulls when the Worker gave nothing', () => {
    const f = listenerFigures(null);
    expect(f.map((x) => x.key)).toEqual(['plays', 'plays-long', 'visits', 'stations']);
    expect(f.every((x) => x.value === null)).toBe(true);
    expect(f[0].title).toBe('Plays, last 7 days');
  });

  it('splits plays into web and iOS and adds downloads when known', () => {
    const f = listenerFigures({
      range_days: 7,
      days: ['2026-12-19'],
      totals: { total: 900, total_events: 300 },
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
      ['plays-long', null],
      ['visits', 600],
      ['stations', 85],
      ['downloads', 3210],
    ]);
    expect(f[0].sub).toBe('Web 1,000 · iOS 200');
  });

  it('falls back to the undivided count from an older Worker', () => {
    const f = listenerFigures({ top_stations: { items: [], total: 50, distinct_stations: 9 } });
    expect(f[0].value).toBe(50);
    expect(f[0].sub).toBe('Web and iOS app');
    expect(f[3].value).toBe(9);
  });

  it('shapes the per-day and top-station charts', () => {
    const c = listenerCharts({
      days: ['2026-12-19', '2026-12-20'],
      top_stations: { items: [], total: 30, distinct_stations: 2 },
      platforms: {
        totals: { all: 30, ios: 10 },
        distinct: { all: 2, ios: 1, web: 2 },
        plays_per_day: { all: [20, 10], ios: [4, 6] },
        stations: [
          { name: 'B', count: 10, ios: 10 },
          { name: 'A', count: 20, ios: 0 },
        ],
      },
    });
    expect(c.split).toBe(true);
    expect(c.days).toEqual([
      { day: '2026-12-19', label: '19', web: 16, ios: 4 },
      { day: '2026-12-20', label: '20', web: 4, ios: 6 },
    ]);
    expect(c.stations).toEqual([
      { name: 'A', web: 20, ios: 0 },
      { name: 'B', web: 0, ios: 10 },
    ]);
  });

  it('gives empty charts when the Worker gave nothing', () => {
    expect(listenerCharts(null)).toEqual({ split: false, days: [], stations: [] });
  });

  it('splits listener countries into web and iOS', () => {
    const c = listenerCountries({
      locations: { items: [{ code: 'de', name: 'Germany', count: 10 }, { code: 'US', name: 'United States', count: 30 }] },
      locations_ios: { items: [{ code: 'US', name: 'United States', count: 12 }] },
    });
    expect(c).toEqual({
      split: true,
      items: [
        { cc: 'US', web: 18, ios: 12 },
        { cc: 'DE', web: 10, ios: 0 },
      ],
    });
  });

  it('has no country list without the Worker, and no split without iOS countries', () => {
    expect(listenerCountries(null)).toBeNull();
    expect(listenerCountries({ locations: { items: [{ code: 'CH', name: 'Switzerland', count: 3 }] } })).toEqual({
      split: false,
      items: [{ cc: 'CH', web: 3, ios: 0 }],
    });
  });

  it('adds the longer-window plays total from a second payload', () => {
    const f = listenerFigures(null, 7, {
      range_days: 30,
      top_stations: { items: [], total: 3389, distinct_stations: 0 },
      platforms: {
        totals: { all: 3405, ios: 1071 },
        distinct: { all: 0, ios: 0, web: 0 },
        plays_per_day: { all: [], ios: [] },
        stations: [],
      },
    });
    expect(f[1]).toEqual({
      key: 'plays-long',
      title: 'Plays, last 30 days',
      value: 3405,
      sub: 'Web 2,334 · iOS 1,071',
      split: { web: 2334, ios: 1071 },
    });
  });
});

describe('appStoreView', () => {
  it('is null until the Worker sends the per-day detail', () => {
    expect(appStoreView(null)).toBeNull();
    expect(appStoreView({ app_store: { downloads: 10, through: '2026-12-18' } })).toBeNull();
  });

  it('keeps the days and drops countries Apple did not name', () => {
    const payload = {
      app_store: {
        downloads: 40,
        redownloads: 6,
        through: '2026-12-18',
        since: '2026-11-30',
        recent: { days: 30, downloads: 12, redownloads: 3, updates: 20 },
        per_day: [{ day: '2026-12-18', downloads: 12, redownloads: 3, updates: 20 }],
        countries: [
          { code: 'AT', downloads: 4, redownloads: 1 },
          { code: 'ZZ', downloads: 6 },
          { code: 'DE', downloads: 30, redownloads: 5 },
        ],
      },
    };
    const v = appStoreView(payload);
    expect(v?.countries).toEqual([
      { cc: 'DE', total: 35, first: 30, again: 5 },
      { cc: 'AT', total: 5, first: 4, again: 1 },
    ]);
    expect(v?.days).toHaveLength(1);
    const tile = listenerFigures(payload).find((f) => f.key === 'downloads');
    expect(tile?.value).toBe(46);
    expect(tile?.sub).toBe('since 30 Nov 2026 · 15 in the last 30 days');
  });
});

describe('the Web / iOS legend filter', () => {
  const payload = {
    days: ['2026-12-19'],
    top_stations: { items: [], total: 10, distinct_stations: 2 },
    platforms: {
      totals: { all: 10, ios: 4 },
      distinct: { all: 2, ios: 1, web: 2 },
      plays_per_day: { all: [10], ios: [4] },
      stations: [
        { name: 'A', count: 6, ios: 0 },
        { name: 'B', count: 4, ios: 4 },
      ],
    },
    locations: { items: [{ code: 'CH', name: 'Switzerland', count: 5 }, { code: 'DE', name: 'Germany', count: 3 }] },
    locations_ios: { items: [{ code: 'DE', name: 'Germany', count: 3 }] },
  };

  it('keeps one side of the plays', () => {
    const ios = listenerCharts(payload, 10, 'ios');
    expect(ios.days[0]).toMatchObject({ web: 0, ios: 4 });
    expect(ios.stations).toEqual([{ name: 'B', web: 0, ios: 4 }]);
    expect(listenerCharts(payload, 10, 'web').stations).toEqual([{ name: 'A', web: 6, ios: 0 }]);
  });

  it('drops countries with nothing on that side', () => {
    expect(listenerCountries(payload, 'ios')?.items).toEqual([{ cc: 'DE', web: 0, ios: 3 }]);
    expect(listenerCountries(payload, 'web')?.items).toEqual([{ cc: 'CH', web: 5, ios: 0 }]);
  });
});
