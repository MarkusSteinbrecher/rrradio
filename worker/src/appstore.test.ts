/**
 * App Store download count: report parsing, the ES256 token, and the
 * scheduled sync against FakeD1 with `globalThis.fetch` stubbed.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import type { Env } from './env';
import {
  MAX_DAYS_PER_RUN,
  appStoreToken,
  appStoreTotals,
  reportUnits,
  syncAppStoreDownloads,
} from './appstore';
import { FakeD1 } from './test-d1';

const APP = '6767256355';
const NOW = Date.parse('2026-12-06T17:17:00Z');

const HEADER = [
  'Provider', 'Provider Country', 'SKU', 'Developer', 'Title', 'Version',
  'Product Type Identifier', 'Units', 'Developer Proceeds', 'Begin Date', 'End Date',
  'Customer Currency', 'Country Code', 'Currency of Proceeds', 'Apple Identifier',
].join('\t');

function row(type: string, units: number, appId = APP, country = 'DE'): string {
  return ['APPLE', 'US', 'rrradio', 'Dev', 'rrradio', '1.1', type, units, 0, '12/05/2026', '12/05/2026', 'EUR', country, 'EUR', appId].join('\t');
}
const report = (...rows: string[]): string => [HEADER, ...rows].join('\n') + '\n';

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

let pem: string;
let publicKey: CryptoKey;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  publicKey = pair.publicKey;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  const b64 = btoa(String.fromCharCode(...der));
  pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
});

let db: FakeD1;
let env: Env;
let calls: URL[];
beforeEach(() => {
  db = new FakeD1();
  calls = [];
  env = {
    GOATCOUNTER_SITE: 'x.goatcounter.com',
    GOATCOUNTER_TOKEN: 't',
    ADMIN_TOKEN: 'a',
    ALLOWED_ORIGIN: 'https://rrradio.org',
    DB: db.asD1(),
    IOS_APP_ID: APP,
    ASC_ISSUER_ID: 'issuer',
    ASC_KEY_ID: 'KEY123',
    ASC_PRIVATE_KEY: pem,
    ASC_VENDOR_NUMBER: '8000',
  };
});
afterEach(() => vi.unstubAllGlobals());

/** Apple answering per report date; a missing date is a 404. */
function stubApple(byDay: Record<string, string | number>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url);
      expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      const answer = byDay[url.searchParams.get('filter[reportDate]') ?? ''];
      if (answer === undefined) return new Response('{"errors":[]}', { status: 404 });
      if (typeof answer === 'number') return new Response('nope', { status: answer });
      return new Response(await gzip(answer), { status: 200, headers: { 'Content-Type': 'application/a-gzip' } });
    }),
  );
}

describe('reportUnits', () => {
  it('sums this app per country and kind and nothing else', () => {
    const tsv = report(
      row('1F', 12),
      row('1', 3),
      row('1T', 1, APP, 'at'),
      row('7F', 40), // update
      row('3F', 9), // redownload
      row('IA1', 5), // in-app purchase
      row('1F', 99, '1234567890'), // another app
    );
    expect(reportUnits(tsv, APP)).toEqual([
      { country: 'DE', kind: 'download', units: 15 },
      { country: 'AT', kind: 'download', units: 1 },
      { country: 'DE', kind: 'update', units: 40 },
      { country: 'DE', kind: 'redownload', units: 9 },
    ]);
  });
  it('is empty for a report without the app', () => {
    expect(reportUnits(report(row('1F', 5, '1')), APP)).toEqual([]);
  });
  it('refuses a report without the expected columns', () => {
    expect(() => reportUnits('A\tB\n1\t2\n', APP)).toThrow(/columns/);
  });
});

describe('appStoreToken', () => {
  it('is an ES256 token Apple can verify', async () => {
    const token = await appStoreToken(
      { issuerId: 'issuer', keyId: 'KEY123', privateKey: pem, vendorNumber: '8000' },
      NOW,
    );
    const [head, body, sig] = token.split('.');
    const decode = (s: string): Uint8Array =>
      Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const json = (s: string): unknown => JSON.parse(new TextDecoder().decode(decode(s)));
    expect(json(head)).toEqual({ alg: 'ES256', kid: 'KEY123', typ: 'JWT' });
    const iat = Math.floor(NOW / 1000);
    expect(json(body)).toEqual({ iss: 'issuer', iat, exp: iat + 600, aud: 'appstoreconnect-v1' });
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      decode(sig),
      new TextEncoder().encode(`${head}.${body}`),
    );
    expect(ok).toBe(true);
  });
});

