/**
 * Broken-station report pipeline tests (issue #507, P1): D1-backed
 * ingest with receipt ids, anonymous status polling, per-IP rate
 * limiting, and the admin resolve + triage-list endpoints. D1 is the
 * in-memory FakeD1; GoatCounter is a `globalThis.fetch` stub like the
 * rest of the worker suite.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import type { Env } from './index';
import { FakeD1 } from './test-d1';
import { purgeExpiredReports, REPORT_RETENTION_DAYS, RESOLVED_RETENTION_DAYS } from './reports';

let db: FakeD1;
let env: Env;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

beforeEach(() => {
  db = new FakeD1();
  env = {
    GOATCOUNTER_SITE: 'test.goatcounter.com',
    GOATCOUNTER_TOKEN: 'gc-token',
    ADMIN_TOKEN: 'admin-token',
    ALLOWED_ORIGIN: 'https://rrradio.org',
    DB: db.asD1(),
  };
  // GoatCounter accepts everything unless a test overrides.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`https://worker.test${path}`, init), env);
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function report(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<Response> {
  return call('/api/public/report-broken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/** Ingest one report and return its receipt id. */
async function seedReport(over: Record<string, unknown> = {}): Promise<string> {
  const res = await report({ stationId: 'fm4', stationName: 'FM4', ...over });
  expect(res.status).toBe(202);
  const body = await json<{ reportId: string }>(res);
  expect(body.reportId).toMatch(UUID_RE);
  return body.reportId;
}

function resolveReports(body: Record<string, unknown>, token = 'admin-token'): Promise<Response> {
  return call('/api/admin/resolve-reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

function triageReports(body: Record<string, unknown>, token = 'admin-token'): Promise<Response> {
  return call('/api/admin/triage-reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

describe('report ingest (POST /api/public/report-broken)', () => {
  it('stores category + comment in D1 and returns a receipt id', async () => {
    const id = await seedReport({
      category: 'no-audio',
      comment: 'Silent since Tuesday morning.',
      platform: 'ios',
    });
    const row = db.reports.get(id);
    expect(row).toMatchObject({
      station_id: 'fm4',
      station_name: 'FM4',
      category: 'no-audio',
      comment: 'Silent since Tuesday morning.',
      platform: 'ios',
      status: 'received',
      resolution: null,
      github_issue: null,
    });
    expect(row?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('keeps the GoatCounter event, with category but never the comment', async () => {
    await seedReport({ category: 'wrong-logo', comment: 'top secret user text' });
    const gc = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    expect(gc).toHaveLength(1);
    expect(new URL(String(gc[0][0])).pathname).toBe('/api/v0/count');
    const body = String((gc[0][1] as RequestInit).body);
    expect(body).toContain('category=wrong-logo');
    expect(body).not.toContain('secret');
  });

  it('reads a report without a category as "no-audio", an unknown one as "unspecified"', async () => {
    const plain = await seedReport({}); // pre-category web build (#823)
    expect(db.reports.get(plain)?.category).toBe('no-audio');
    const empty = await seedReport({ category: '  ' });
    expect(db.reports.get(empty)?.category).toBe('no-audio');
    const junk = await seedReport({ category: 'definitely-not-a-category' });
    expect(db.reports.get(junk)?.category).toBe('unspecified');
  });

  it('strips control characters from the comment and caps it at 500 chars', async () => {
    const id = await seedReport({
      comment: 'line one\u0000\u0007\nline two\t!' + 'x'.repeat(600),
    });
    const stored = db.reports.get(id)?.comment ?? '';
    expect(stored.startsWith('line one\nline two!')).toBe(true);
    expect(stored.length).toBe(500);
    expect(stored).not.toContain('\u0007');
  });

  it('rate-limits the 21st report from the same IP within a day', async () => {
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    for (let i = 0; i < 20; i++) {
      const res = await report({ stationId: `s${i}` }, ip);
      expect(res.status).toBe(202);
    }
    const blocked = await report({ stationId: 'one-too-many' }, ip);
    expect(blocked.status).toBe(429);
    expect((await json(blocked)).error).toBe('rate limited');
    // A different IP is unaffected.
    const other = await report({ stationId: 'fine' }, { 'CF-Connecting-IP': '198.51.100.9' });
    expect(other.status).toBe(202);
  });

  it('still returns the receipt when GoatCounter is down (D1 is primary)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('GC down');
    }));
    const res = await report({ stationId: 'fm4' });
    expect(res.status).toBe(202);
    const body = await json<{ ok: boolean; reportId: string }>(res);
    expect(body.reportId).toMatch(UUID_RE);
    expect(db.reports.size).toBe(1);
  });

  it('falls back to the old receipt-less 202 when D1 is down but GC works', async () => {
    db.failInserts = true;
    const res = await report({ stationId: 'fm4' });
    expect(res.status).toBe(202);
    const body = await json<{ ok: boolean; reportId?: string }>(res);
    expect(body.ok).toBe(true);
    expect(body.reportId).toBeUndefined();
  });

  it('returns 502 when both D1 and GoatCounter fail', async () => {
    db.failInserts = true;
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('GC down');
    }));
    const res = await report({ stationId: 'fm4' });
    expect(res.status).toBe(502);
  });
});

