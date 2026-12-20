import { describe, expect, it } from 'vitest';
import { CANDIDATE_TTL_DAYS, closeQueue, mergePicks, optionsOf, pendingCandidates, settleQueue } from './logo-fill-queue.mjs';

const cand = (n, day = '2026-11-20') => ({ url: `https://${n}.example/icon.png`, sourceUrl: `https://${n}.example/`, kind: 'apple-touch-icon', site: `${n}.example`, hash: `${n}`.padEnd(16, '0'), size: '180x180', day });
const verdict = (n, v, extra = {}) => ({ url: `https://${n}.example/icon.png`, verdict: v, why: 'because', day: '2026-11-22', ...extra });

const candidates = { a: cand('a'), b: cand('b'), c: cand('c'), d: cand('d', '2026-11-21'), old: cand('old', '2026-10-01'), moved: cand('moved') };
const verdicts = {
  a: verdict('a', 'yes'),
  b: verdict('b', 'no', { generic: true }),
  c: verdict('c', 'unsure'),
  moved: { ...verdict('moved', 'yes'), url: 'https://moved.example/other.png' }, // judged another picture
  ghost: verdict('ghost', 'yes'), // no candidate
};

describe('settleQueue', () => {
  const s = settleQueue({ candidates, verdicts, day: '2026-11-23' });
  it('turns a yes into a fill and a no / unsure into a remembered outcome', () => {
    expect([...s.fills]).toEqual([['a', { newFavicon: 'https://a.example/icon.png', sourceUrl: 'https://a.example/', kind: 'apple-touch-icon', judge: { verdict: 'yes', why: 'because' } }]]);
    expect([...s.outcomes]).toEqual([['b', { o: 'judge-no', d: 'because' }], ['c', { o: 'judge-unsure', d: 'because' }]]);
  });
  it('learns a platform default from a generic no', () => {
    expect(s.generic).toEqual(['b000000000000000']);
  });
  it('ignores a verdict given for another URL and expires what nobody judged', () => {
    expect(s.pending).toBe(2); // d, moved
    expect(s.expired).toEqual(['old']);
    expect(Date.parse('2026-11-23') - Date.parse('2026-10-01')).toBeGreaterThan(CANDIDATE_TTL_DAYS * 86_400_000);
  });
  it('lists what the session still has to look at, oldest first', () => {
    expect(pendingCandidates(candidates, verdicts).map((c) => c.id)).toEqual(['old', 'moved', 'd']);
  });
});

describe('closeQueue', () => {
  const settled = settleQueue({ candidates, verdicts, day: '2026-11-23' });
  const added = { fresh: cand('fresh', '2026-11-23') };

  it('removes judged candidates once acted on, keeps the unjudged and the new', () => {
    const q = closeQueue({ candidates, verdicts, settled, added, result: { actions: [{ id: 'a', action: 'fill-logo' }], skipped: [] } });
    expect(Object.keys(q.candidates)).toEqual(['d', 'fresh', 'moved']);
    expect(q.verdicts).toEqual({});
    expect(q.proposed).toEqual(['a']);
  });

  it('counts a review proposal as acted on', () => {
    const q = closeQueue({ candidates, verdicts, settled, result: { actions: [{ id: 'a', action: 'review', proposed: 'fill-logo' }], skipped: [] } });
    expect(q.proposed).toEqual(['a']);
    expect(q.candidates.a).toBeUndefined();
  });

  it('keeps a yes the cap or the breaker held back, verdict included', () => {
    for (const why of ['cap', 'circuit-breaker']) {
      const q = closeQueue({ candidates, verdicts, settled, result: { actions: [], skipped: [{ id: 'a', why }] } });
      expect(q.held).toEqual(['a']);
      expect(q.candidates.a).toEqual(candidates.a);
      expect(q.verdicts).toEqual({ a: verdicts.a });
    }
  });

  it('drops a yes the policy passed over for good (the station changed)', () => {
    const q = closeQueue({ candidates, verdicts, settled, result: { actions: [], skipped: [] } });
    expect(q.candidates.a).toBeUndefined();
    expect(q.proposed).toEqual([]);
  });
});

