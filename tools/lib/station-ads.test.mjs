import { describe, expect, it } from 'vitest';
import { aboutLinks, applyAds, evidenceOf, mergeAnswers, pageText, quoteInEvidence, scanTargets, triage } from './station-ads.mjs';

describe('pageText and evidenceOf', () => {
  it('keeps visible text only', () => {
    expect(pageText('<p>Hello&nbsp;<b>world</b></p><script>ad-free</script><style>x{}</style>')).toBe('Hello world');
  });
  it('decodes the entities German and French pages use', () => {
    expect(pageText('H&ouml;rer&nbsp;&amp; Mitglieder &ndash; the BBC&rsquo;s')).toBe('Hörer & Mitglieder – the BBC’s');
  });
  it('finds claims, funding and sales with their context', () => {
    const e = evidenceOf('Radio X is listener-supported and commercial-free since 2001. Advertise with us: see the rate card.');
    expect(e.map((x) => x.kind)).toEqual(['claim', 'funding', 'sales']);
    expect(e[0].text).toContain('commercial-free since 2001');
  });
  it('says nothing about a page without such words', () => {
    expect(evidenceOf('The best hits of the 80s, all day.')).toEqual([]);
  });
});

describe('triage', () => {
  it('sends claims and funding to the judges, and nothing else', () => {
    expect(triage([{ kind: 'funding', text: 'x' }, { kind: 'sales', text: 'y' }])).toBe('judge');
    expect(triage([{ kind: 'sales', text: 'y' }])).toBe('sales');
    expect(triage([])).toBe('silent');
  });
});

describe('aboutLinks', () => {
  const html = `
    <a href="/about">About us</a> <a href="/shows">Shows</a>
    <a href="https://radio.example/support-us">Donate</a>
    <a href="https://other.example/about">About</a> <a href="/media/kit.pdf">Mediadaten</a>
    <a href="/werbung">Werbung</a> <a href="/about#team">Team</a>`;
  it('keeps same-site pages about funding or advertising, those first', () => {
    expect(aboutLinks(html, 'https://www.radio.example/')).toEqual([
      'https://radio.example/support-us',
      'https://www.radio.example/werbung',
      'https://www.radio.example/about',
    ]);
  });
});

describe('scanTargets', () => {
  const stations = [
    { id: 'a1', name: 'A One', country: 'CH', homepage: 'https://www.a.example/' },
    { id: 'a2', name: 'A Two', country: 'CH', homepage: 'https://a.example/two' },
    { id: 'b', name: 'B', country: 'DE', homepage: 'https://b.example/' },
    { id: 'c', name: 'C', country: 'DE', homepage: 'https://c.example/', ads: 'none' },
    { id: 'd', name: 'D', country: 'US', homepage: 'http://d.example/' },
    { id: 'e', name: 'E', country: 'US', homepage: 'https://www.radio-browser.info/' },
    { id: 'f', name: 'F', country: 'US' },
  ];
  it('takes one target per site, most-played first, with every open station on it', () => {
    const t = scanTargets({ stations, plays: { a2: 5, b: 1 }, day: '2026-12-20', max: 10 });
    expect(t).toEqual([
      { site: 'a.example', homepage: 'https://a.example/two', ids: ['a1', 'a2'], name: 'A Two', country: 'CH' },
      { site: 'b.example', homepage: 'https://b.example/', ids: ['b'], name: 'B', country: 'DE' },
    ]);
  });
  it('leaves a site alone for 180 days once read, unless asked for by id', () => {
    const checked = { 'a.example': { day: '2026-11-01' }, 'b.example': { day: '2026-01-01' } };
    expect(scanTargets({ stations, checked, day: '2026-12-20', max: 10 }).map((t) => t.site)).toEqual(['b.example']);
    expect(scanTargets({ stations, checked, day: '2026-12-20', max: 10, only: ['a1'] }).map((t) => t.site)).toEqual(['a.example']);
  });
  it('skips a website shared by more than forty stations', () => {
    const many = Array.from({ length: 41 }, (_, i) => ({ id: `p${i}`, homepage: 'https://platform.example/' }));
    expect(scanTargets({ stations: many, day: '2026-12-20', max: 10 })).toEqual([]);
  });
});

