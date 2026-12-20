import { describe, expect, it } from 'vitest';
import { statsStationName } from './statsStation';

const catalog = new Set(['builtin-fm4', 'ch-radio-maria-schweiz']);
const inCatalog = (id: string): boolean => catalog.has(id);

describe('statsStationName', () => {
  it('names a catalog station', () => {
    expect(statsStationName({ id: 'builtin-fm4', name: 'FM4' }, inCatalog)).toBe('FM4');
  });

  it('never names a station the user added', () => {
    expect(
      statsStationName({ id: 'custom-3f2b8c1e-aaaa-4bbb-8ccc-123456789abc', name: 'Mum’s kitchen radio' }, inCatalog),
    ).toBeNull();
  });

  it('never names a Radio Browser result that is not in the catalog', () => {
    expect(
      statsStationName({ id: '9617a958-0601-11e8-ae97-52543be04c81', name: 'Some RB Station' }, inCatalog),
    ).toBeNull();
  });

  it('names nothing while the catalog has not loaded', () => {
    expect(statsStationName({ id: 'builtin-fm4', name: 'FM4' }, () => false)).toBeNull();
  });

  it('names nothing for an empty station', () => {
    expect(statsStationName({ id: '', name: '' }, () => true)).toBeNull();
    expect(statsStationName({ id: 'builtin-fm4', name: '' }, inCatalog)).toBeNull();
  });
});
