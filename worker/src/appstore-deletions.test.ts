/**
 * App deletions from Apple's analytics reports: the report parser and
 * the sync against FakeD1 with `globalThis.fetch` stubbed.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import type { Env } from './env';
import { appStoreTotals } from './appstore';
import { MAX_INSTANCES_PER_RUN, deletionsByDay, requestAnalyticsReports, syncAppStoreDeletions } from './appstore-deletions';
import { FakeD1 } from './test-d1';

const APP = '6767256355';
const NOW = Date.parse('2026-12-21T07:00:00Z');
const HEADER = ['Date', 'App Name', 'App Apple Identifier', 'Event', 'Download Type', 'Territory', 'Counts', 'Unique Devices'].join('\t');
const row = (day: string, event: string, n: number, app = APP): string =>
  [day, 'rrradio', app, event, 'First-time download', 'CH', n, n].join('\t');
const file = (...rows: string[]): string => [HEADER, ...rows].join('\n') + '\n';

let pem: string;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`;
});

let db: FakeD1;
let env: Env;
let calls: Array<{ path: string; method: string; auth: boolean }>;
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

interface Apple {
  requests?: Array<{ id: string; accessType: string; stopped?: boolean }>;
  reports?: Array<{ id: string; name: string }>;
  /** instance id → processing date and file text. */
  instances?: Record<string, { processed: string; text: string }>;
  postStatus?: number;
}

function stubApple(apple: Apple): void {
  const data = (rows: unknown[]): Response => new Response(JSON.stringify({ data: rows }), { status: 200 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      calls.push({ path: url.pathname, method, auth: !!(init?.headers as Record<string, string> | undefined)?.Authorization });
      if (url.host === 'files.example') {
        return new Response(apple.instances?.[url.pathname.slice(1)]?.text ?? '', { status: 200 });
      }
      if (method === 'POST') {
        const status = apple.postStatus ?? 201;
        return new Response(JSON.stringify(status === 201 ? { data: { id: 'new-request' } } : { errors: [] }), { status });
      }
      if (url.pathname.endsWith(`/apps/${APP}/analyticsReportRequests`)) {
        return data((apple.requests ?? []).map((r) => ({ id: r.id, attributes: { accessType: r.accessType, stoppedDueToInactivity: !!r.stopped } })));
      }
      if (url.pathname.endsWith('/reports')) return data((apple.reports ?? []).map((r) => ({ id: r.id, attributes: { name: r.name } })));
      if (url.pathname.endsWith('/instances')) {
        return data(Object.entries(apple.instances ?? {}).map(([id, i]) => ({ id, attributes: { granularity: 'DAILY', processingDate: i.processed } })));
      }
      const segment = /analyticsReportInstances\/([^/]+)\/segments$/.exec(url.pathname);
      if (segment) return data([{ id: `${segment[1]}-s`, attributes: { url: `https://files.example/${segment[1]}` } }]);
      return new Response('nope', { status: 404 });
    }),
  );
}

const READY: Apple = {
  requests: [{ id: 'req', accessType: 'ONGOING' }],
  reports: [
    { id: 'rep-d', name: 'App Store Installation and Deletion Detailed' },
    { id: 'rep-s', name: 'App Store Installation and Deletion Standard' },
    { id: 'other', name: 'App Sessions Standard' },
  ],
};

describe('deletionsByDay', () => {
  it('sums the deletes of this app per day; a day with only installs is 0', () => {
    const tsv = file(
      row('2026-12-18', 'Delete', 3),
      row('2026-12-18', 'Delete', 2),
      row('2026-12-18', 'Install', 9),
      row('2026-12-19', 'Install', 4),
      row('2026-12-19', 'Delete', 7, '1234567890'),
    );
    expect([...deletionsByDay(tsv, APP)]).toEqual([
      ['2026-12-18', 5],
      ['2026-12-19', 0],
    ]);
  });

  it('refuses a file without the expected columns', () => {
    expect(() => deletionsByDay('Day\tEvents\n2026-12-18\t3\n', APP)).toThrow(/unexpected columns/);
  });
});