describe('follow-ups on an open report (reportId in the POST)', () => {
  async function followUp(body: Record<string, unknown>): Promise<Response> {
    return report({ stationId: 'fm4', stationName: 'FM4', ...body });
  }

  it('adds a row to the same report and returns the same receipt id', async () => {
    const id = await seedReport({ category: 'no-audio', comment: 'Silent.' });
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockClear();
    const res = await followUp({ reportId: id, category: 'wrong-logo', comment: 'And the logo is old.' });
    expect(res.status).toBe(202);
    expect(await json(res)).toEqual({ ok: true, reportId: id, followUp: true });
    expect(db.reports.size).toBe(2);
    const child = [...db.reports.values()].find((row) => row.parent_id === id);
    expect(child).toMatchObject({ station_id: 'fm4', category: 'wrong-logo', comment: 'And the logo is old.', status: 'received' });
    expect(db.reports.get(id)).toMatchObject({ category: 'no-audio', comment: 'Silent.', parent_id: null });
    // Already counted as a report: no second analytics event.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stores a new report when the id is unknown, malformed, for another station or a follow-up row', async () => {
    const id = await seedReport({});
    await followUp({ reportId: id, category: 'wrong-logo' });
    const childId = [...db.reports.values()].find((row) => row.parent_id === id)!.id;
    const cases: Array<Record<string, unknown>> = [
      { reportId: '00000000-0000-4000-8000-000000000000' },
      { reportId: "x'; DROP TABLE--" },
      { reportId: 42 },
      { reportId: id, stationId: 'oe1', stationName: 'Ö1' },
      { reportId: childId },
    ];
    for (const body of cases) {
      const res = await followUp(body);
      const out = await json<{ reportId: string; followUp?: boolean }>(res);
      expect(res.status).toBe(202);
      expect(out.followUp).toBeUndefined();
      expect(out.reportId).not.toBe(id);
      expect(db.reports.get(out.reportId)?.parent_id).toBeNull();
    }
  });

  it('starts a new report once the old one is fully resolved', async () => {
    const id = await seedReport({});
    await resolveReports({ resolution: 'fixed', stationId: 'fm4' });
    const out = await json<{ reportId: string; followUp?: boolean }>(await followUp({ reportId: id }));
    expect(out.followUp).toBeUndefined();
    expect(out.reportId).not.toBe(id);
  });

  it('caps the rows of one report and fails loudly when the row cannot be stored', async () => {
    const id = await seedReport({});
    for (let i = 0; i < 9; i++) expect((await followUp({ reportId: id })).status).toBe(202);
    expect((await followUp({ reportId: id })).status).toBe(409);
    expect(db.reports.size).toBe(10);

    const other = await seedReport({ stationId: 'oe1', stationName: 'Ö1' });
    db.failInserts = true;
    expect((await followUp({ reportId: other, stationId: 'oe1' })).status).toBe(502);
  });

  it('answers status polls for the whole report', async () => {
    const id = await seedReport({ category: 'no-audio' });
    await followUp({ reportId: id, category: 'wrong-logo' });
    const status = async (): Promise<Record<string, unknown>> =>
      (await json<{ reports: Array<Record<string, unknown>> }>(await call(`/api/public/report-status?ids=${id}`)))
        .reports[0];

    expect(await status()).toEqual({ id, status: 'received' });
    await triageReports({ stationId: 'fm4', confirmCategories: ['wrong-logo'] });
    expect(await status()).toEqual({ id, status: 'confirmed' });
    // One part closed, the other still open: the report stays open.
    await resolveReports({ resolution: 'not-reproducible', stationId: 'fm4', category: 'no-audio' });
    expect(await status()).toEqual({ id, status: 'confirmed' });
    await resolveReports({ resolution: 'fixed', stationId: 'fm4', category: 'wrong-logo' });
    expect(await status()).toMatchObject({ id, status: 'resolved', resolution: 'fixed' });
  });
});