describe('mergeAnswers', () => {
  const items = [
    { n: 1, site: 'a.example', homepage: 'https://a.example/', evidence: [{ kind: 'claim', text: 'We are 100% commercial-free, funded by listeners.', url: 'https://a.example/about' }] },
    { n: 2, site: 'b.example', homepage: 'https://b.example/', evidence: [{ kind: 'funding', text: 'A non-commercial community station. Thanks to our sponsors.', url: 'https://b.example/' }] },
    { n: 3, site: 'c.example', homepage: 'https://c.example/', evidence: [{ kind: 'claim', text: 'Go premium and listen ad-free.', url: 'https://c.example/' }] },
  ];
  const ans = (a1, a2, a3) => [
    { n: 1, site: 'a.example', ...a1 },
    { n: 2, site: 'b.example', ...a2 },
    { n: 3, site: 'c.example', ...a3 },
  ];
  it('accepts what both judges answer with a quote from the evidence', () => {
    const a = ans({ answer: 'none', quote: '100% commercial-free' }, { answer: 'sponsors', quote: 'non-commercial community station' }, { answer: 'ads' });
    const b = ans({ answer: 'none', quote: 'commercial-free, funded by listeners' }, { answer: 'sponsors', quote: 'Thanks to our sponsors' }, { answer: 'ads' });
    const r = mergeAnswers({ items, answersA: a, answersB: b });
    expect(r.errors).toEqual([]);
    expect(r.tally).toEqual({ none: 1, sponsors: 1, ads: 1, unsure: 0 });
    expect(r.verdicts['a.example']).toMatchObject({ verdict: 'none', source: 'https://a.example/about' });
    expect(r.verdicts['c.example']).toEqual({ verdict: 'ads' });
  });
  it('is unsure when the judges differ or a quote is invented', () => {
    const a = ans({ answer: 'none', quote: '100% commercial-free' }, { answer: 'sponsors', quote: 'no adverts ever, we promise' }, { answer: 'unknown' });
    const b = ans({ answer: 'sponsors', quote: 'funded by listeners' }, { answer: 'sponsors', quote: 'Thanks to our sponsors' }, { answer: 'unknown' });
    const r = mergeAnswers({ items, answersA: a, answersB: b });
    expect(r.tally.unsure).toBe(3);
    expect(r.verdicts['a.example'].why).toBe('judges differ: none / sponsors');
    expect(r.verdicts['b.example'].why).toBe('a quote is not in the evidence');
  });
  it('refuses the whole batch on a malformed answer file', () => {
    const a = ans({ answer: 'yes' }, { answer: 'ads' }, { answer: 'ads' });
    expect(mergeAnswers({ items, answersA: a, answersB: a }).errors[0]).toMatch(/answer must be one of/);
    expect(mergeAnswers({ items, answersA: a.slice(1), answersB: null }).errors[0]).toMatch(/no answer for a.example/);
  });
  it('takes one judge alone when asked to', () => {
    const a = ans({ answer: 'none', quote: '100% commercial-free' }, { answer: 'ads' }, { answer: 'ads' });
    expect(mergeAnswers({ items, answersA: a, answersB: null }).tally).toEqual({ none: 1, sponsors: 0, ads: 2, unsure: 0 });
  });
});

describe('quoteInEvidence', () => {
  it('ignores case, spacing and quote marks, and needs eight characters', () => {
    const ev = [{ text: 'Zürichs  Radio — “werbefrei” seit 2012' }];
    expect(quoteInEvidence('radio — werbefrei seit', ev)).toBe(true);
    expect(quoteInEvidence('werbe', ev)).toBe(false);
  });
});

describe('applyAds', () => {
  const yamlText = ['- id: a1', '  name: A One', '  status: working', '', '- id: c', '  name: C', '  ads: sponsors', '  status: working', ''].join('\n');
  it('writes the three fields to the source and the value to the built row', () => {
    const stations = [{ id: 'a1', name: 'A One' }, { id: 'c', name: 'C', ads: 'sponsors' }];
    const r = applyAds({ yamlText, stations, day: '2026-12-20', changes: [
      { id: 'a1', ads: 'none', source: 'https://a.example/about' },
      { id: 'c', ads: 'none', source: 'https://c.example/' },
      { id: 'zz', ads: 'none', source: 'https://z.example/' },
      { id: 'a1', ads: 'maybe', source: 'x' },
    ] });
    expect(r.applied).toEqual(['a1']);
    expect(r.skipped.map((s) => s.why)).toEqual(['already sponsors', 'not in the published catalog', 'not a value: maybe']);
    expect(r.yamlText).toContain('- id: a1\n  ads: none\n  adsSource: https://a.example/about\n  adsCheckedAt: 2026-12-20\n  name: A One');
    expect(stations[0].ads).toBe('none');
    expect(stations[1].ads).toBe('sponsors');
  });
});