describe('syncAppStoreDownloads', () => {
  it('does nothing without the secrets', async () => {
    stubApple({});
    expect(await syncAppStoreDownloads({ ...env, ASC_PRIVATE_KEY: undefined }, NOW)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('stores the missing days, newest first, a batch per run', async () => {
    stubApple({ '2026-12-05': report(row('1F', 7)), '2026-12-04': report(row('1F', 5), row('7F', 30)) });
    const r = await syncAppStoreDownloads(env, NOW);
    expect(calls).toHaveLength(MAX_DAYS_PER_RUN);
    expect(calls[0].searchParams.get('filter[reportDate]')).toBe('2026-12-05');
    expect(calls[0].searchParams.get('filter[vendorNumber]')).toBe('8000');
    expect(db.downloads.get('2026-12-05')).toBe(7);
    expect(db.downloads.get('2026-12-04')).toBe(5);
    // 404 on a recent day: left for the next run. On an old one: zero.
    expect(db.downloads.has('2026-12-03')).toBe(false);
    expect(db.downloads.get('2026-11-20')).toBe(0);
    expect(r).toEqual({ stored: MAX_DAYS_PER_RUN - 3, skipped: 3 });
    const totals = await appStoreTotals(env);
    expect(totals).toMatchObject({
      downloads: 12,
      redownloads: 0,
      updates: 30,
      through: '2026-12-05',
      since: '2026-12-04',
      recent: { days: 30, downloads: 12, redownloads: 0, updates: 30, deletions: 0 },
      deletions_tracked: false,
      countries: [{ code: 'DE', downloads: 12, redownloads: 0 }],
    });
    expect(totals?.per_day).toHaveLength(30);
    expect(totals?.per_day.slice(-2)).toEqual([
      { day: '2026-12-04', downloads: 5, redownloads: 0, updates: 30, deletions: 0 },
      { day: '2026-12-05', downloads: 7, redownloads: 0, updates: 0, deletions: 0 },
    ]);
  });

  it('fetches again the days stored before the per-country rows', async () => {
    db.downloads.set('2026-12-05', 7);
    db.plainDays.add('2026-12-05');
    stubApple({ '2026-12-05': report(row('1F', 7), row('1F', 2, APP, 'CH'), row('3F', 4)) });
    await syncAppStoreDownloads(env, NOW);
    expect(calls[0].searchParams.get('filter[reportDate]')).toBe('2026-12-05');
    expect(db.downloads.get('2026-12-05')).toBe(9);
    expect(db.plainDays.has('2026-12-05')).toBe(false);
    // A second fetch of the day replaces its rows instead of adding to them.
    db.plainDays.add('2026-12-05');
    await syncAppStoreDownloads(env, NOW);
    expect(db.units.filter((u) => u.day === '2026-12-05')).toHaveLength(3);
    expect((await appStoreTotals(env))?.countries).toEqual([
      { code: 'DE', downloads: 7, redownloads: 4 },
      { code: 'CH', downloads: 2, redownloads: 0 },
    ]);
  });

  it('asks Apple nothing once every day is stored', async () => {
    stubApple({});
    for (let back = 1; back <= 364; back++) {
      db.downloads.set(new Date(NOW - back * 86_400_000).toISOString().slice(0, 10), 1);
    }
    expect(await syncAppStoreDownloads(env, NOW)).toEqual({ stored: 0, skipped: 0 });
    expect(calls).toHaveLength(0);
  });

  it('stops on an Apple error and keeps what it had', async () => {
    stubApple({ '2026-12-05': report(row('1F', 7)), '2026-12-04': 401 });
    await expect(syncAppStoreDownloads(env, NOW)).rejects.toThrow(/HTTP 401/);
    expect([...db.downloads.keys()]).toEqual(['2026-12-05']);
  });
});

describe('appStoreTotals', () => {
  it('is null before anything is stored', async () => {
    expect(await appStoreTotals(env)).toBeNull();
  });
});

describe('scheduled', () => {
  it('runs the sync', async () => {
    stubApple({ '2026-12-05': report(row('1F', 2)) });
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
    await worker.scheduled({} as ScheduledController, env, ctx);
    await Promise.all(pending);
    vi.useRealTimers();
    expect(db.downloads.get('2026-12-05')).toBe(2);
  });
});