describe('receipt polling (GET /api/public/report-status)', () => {
  it('returns status per known id and omits unknown ids', async () => {
    const id = await seedReport({ category: 'no-audio' });
    const ghost = '00000000-0000-4000-8000-000000000000';
    const res = await call(`/api/public/report-status?ids=${id},${ghost}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const body = await json<{ reports: Array<Record<string, unknown>> }>(res);
    expect(body.reports).toEqual([{ id, status: 'received' }]);
  });

  it('includes resolution + resolvedAt once resolved', async () => {
    const id = await seedReport({});
    await resolveReports({ resolution: 'fixed', reportIds: [id] });
    const res = await call(`/api/public/report-status?ids=${id}`);
    const body = await json<{ reports: Array<Record<string, unknown>> }>(res);
    expect(body.reports).toHaveLength(1);
    expect(body.reports[0]).toMatchObject({ id, status: 'resolved', resolution: 'fixed' });
    expect(String(body.reports[0].resolvedAt)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('ignores malformed ids and empty queries', async () => {
    for (const q of ['', '?ids=', "?ids=1'%3BDROP%20TABLE--,not-a-uuid"]) {
      const res = await call(`/api/public/report-status${q}`);
      expect(res.status).toBe(200);
      expect((await json<{ reports: unknown[] }>(res)).reports).toEqual([]);
    }
  });
});

describe('admin resolve (POST /api/admin/resolve-reports)', () => {
  it('requires the admin bearer token', async () => {
    const res = await resolveReports({ resolution: 'fixed', stationId: 'fm4' }, 'wrong');
    expect(res.status).toBe(401);
  });

  it('rejects non-POST with 405', async () => {
    const res = await call('/api/admin/resolve-reports', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(res.status).toBe(405);
  });

  it('rejects an unknown resolution and a selector-less body with 400', async () => {
    expect((await resolveReports({ resolution: 'wontfix', stationId: 'fm4' })).status).toBe(400);
    expect((await resolveReports({ resolution: 'fixed' })).status).toBe(400);
  });

  it('resolves all open reports for a station and stamps the issue number', async () => {
    const a = await seedReport({ category: 'no-audio' });
    const b = await seedReport({ category: 'interruptions' });
    const other = await seedReport({ stationId: 'swr3' });

    const res = await resolveReports({ resolution: 'fixed', stationId: 'fm4', githubIssue: 510 });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, resolved: 2 });

    for (const id of [a, b]) {
      expect(db.reports.get(id)).toMatchObject({
        status: 'resolved',
        resolution: 'fixed',
        github_issue: 510,
      });
    }
    expect(db.reports.get(other)?.status).toBe('received');

    // Idempotent: a second close resolves nothing new.
    const again = await resolveReports({ resolution: 'fixed', stationId: 'fm4', githubIssue: 510 });
    expect(await json(again)).toEqual({ ok: true, resolved: 0 });
  });

  it('scopes to a category when one is given', async () => {
    const logo = await seedReport({ category: 'wrong-logo' });
    const audio = await seedReport({ category: 'no-audio' });
    await resolveReports({ resolution: 'fixed', stationId: 'fm4', category: 'wrong-logo' });
    expect(db.reports.get(logo)?.status).toBe('resolved');
    expect(db.reports.get(audio)?.status).toBe('received');
  });

  it('resolves by linked github issue (P2 upsert linkage)', async () => {
    const id = await seedReport({});
    // Link the row to an issue first (as the P2 upserter will), then
    // resolve by issue number alone.
    await resolveReports({ resolution: 'removed', reportIds: [id], githubIssue: 511 });
    const second = await seedReport({});
    const row = db.reports.get(second);
    if (row) row.github_issue = 511;
    if (row) row.status = 'confirmed';
    const res = await resolveReports({ resolution: 'removed', githubIssue: 511 });
    expect(await json(res)).toEqual({ ok: true, resolved: 1 });
    expect(db.reports.get(second)?.status).toBe('resolved');
  });
});

describe('admin triage apply (POST /api/admin/triage-reports)', () => {
  it('requires the admin bearer token', async () => {
    const res = await triageReports({ stationId: 'fm4', confirmCategories: ['no-audio'] }, 'wrong');
    expect(res.status).toBe(401);
  });

  it('rejects non-POST with 405', async () => {
    const res = await call('/api/admin/triage-reports', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(res.status).toBe(405);
  });

  it('rejects a body with neither confirmCategories nor githubIssue', async () => {
    expect((await triageReports({ stationId: 'fm4' })).status).toBe(400);
    expect((await triageReports({ confirmCategories: ['no-audio'] })).status).toBe(400);
  });

  it('confirms only the named categories received rows, and links the issue station-wide', async () => {
    const audio = await seedReport({ category: 'no-audio' });
    const audio2 = await seedReport({ category: 'no-audio' });
    const logo = await seedReport({ category: 'wrong-logo' });
    const other = await seedReport({ stationId: 'swr3', category: 'no-audio' });

    const res = await triageReports({
      stationId: 'fm4',
      confirmCategories: ['no-audio'],
      githubIssue: 600,
    });
    expect(res.status).toBe(200);
    // Two no-audio rows confirmed; all three fm4 rows linked to the issue.
    expect(await json(res)).toEqual({ ok: true, confirmed: 2, linked: 3 });

    expect(db.reports.get(audio)).toMatchObject({ status: 'confirmed', github_issue: 600 });
    expect(db.reports.get(audio2)).toMatchObject({ status: 'confirmed', github_issue: 600 });
    // wrong-logo not in confirmCategories → still received, but linked.
    expect(db.reports.get(logo)).toMatchObject({ status: 'received', github_issue: 600 });
    // Different station untouched.
    expect(db.reports.get(other)).toMatchObject({ status: 'received', github_issue: null });
  });

  it('is idempotent in effect — re-running confirms nothing new, link stays put', async () => {
    const id = await seedReport({ category: 'no-audio' });
    await triageReports({ stationId: 'fm4', confirmCategories: ['no-audio'], githubIssue: 601 });
    const again = await triageReports({
      stationId: 'fm4',
      confirmCategories: ['no-audio'],
      githubIssue: 601,
    });
    // Already confirmed → 0 newly confirmed. `linked` counts rows MATCHING
    // the link (SQLite reports those regardless of whether the value
    // changed), so it stays 1 — the row's issue link is unchanged at 601.
    expect(await json(again)).toEqual({ ok: true, confirmed: 0, linked: 1 });
    expect(db.reports.get(id)).toMatchObject({ status: 'confirmed', github_issue: 601 });
  });

  it('drops unknown categories and dedupes', async () => {
    await seedReport({ category: 'no-audio' });
    const res = await triageReports({
      stationId: 'fm4',
      confirmCategories: ['no-audio', 'no-audio', 'not-a-category'],
    });
    expect(await json(res)).toEqual({ ok: true, confirmed: 1, linked: 0 });
  });

  it('never touches resolved rows when linking', async () => {
    const id = await seedReport({ category: 'no-audio' });
    await resolveReports({ resolution: 'fixed', reportIds: [id] });
    const res = await triageReports({ stationId: 'fm4', githubIssue: 602 });
    expect(await json(res)).toEqual({ ok: true, confirmed: 0, linked: 0 });
    expect(db.reports.get(id)?.github_issue).toBeNull();
  });
});

describe('admin triage list (GET /api/broken-reports)', () => {
  it('requires auth', async () => {
    const res = await call('/api/broken-reports');
    expect(res.status).toBe(401);
  });

  it('returns rows with camelCase fields, filterable by status', async () => {
    const a = await seedReport({ category: 'no-audio', comment: 'dead air' });
    const b = await seedReport({ stationId: 'swr3', category: 'wrong-logo' });
    await resolveReports({ resolution: 'fixed', reportIds: [b] });

    const all = await call('/api/broken-reports', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(all.status).toBe(200);
    expect(all.headers.get('Cache-Control')).toBe('no-store');
    const allBody = await json<{ items: Array<Record<string, unknown>>; total: number }>(all);
    expect(allBody.total).toBe(2);
    expect(allBody.items.map((i) => i.id)).toContain(a);
    const rowA = allBody.items.find((i) => i.id === a);
    expect(rowA).toMatchObject({
      stationId: 'fm4',
      category: 'no-audio',
      comment: 'dead air',
      status: 'received',
    });

    const open = await call('/api/broken-reports?status=received', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    const openBody = await json<{ items: Array<Record<string, unknown>> }>(open);
    expect(openBody.items.map((i) => i.id)).toEqual([a]);

    const bad = await call('/api/broken-reports?status=nonsense', {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(bad.status).toBe(400);
  });
});

describe('retention (#826)', () => {
  const DAY = 86_400_000;

  it('deletes resolved reports 90 days after resolution and any report after a year', async () => {
    const fresh = await seedReport({ comment: 'still open' });
    const resolvedRecently = await seedReport({});
    const resolvedLongAgo = await seedReport({ comment: 'typed by a listener' });
    const ancient = await seedReport({});
    await resolveReports({ resolution: 'fixed', reportIds: [resolvedRecently, resolvedLongAgo] });

    const now = Date.now();
    db.reports.get(resolvedLongAgo)!.resolved_at = new Date(now - (RESOLVED_RETENTION_DAYS + 1) * DAY).toISOString();
    db.reports.get(resolvedRecently)!.resolved_at = new Date(now - (RESOLVED_RETENTION_DAYS - 1) * DAY).toISOString();
    db.reports.get(ancient)!.created_at = new Date(now - (REPORT_RETENTION_DAYS + 1) * DAY).toISOString();

    expect(await purgeExpiredReports(env, now)).toEqual({ resolved: 1, old: 1 });
    expect([...db.reports.keys()].sort()).toEqual([fresh, resolvedRecently].sort());

    // A purged receipt reads as unknown, which clients treat as expired.
    const res = await call(`/api/public/report-status?ids=${resolvedLongAgo},${fresh}`);
    expect((await json<{ reports: Array<{ id: string }> }>(res)).reports.map((r) => r.id)).toEqual([fresh]);

    expect(await purgeExpiredReports(env, now)).toEqual({ resolved: 0, old: 0 });
  });

  it('runs from the cron tick of one UTC hour only', async () => {
    const old = await seedReport({});
    db.reports.get(old)!.created_at = new Date(Date.now() - (REPORT_RETENTION_DAYS + 1) * DAY).toISOString();
    const tick = async (hour: number) => {
      const waits: Promise<unknown>[] = [];
      const at = new Date();
      at.setUTCHours(hour, 17, 0, 0);
      await worker.scheduled(
        { scheduledTime: at.getTime(), cron: '17 * * * *', noRetry() {} } as ScheduledController,
        env,
        { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext,
      );
      await Promise.all(waits);
    };
    await tick(4);
    expect(db.reports.has(old)).toBe(true);
    await tick(3);
    expect(db.reports.has(old)).toBe(false);
  });
});
