import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addReceipt,
  applyStatuses,
  canSendReport,
  idsToPoll,
  loadReceipts,
  MAX_RECEIPT_AGE_MS,
  normalizeComment,
  openReceipt,
  pruneReceipts,
  receiptCategories,
  receiptEntries,
  receiptForStation,
  receiptStatusText,
  recordReport,
  RESOLVED_LINGER_MS,
  saveReceipts,
  sentLine,
  type ReportReceipt,
} from './brokenReports';
import { buildReportBody, fetchReportStatuses, reportBrokenStation } from './reportBroken';
import type { Station } from './types';

const NOW = Date.UTC(2026, 9, 3, 12);
const DAY = 24 * 3600 * 1000;

function receipt(over: Partial<ReportReceipt> = {}): ReportReceipt {
  return {
    id: 'r1',
    stationId: 'builtin-fm4',
    stationName: 'FM4',
    category: 'no-audio',
    sentAt: NOW - DAY,
    status: 'received',
    seen: false,
    ...over,
  };
}

const fm4: Station = {
  id: 'builtin-fm4',
  name: 'FM4',
  streamUrl: 'https://orf-live.example/fm4.mp3',
} as Station;

describe('canSendReport / normalizeComment', () => {
  it('needs a category; "other" also needs a comment', () => {
    expect(canSendReport(null, 'text')).toBe(false);
    expect(canSendReport('no-audio', '')).toBe(true);
    expect(canSendReport('other', '   ')).toBe(false);
    expect(canSendReport('other', 'it plays jazz')).toBe(true);
  });
  it('trims, caps at 500 and drops empty comments', () => {
    expect(normalizeComment('  hi  ')).toBe('hi');
    expect(normalizeComment('   ')).toBeUndefined();
    expect(normalizeComment('x'.repeat(600))).toHaveLength(500);
  });
});

describe('receipt store', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('round-trips through localStorage and ignores junk', () => {
    saveReceipts([receipt(), { bogus: true } as unknown as ReportReceipt]);
    expect(loadReceipts()).toEqual([receipt()]);
    localStorage.setItem('rrradio.brokenReports.receipts.v1', '{not json');
    expect(loadReceipts()).toEqual([]);
  });

  it('receipts stored before follow-ups still load; damaged additions are dropped', () => {
    saveReceipts([
      receipt({ id: 'legacy' }),
      {
        ...receipt({ id: 'grown' }),
        followUps: [{ category: 'wrong-info', sentAt: NOW }, { category: 'bogus', sentAt: NOW }],
      } as unknown as ReportReceipt,
    ]);
    const loaded = loadReceipts();
    expect(loaded.map((r) => r.id)).toEqual(['legacy', 'grown']);
    expect(loaded[0]).not.toHaveProperty('followUps');
    expect(loaded[1].followUps).toEqual([{ category: 'wrong-info', sentAt: NOW }]);
  });

  it('addReceipt replaces by id; receiptForStation picks the latest', () => {
    let list = addReceipt([], receipt({ id: 'a', sentAt: NOW - 3 * DAY }));
    list = addReceipt(list, receipt({ id: 'b', sentAt: NOW - DAY }));
    list = addReceipt(list, receipt({ id: 'a', sentAt: NOW - 5 * DAY }));
    expect(list).toHaveLength(2);
    expect(receiptForStation(list, 'builtin-fm4')?.id).toBe('b');
    expect(receiptForStation(list, 'other')).toBeUndefined();
  });

  it('prunes after 90 days, and seen resolutions 7 days after resolving', () => {
    const old = receipt({ id: 'old', sentAt: NOW - MAX_RECEIPT_AGE_MS - 1 });
    const seenDone = receipt({
      id: 'seen',
      status: 'resolved',
      seen: true,
      resolvedAt: NOW - RESOLVED_LINGER_MS - 1,
    });
    const unseenDone = receipt({
      id: 'unseen',
      status: 'resolved',
      seen: false,
      resolvedAt: NOW - RESOLVED_LINGER_MS - 1,
    });
    const fresh = receipt({ id: 'fresh' });
    expect(pruneReceipts([old, seenDone, unseenDone, fresh], NOW).map((r) => r.id)).toEqual([
      'unseen',
      'fresh',
    ]);
  });
});

