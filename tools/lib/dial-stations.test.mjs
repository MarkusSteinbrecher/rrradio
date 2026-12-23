import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { joinDialStations } from './dial-stations.mjs';

const IOS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ios');
const picks = JSON.parse(readFileSync(join(IOS, 'dial-stations.json'), 'utf8'));

describe('joinDialStations', () => {
  const catalog = [{ id: 'a', streamUrl: 'https://a.example/1' }, { id: 'b', streamUrl: 'https://b.example/1' }];

  it('takes the stream from the catalog unless the pick sets one', () => {
    const out = joinDialStations([{ id: 'a' }, { id: 'b', stream: 'https://b.example/2' }], catalog);
    expect(out.map((s) => s.stream)).toEqual(['https://a.example/1', 'https://b.example/2']);
  });

  it('leaves out a station that is no longer in the catalog', () => {
    expect(joinDialStations([{ id: 'gone' }, { id: 'a' }], catalog).map((s) => s.id)).toEqual(['a']);
  });
});

// Shape only: whether a pick is still in the catalog is not asserted, because
// the catalog changes automatically and the build already copes with it.
describe('ios/dial-stations.json', () => {
  it('has unique ids, one station per time zone, and valid fields', () => {
    expect(new Set(picks.map((p) => p.id)).size).toBe(picks.length);
    expect(new Set(picks.map((p) => p.tz)).size).toBe(picks.length);
    for (const p of picks) {
      expect(p.name && p.city && p.kind, p.id).toBeTruthy();
      expect(() => new Intl.DateTimeFormat('en-GB', { timeZone: p.tz }), p.id).not.toThrow();
      expect(existsSync(join(IOS, 'dial-logos', p.logo)), p.id).toBe(true);
      if (p.stream) expect(p.stream, p.id).toMatch(/^https:/);
    }
  });
});