describe('syncAppStoreDeletions', () => {
  it('does nothing without credentials and says when Apple has no request or report', async () => {
    expect(await syncAppStoreDeletions({ ...env, ASC_KEY_ID: undefined }, NOW)).toEqual({ state: 'off' });
    stubApple({ requests: [{ id: 'old', accessType: 'ONGOING', stopped: true }] });
    expect(await syncAppStoreDeletions(env, NOW)).toEqual({ state: 'no-request' });
    stubApple({ requests: READY.requests, reports: [{ id: 'other', name: 'App Sessions Standard' }] });
    expect(await syncAppStoreDeletions(env, NOW)).toEqual({ state: 'no-report' });
  });

  it('reads new instances oldest first; a later one replaces a day, an older one does not', async () => {
    stubApple({
      ...READY,
      instances: {
        i2: { processed: '2026-12-20', text: file(row('2026-12-18', 'Delete', 6), row('2026-12-19', 'Delete', 1)) },
        i1: { processed: '2026-12-19', text: file(row('2026-12-17', 'Delete', 2), row('2026-12-18', 'Delete', 4)) },
        old: { processed: '2026-09-01', text: file(row('2026-08-30', 'Delete', 50)) },
      },
    });
    expect(await syncAppStoreDeletions(env, NOW)).toEqual({ state: 'ok', instances: 2, days: 4 });
    expect(Object.fromEntries([...db.deletions].map(([d, v]) => [d, v.deletions]))).toEqual({
      '2026-12-17': 2,
      '2026-12-18': 6,
      '2026-12-19': 1,
    });
    // The standard report was picked, and only the file download went without a token.
    expect(calls.some((c) => c.path.includes('/analyticsReports/rep-s/instances'))).toBe(true);
    expect(calls.filter((c) => !c.auth).every((c) => !c.path.startsWith('/v1/'))).toBe(true);

    // Nothing new: no instance is read again.
    calls = [];
    expect(await syncAppStoreDeletions(env, NOW)).toEqual({ state: 'ok', instances: 0, days: 0 });
    expect(calls.some((c) => c.path.includes('/segments'))).toBe(false);
  });

  it('reads a few instances per run', async () => {
    const instances: Apple['instances'] = {};
    for (let d = 1; d <= MAX_INSTANCES_PER_RUN + 3; d++) {
      const day = `2026-12-${String(d).padStart(2, '0')}`;
      instances[`i${d}`] = { processed: day, text: file(row(day, 'Delete', 1)) };
    }
    stubApple({ ...READY, instances });
    expect(await syncAppStoreDeletions(env, NOW)).toMatchObject({ instances: MAX_INSTANCES_PER_RUN });
    expect(await syncAppStoreDeletions(env, NOW)).toMatchObject({ instances: 3 });
  });
});

describe('appStoreTotals with deletions', () => {
  it('adds the stored deletions to the days and the recent sum', async () => {
    db.downloads.set('2026-12-19', 7);
    db.deletions.set('2026-12-18', { deletions: 3, processed: '2026-12-20' });
    db.deletions.set('2026-12-19', { deletions: 1, processed: '2026-12-20' });
    db.deletions.set('2026-10-01', { deletions: 9, processed: '2026-10-03' });
    const totals = await appStoreTotals(env);
    expect(totals?.deletions_tracked).toBe(true);
    expect(totals?.recent.deletions).toBe(4);
    expect(totals?.per_day.slice(-2).map((d) => d.deletions)).toEqual([3, 1]);
  });
});

describe('requestAnalyticsReports', () => {
  it('returns the running request, or asks Apple for one', async () => {
    stubApple(READY);
    expect(await requestAnalyticsReports(env, NOW)).toEqual({ status: 200, request: 'req', created: false });
    stubApple({});
    expect(await requestAnalyticsReports(env, NOW)).toEqual({ status: 201, request: 'new-request', created: true });
    stubApple({ postStatus: 403 });
    expect(await requestAnalyticsReports(env, NOW)).toEqual({ status: 403, request: null, created: false });
  });

  it('is behind the admin token', async () => {
    stubApple({});
    const post = (token: string): Promise<Response> =>
      worker.fetch(
        new Request('https://worker.test/api/admin/app-store-report-request', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }),
        env,
      );
    expect((await post('wrong')).status).toBe(401);
    const ok = await post('a');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ created: true, request: 'new-request' });
  });
});