describe('applyStatuses', () => {
  const held = [receipt({ id: 'a' }), receipt({ id: 'b' })];

  it('applies status/resolution and drops ids the server omitted', () => {
    const out = applyStatuses(held, {
      reports: [
        { id: 'a', status: 'resolved', resolution: 'fixed', resolvedAt: '2026-10-02T09:12:33.000Z' },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: 'a',
      status: 'resolved',
      resolution: 'fixed',
      resolvedAt: Date.parse('2026-10-02T09:12:33.000Z'),
    });
  });

  it('accepts a bare array and ignores unknown status values', () => {
    const out = applyStatuses(held, [
      { id: 'a', status: 'confirmed' },
      { id: 'b', status: 'exploded' },
    ]);
    expect(out.map((r) => r.status)).toEqual(['confirmed', 'received']);
  });

  it('a malformed payload changes nothing', () => {
    expect(applyStatuses(held, { nope: 1 })).toBe(held);
    expect(applyStatuses(held, 'x')).toBe(held);
  });

  it('keeps receipts that were not part of this poll (over the 50-id cap)', () => {
    const many = Array.from({ length: 55 }, (_, i) =>
      receipt({ id: `id${i}`, sentAt: NOW - i * 1000 }),
    );
    const ids = idsToPoll(many);
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe('id0');
    const out = applyStatuses(many, { reports: [] }, ids);
    expect(out.map((r) => r.id)).toEqual(['id50', 'id51', 'id52', 'id53', 'id54']);
  });
});

describe('receiptStatusText', () => {
  it('uses the iOS wording per state', () => {
    expect(receiptStatusText(receipt())).toMatch(/look into it/);
    expect(receiptStatusText(receipt({ status: 'confirmed' }))).toMatch(/fix in progress/);
    expect(receiptStatusText(receipt({ status: 'resolved', resolution: 'removed' }))).toMatch(
      /removed/,
    );
    expect(
      receiptStatusText(receipt({ status: 'resolved', resolution: 'not-reproducible' })),
    ).toMatch(/couldn't reproduce/);
    expect(receiptStatusText(receipt({ status: 'resolved' }))).toMatch(/fixed/);
  });
});

describe('follow-ups (one open report per station)', () => {
  const sent = { stationId: 'builtin-fm4', stationName: 'FM4', now: NOW };

  it('the open report is the latest unresolved receipt for the station', () => {
    const list = [
      receipt({ id: 'old', sentAt: NOW - 3 * DAY }),
      receipt({ id: 'done', sentAt: NOW - DAY, status: 'resolved' }),
      receipt({ id: 'new', sentAt: NOW - 2 * DAY, status: 'confirmed' }),
      receipt({ id: 'other', stationId: 'builtin-oe1', sentAt: NOW }),
    ];
    expect(openReceipt(list, 'builtin-fm4')?.id).toBe('new');
    expect(openReceipt([receipt({ status: 'resolved' })], 'builtin-fm4')).toBeUndefined();
  });

  it('an addition needs a new category or a comment', () => {
    const open = receipt({ category: 'no-audio' });
    expect(canSendReport('no-audio', '', open)).toBe(false);
    expect(canSendReport('no-audio', 'still silent', open)).toBe(true);
    expect(canSendReport('wrong-logo', '', open)).toBe(true);
    expect(canSendReport('other', ' ', open)).toBe(false);
    expect(canSendReport(null, 'words', open)).toBe(false);
    const grown = { ...open, followUps: [{ category: 'wrong-logo' as const, sentAt: NOW }] };
    expect(canSendReport('wrong-logo', '', grown)).toBe(false);
  });

  it('the same id back adds to the receipt: one row, nothing replaced', () => {
    const open = receipt({ id: 'r1', comment: 'silent' });
    const list = recordReport([open], {
      ...sent,
      reportId: 'R1',
      category: 'wrong-logo',
      comment: ' old logo ',
      addedTo: open,
    });
    expect(list).toHaveLength(1);
    expect(list[0].followUps).toEqual([{ category: 'wrong-logo', comment: 'old logo', sentAt: NOW }]);
    expect(receiptEntries(list[0]).map((e) => e.comment)).toEqual(['silent', 'old logo']);
    expect(receiptCategories(list[0])).toEqual(['no-audio', 'wrong-logo']);
    expect(open.followUps).toBeUndefined();
  });

  it('a different id back is a new receipt', () => {
    const open = receipt({ id: 'r1' });
    const list = recordReport([open], {
      ...sent,
      reportId: 'r2',
      category: 'interruptions',
      comment: '',
      addedTo: open,
    });
    expect(list.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(list[1]).toMatchObject({ category: 'interruptions', status: 'received', seen: false });
    expect(list[1]).not.toHaveProperty('comment');
    expect(list[0].followUps).toBeUndefined();
  });

  it('formats a sent line with category and day', () => {
    expect(sentLine({ category: 'interruptions', sentAt: NOW }, 'en-GB')).toBe(
      'Buffering or dropouts · 3 Oct',
    );
  });
});

describe('reportBroken client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the open report id only for an addition', async () => {
    expect(buildReportBody(fm4, 'no-audio', '')).not.toHaveProperty('reportId');
    expect(buildReportBody(fm4, 'no-audio', '', undefined, 'r1').reportId).toBe('r1');
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, reportId: 'r1', followUp: true }), { status: 202 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(reportBrokenStation(fm4, 'wrong-logo', '', undefined, 'r1')).resolves.toBe('r1');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, string>;
    expect(body.reportId).toBe('r1');
  });

  it('sends category and a trimmed comment; omits an empty comment', () => {
    const body = buildReportBody(fm4, 'interruptions', '  drops every minute ', 'stalled');
    expect(body).toMatchObject({
      stationId: 'builtin-fm4',
      streamHost: 'orf-live.example',
      platform: 'web',
      source: 'manual',
      category: 'interruptions',
      comment: 'drops every minute',
      reason: 'stalled',
    });
    expect(buildReportBody(fm4, 'no-audio', '  ')).not.toHaveProperty('comment');
  });

  it('returns the receipt id, or null in degraded mode', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, reportId: 'abc' }), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(reportBrokenStation(fm4, 'no-audio', '')).resolves.toBe('abc');
    await expect(reportBrokenStation(fm4, 'no-audio', '')).resolves.toBeNull();
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, string>;
    expect(sent.category).toBe('no-audio');
  });

  it('throws on non-2xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));
    await expect(reportBrokenStation(fm4, 'other', 'x')).rejects.toThrow(/429/);
  });

  it('status poll is a silent no-op on failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(fetchReportStatuses(['a'])).resolves.toBeNull();
    await expect(fetchReportStatuses([])).resolves.toBeNull();
  });
});
