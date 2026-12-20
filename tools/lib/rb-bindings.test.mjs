import { describe, expect, it } from 'vitest';
import { computeRbBindings } from './rb-bindings.mjs';

const U1 = '399b7c2a-6680-11e8-b15b-52543be04c81';
const U2 = '11111111-1111-1111-1111-111111111111';
const U3 = '22222222-2222-2222-2222-222222222222';

describe('computeRbBindings', () => {
  it('maps a published bound station by its uuid', () => {
    const map = computeRbBindings(
      [{ id: 'pl-rmf-fm', status: 'working', stationuuid: U1 }],
      ['pl-rmf-fm'],
    );
    expect(map).toEqual({ [U1]: 'pl-rmf-fm' });
  });

  it('skips unpublished statuses, unbound stations and ids missing from the catalog', () => {
    const map = computeRbBindings(
      [
        { id: 'a', status: 'broken', stationuuid: U1 },
        { id: 'b', status: 'working' },
        { id: 'c', status: 'icy-only', stationuuid: U2 },
        { id: 'd', status: 'stream-only', stationuuid: U3 },
      ],
      ['a', 'b', 'd'],
    );
    expect(map).toEqual({ [U3]: 'd' });
  });

  it('points a collapsed station at the canonical id it publishes under', () => {
    const map = computeRbBindings(
      [
        { id: 'folded', status: 'working', stationuuid: U1 },
        { id: 'keeper', status: 'working', stationuuid: U2 },
      ],
      ['keeper'],
      [{ canonicalId: 'keeper', members: [{ id: 'folded' }, { id: 'keeper' }] }],
    );
    expect(map).toEqual({ [U1]: 'keeper', [U2]: 'keeper' });
  });

  it('lowercases uuids and sorts the output', () => {
    const map = computeRbBindings(
      [
        { id: 'z', status: 'working', stationuuid: U3 },
        { id: 'y', status: 'working', stationuuid: U1.toUpperCase() },
      ],
      ['y', 'z'],
    );
    expect(Object.keys(map)).toEqual([U3, U1].sort());
  });
});