describe('options', () => {
  const multi = {
    ...cand('m'),
    options: [
      { url: 'https://m.example/icon.png', kind: 'manifest-icon', hash: 'm000000000000000', size: '512x512' },
      { url: 'https://m.example/share.jpg', kind: 'og:image', hash: 'm111111111111111', size: '1600x1600' },
    ],
    current: { url: 'https://m.example/strip.png', detail: 'poor' },
  };
  it('counts a candidate from before options as one option', () => {
    expect(optionsOf(cand('a'))).toEqual([{ url: 'https://a.example/icon.png', kind: 'apple-touch-icon', hash: 'a000000000000000', size: '180x180' }]);
    expect(optionsOf(multi)).toHaveLength(2);
  });
  it('fills with the picked option and names the logo it replaces', () => {
    const s = settleQueue({ candidates: { m: multi }, verdicts: { m: verdict('m', 'yes', { pick: 'https://m.example/share.jpg' }) }, day: '2026-11-23' });
    expect(s.fills.get('m')).toEqual({
      newFavicon: 'https://m.example/share.jpg', sourceUrl: 'https://m.example/', kind: 'og:image',
      replaces: 'https://m.example/strip.png', was: 'poor', judge: { verdict: 'yes', why: 'because' },
    });
  });
  it('does not act on a pick that is not among the options', () => {
    const s = settleQueue({ candidates: { m: multi }, verdicts: { m: verdict('m', 'yes', { pick: 'https://elsewhere.example/x.png' }) }, day: '2026-11-23' });
    expect(s.fills.size).toBe(0);
    expect(s.outcomes.get('m').o).toBe('judge-unsure');
  });
  it('learns the platform defaults the judges flagged', () => {
    const s = settleQueue({ candidates: { m: multi }, verdicts: { m: verdict('m', 'no', { generic: ['m000000000000000'] }) }, day: '2026-11-23' });
    expect(s.generic).toEqual(['m000000000000000']);
  });
  it('keeps a held replace-logo for tomorrow like a held fill', () => {
    const v = { m: verdict('m', 'yes', { pick: 'https://m.example/share.jpg' }) };
    const settled = settleQueue({ candidates: { m: multi }, verdicts: v, day: '2026-11-23' });
    const acted = closeQueue({ candidates: { m: multi }, verdicts: v, settled, result: { actions: [{ id: 'm', action: 'replace-logo' }], skipped: [] } });
    expect(acted.proposed).toEqual(['m']);
    expect(acted.candidates.m).toBeUndefined();
  });
});

describe('mergePicks', () => {
  const opts = (n) => [{ n: 1, url: `https://${n}.example/icon.png`, hash: `${n}1` }, { n: 2, url: `https://${n}.example/share.jpg`, hash: `${n}2` }];
  const batch = [
    { id: 'a', url: 'https://a.example/icon.png', current: { url: 'https://a.example/old.png', detail: 'poor' }, options: opts('a') },
    { id: 'b', url: 'https://b.example/icon.png', current: null, options: opts('b') },
    { id: 'c', url: 'https://c.example/icon.png', current: { url: 'https://c.example/old.png', detail: 'poor' }, options: opts('c') },
    { id: 'd', url: 'https://d.example/icon.png', current: null, options: opts('d') },
  ];
  it('says yes only when both judges name the same tile', () => {
    const r = mergePicks({
      batch,
      answersA: [{ id: 'a', pick: 2, why: ' full  name ' }, { id: 'b', pick: 'none', why: 'photos', generic: [1, 2] }, { id: 'c', pick: 1, why: 'bigger' }, { id: 'd', pick: '' }],
      answersB: [{ id: 'a', pick: '2', why: 'wordmark' }, { id: 'b', pick: 'none', why: 'not a logo', generic: [1] }, { id: 'c', pick: 'keep', why: 'current is fine' }],
      existing: { z: verdict('z', 'no') },
      day: '2026-11-23',
    });
    expect(r.errors).toEqual([]);
    expect(r.verdicts.a).toEqual({ url: 'https://a.example/icon.png', verdict: 'yes', pick: 'https://a.example/share.jpg', why: 'full name', day: '2026-11-23' });
    expect(r.verdicts.b).toMatchObject({ verdict: 'no', generic: ['b1'] }); // flagged by both
    expect(r.verdicts.c).toMatchObject({ verdict: 'unsure', why: 'judges disagree: A tile 1, B keep' });
    expect(r.disagreements).toEqual([{ id: 'c', a: 1, b: 'keep', whyA: 'bigger', whyB: 'current is fine' }]);
    expect(r.missing).toEqual(['d']); // unanswered by a judge: stays in the queue
    expect(r.tally).toEqual({ yes: 1, no: 1, unsure: 1 });
    expect(Object.keys(r.verdicts)).toEqual(['a', 'b', 'c', 'z']);
  });
  it('reports what it cannot accept instead of guessing', () => {
    const r = mergePicks({
      batch,
      answersA: [{ id: 'nope', pick: 1 }, { id: 'a', pick: 7 }, { id: 'b', pick: 'keep' }, { id: 'c', pick: 1 }, { id: 'c', pick: 2 }, { id: 'd', pick: 1, generic: [9] }],
      answersB: [],
      day: '2026-11-23',
    });
    expect(r.errors).toHaveLength(5); // unknown id, tile 7, keep without a current logo, answered twice, generic tile 9
    expect(r.accepted).toBe(0);
  });
  it('lets one judge decide alone when asked to', () => {
    const r = mergePicks({ batch, answersA: [{ id: 'a', pick: 1, why: 'mark' }, { id: 'c', pick: 'keep', why: 'fine' }], answersB: null, day: '2026-11-23' });
    expect(r.verdicts.a).toMatchObject({ verdict: 'yes', pick: 'https://a.example/icon.png' });
    expect(r.verdicts.c.verdict).toBe('no');
    expect(r.missing).toEqual(['b', 'd']);
  });
});
