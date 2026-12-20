import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  parseStationId,
  categoriesFromLabels,
  branchName,
  streamProbePassed,
  normaliseTags,
  buildPrTitle,
  buildPrBody,
  buildProposalComment,
  summariseFixes,
  proposalKind,
  normaliseStreamUrl,
  streamsOfOtherStations,
  fixPrsWithoutChecks,
  gateFailureLine,
  applyFixes,
  streamChangeGate,
  probeOrigin,
  streamFixPrsToRecheck,
} from './propose-station-fix.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLISHABLE = new Set(['working', 'stream-only', 'icy-only']);

describe('parseStationId', () => {
  it('reads the station-id marker P2 writes', () => {
    expect(parseStationId('<!-- rrradio:station-id=builtin-grrif -->\n\nbody')).toBe('builtin-grrif');
    expect(parseStationId('text\n<!-- rrradio:station-id=de.br-b1 -->')).toBe('de.br-b1');
  });
  it('returns null when absent', () => {
    expect(parseStationId('no marker here')).toBeNull();
    expect(parseStationId('')).toBeNull();
    expect(parseStationId(null)).toBeNull();
  });
  it('does not match a zero-width-space defused marker (injection guard)', () => {
    // P2 neutralizes reporter comments by inserting a ZWSP after `<!`.
    expect(parseStationId('<!​-- rrradio:station-id=evil -->')).toBeNull();
  });
});

describe('categoriesFromLabels', () => {
  it('keeps known categories, drops the umbrella + noise labels', () => {
    expect(categoriesFromLabels(['broken-station', 'no-audio', 'wrong-logo', 'enhancement'])).toEqual([
      'no-audio',
      'wrong-logo',
    ]);
  });
  it('dedups and tolerates empty', () => {
    expect(categoriesFromLabels(['no-audio', 'no-audio'])).toEqual(['no-audio']);
    expect(categoriesFromLabels([])).toEqual([]);
    expect(categoriesFromLabels(undefined)).toEqual([]);
  });
});

describe('branchName', () => {
  it('is a stable per-station bot branch', () => {
    expect(branchName('builtin-grrif')).toBe('bot/broken-fix/builtin-grrif');
  });
  it('sanitizes ids with odd characters', () => {
    expect(branchName('rb:abc/def 1')).toBe('bot/broken-fix/rb-abc-def-1');
  });
});

describe('streamProbePassed', () => {
  it('passes only on play-able verdicts', () => {
    expect(streamProbePassed('ok')).toBe(true);
    expect(streamProbePassed('ok-hls')).toBe(true);
    expect(streamProbePassed('needs-playlist')).toBe(true);
    expect(streamProbePassed('broken-format')).toBe(false);
    expect(streamProbePassed(null)).toBe(false);
  });
});

describe('normaliseTags', () => {
  it('splits, lowercases, dedups, and caps at 6', () => {
    expect(normaliseTags('Rock, Pop; rock,Jazz')).toEqual(['rock', 'pop', 'jazz']);
    expect(normaliseTags('')).toEqual([]);
    expect(normaliseTags(null)).toEqual([]);
  });
});

describe('buildPrTitle', () => {
  it('names the station and id', () => {
    expect(buildPrTitle('One FM', 'a-one')).toBe('Fix broken station: One FM (a-one)');
  });
  it('leads with the proposed action when the fixes are known', () => {
    expect(buildPrTitle('One FM', 'a-one', [{ action: 'stream-swap' }])).toBe(
      'Report: One FM — replace the stream URL (a-one)',
    );
  });
});

describe('summariseFixes', () => {
  it('names each action once, in order', () => {
    expect(summariseFixes([{ action: 'mark-broken' }, { action: 'favicon-clear' }, { action: 'mark-broken' }])).toBe(
      'remove the station, clear the dead logo',
    );
    expect(summariseFixes([])).toBe('');
  });
});

describe('proposalKind', () => {
  const works = { categories: ['no-audio'], reason: 'ok now', suggest: 'resolved:not-reproducible' };
  const unsure = { categories: ['wrong-logo'], reason: 'favicon loads', suggest: 'curate-logos' };
  it('is a change as soon as there is one fix', () => {
    expect(proposalKind([{ action: 'favicon-clear' }], [works])).toBe('change');
  });
  it('is no-change only when every finding says the station works', () => {
    expect(proposalKind([], [works])).toBe('no-change');
    expect(proposalKind([], [works, unsure])).toBe('decide');
  });
  it('is decide when automation cannot judge, or found nothing', () => {
    expect(proposalKind([], [unsure])).toBe('decide');
    expect(proposalKind([], [])).toBe('decide');
  });
});

describe('fixPrsWithoutChecks', () => {
  const fix = [{ name: 'broken-station-fix' }];
  it('lists open fix PRs that have no check at all', () => {
    expect(
      fixPrsWithoutChecks([
        { headRefName: 'bot/broken-fix/a-one', labels: fix, statusCheckRollup: [] },
        { headRefName: 'bot/broken-fix/a-two', labels: fix, statusCheckRollup: [{ name: 'web' }] },
        { headRefName: 'bot/broken-fix/a-three', labels: fix },
      ]),
    ).toEqual(['bot/broken-fix/a-one', 'bot/broken-fix/a-three']);
  });
  it('ignores other PRs, whatever their checks', () => {
    expect(
      fixPrsWithoutChecks([
        { headRefName: 'feat/something', labels: [], statusCheckRollup: [] },
        { headRefName: 'feat/labelled', labels: fix, statusCheckRollup: [] },
        { headRefName: 'bot/broken-fix/a-one', labels: [], statusCheckRollup: [] },
      ]),
    ).toEqual([]);
    expect(fixPrsWithoutChecks(null)).toEqual([]);
  });
});

describe('gateFailureLine', () => {
  it('returns the line that names the problem, not the count header', () => {
    const out =
      'check-highlights: 1 validation error(s):\n  highlights[10]: station "a-one" is not a published catalog station\n';
    expect(gateFailureLine(out)).toBe('highlights[10]: station "a-one" is not a published catalog station');
  });
  it('falls back to the first line, and to empty', () => {
    expect(gateFailureLine('boom')).toBe('boom');
  });
  it('names the blocking collision in check-duplicates output', () => {
    const out = [
      'check-duplicates: scanning 3 publishable station(s) (of 3 total in YAML)…',
      'check-duplicates: 2 collision group(s) (0 uuid, 1 streamUrl)',
      '  [stream-fingerprint] AT|//a.example/x|x',
      '  [streamUrl] //cast2.example/proxy/venture/stream',
      '    · gb-venture-radio   Venture Radio',
    ].join('\n');
    expect(gateFailureLine(out)).toBe('duplicate [streamUrl] //cast2.example/proxy/venture/stream');
    expect(gateFailureLine('')).toBe('');
  });
});

describe('streams of other stations', () => {
  it('compares stream URLs without scheme, case or trailing slash', () => {
    expect(normaliseStreamUrl('http://A.b/Live/')).toBe('a.b/live');
    expect(normaliseStreamUrl('https://a.b/live')).toBe('a.b/live');
    expect(normaliseStreamUrl(null)).toBe('');
  });
  it('lists every other station, never the station itself', () => {
    const taken = streamsOfOtherStations(
      [
        { id: 'a-one', streamUrl: 'https://one.test/s' },
        { id: 'a-one-barcelona', streamUrl: 'http://One.test/bcn/' },
        { id: 'no-stream' },
      ],
      'a-one',
    );
    expect([...taken]).toEqual(['one.test/bcn']);
    // A sibling's stream is taken whatever the scheme.
    expect(taken.has(normaliseStreamUrl('https://one.test/bcn'))).toBe(true);
  });
});

const station = { id: 'a-one', name: 'One FM' };

describe('buildPrBody', () => {
  it('leads with Closes #N and lists each fix with evidence', () => {
    const body = buildPrBody(
      station,
      [
        { categories: ['no-audio'], action: 'stream-swap', url: 'https://x/s.aac', codec: 'AAC', bitrate: 128, evidence: 'dead → x probes ok' },
        { categories: ['wrong-logo'], action: 'favicon-clear', evidence: 'favicon 404' },
      ],
      [{ categories: ['wrong-info'], reason: 'needs human', evidence: 'RB diff' }],
      { issue: 42, generatedAt: '2026-06-13T00:00:00Z' },
    );
    expect(body).toMatch(/^Closes #42/);
    expect(body).toContain('**replace the stream URL, clear the dead logo**');
    expect(body).toContain('## To approve');
    expect(body).toContain('closes #42');
    expect(body).toContain('swap dead stream → `https://x/s.aac` (AAC 128kbps)');
    expect(body).toContain('clear dead favicon');
    expect(body).toContain('## Needs human follow-up');
    expect(body).toContain('needs human');
  });
  it('says the report issue is labelled removed when a station is marked broken', () => {
    const body = buildPrBody(station, [{ categories: ['no-audio'], action: 'mark-broken', evidence: 'dead, no replacement' }], [], { issue: 7 });
    expect(body).toContain('status: broken');
    expect(body).toContain('resolved:removed');
  });
});

describe('buildProposalComment', () => {
  const works = [
    { categories: ['no-audio'], reason: 'probes OK now', evidence: 'verdict ok', suggest: 'resolved:not-reproducible' },
  ];
  it('proposes closing as not reproducible and mentions the approver first', () => {
    const c = buildProposalComment(station, works, { kind: 'no-change', approver: 'octocat' });
    expect(c).toMatch(/^<!-- rrradio:fix-bot -->\n\n@octocat \*\*Proposed: close as not reproducible\*\*/);
    expect(c).toContain('probes OK now');
    expect(c).toContain('verdict ok');
    expect(c).toContain('Close this issue as **not planned**');
  });
  it('asks for a decision when automation cannot judge', () => {
    const c = buildProposalComment(
      station,
      [{ categories: ['wrong-logo'], reason: 'favicon loads', evidence: 'HTTP 200' }],
      { kind: 'decide', approver: 'octocat' },
    );
    expect(c).toContain('@octocat **No automatic proposal');
    expect(c).toContain('favicon loads');
    expect(c).not.toContain('Proposed: close');
  });
  it('mentions nobody when no approver is known', () => {
    const c = buildProposalComment(station, works, { kind: 'no-change' });
    expect(c).not.toContain('@');
    expect(c).toMatch(/^<!-- rrradio:fix-bot -->/);
  });
});

// Integration: surgical edits against the REAL catalog must keep
// stations.json consistent with stations.yaml the way check-catalog
// verifies (publishable id-set + count). No disk writes. Parsing the
// 31k-row YAML is slow, so each case re-parses the edited YAML at most
// once and the block runs with a generous timeout.
describe('applyFixes (real catalog consistency)', () => {
  const yamlText = readFileSync(join(ROOT, 'data/stations.yaml'), 'utf8');
  const jsonPayload = JSON.parse(readFileSync(join(ROOT, 'public/stations.json'), 'utf8'));
  const yamlList = parseYaml(yamlText);

  // The §4a catalog collapse (tools/lib/catalog-dedupe.mjs) folds same-station
  // rows into one canonical published row, so a publishable YAML id maps to a
  // JSON id only when it is NOT folded away. public/dedup-report.json lists the
  // folded ids; the check-catalog invariant is therefore
  // `publishable YAML ids − folded ids === JSON ids`.
  const dedupReport = JSON.parse(readFileSync(join(ROOT, 'public/dedup-report.json'), 'utf8'));
  const foldedIds = new Set();
  for (const g of dedupReport.groups ?? []) {
    for (const m of g.members ?? []) if (m.id !== g.canonicalId) foldedIds.add(m.id);
  }

  const publishableIds = (text) =>
    new Set(parseYaml(text).filter((s) => s && PUBLISHABLE.has(s.status)).map((s) => s.id));
  const publishedFromYaml = (text) =>
    new Set([...publishableIds(text)].filter((id) => !foldedIds.has(id)));
  const jsonIds = (payload) => new Set(payload.stations.map((s) => s.id));
  const sorted = (set) => [...set].sort();

  // Pick a STANDALONE published station (no stream variants) so applyFixes'
  // surgical 1:1 YAML↔JSON edit holds — editing a collapse canonical would need
  // a rebuild to resurface its folded variants, which is out of scope here.
  const jsonStandaloneIds = new Set(
    jsonPayload.stations.filter((s) => !s.streams).map((s) => s.id),
  );
  const target = yamlList.find(
    (s) => s && PUBLISHABLE.has(s.status) && s.streamUrl && jsonStandaloneIds.has(s.id),
  );

  it('a stream-swap keeps both sides in sync (same ids, same count)', () => {
    const fix = [{ categories: ['no-audio'], action: 'stream-swap', url: 'https://example.test/replacement.aac', codec: 'AAC', bitrate: 128 }];
    const { yaml, json } = applyFixes(yamlText, jsonPayload, target.id, fix);
    expect(yaml).toContain('  streamUrl: https://example.test/replacement.aac');
    expect(json.stations.find((s) => s.id === target.id).streamUrl).toBe('https://example.test/replacement.aac');
    // check-catalog invariant: edited publishable YAML ids (minus folded) === JSON ids === baseline
    expect(sorted(publishedFromYaml(yaml))).toEqual(sorted(jsonIds(json)));
    expect(sorted(jsonIds(json))).toEqual(sorted(publishedFromYaml(yamlText)));
    expect(json.$schema).toBe(jsonPayload.$schema); // payload shape preserved
  }, 30000);

  it('a mark-broken removes the station from BOTH sides', () => {
    const fix = [{ categories: ['no-audio'], action: 'mark-broken' }];
    const { yaml, json } = applyFixes(yamlText, jsonPayload, target.id, fix);
    const editedPub = publishedFromYaml(yaml);
    expect(editedPub.has(target.id)).toBe(false);
    expect(jsonIds(json).has(target.id)).toBe(false);
    expect(sorted(editedPub)).toEqual(sorted(jsonIds(json)));
    expect(json.stations.length).toBe(jsonPayload.stations.length - 1);
  }, 30000);

  it('does not mutate the caller-supplied payload', () => {
    const before = jsonPayload.stations.length;
    applyFixes(yamlText, jsonPayload, target.id, [{ categories: ['no-audio'], action: 'mark-broken' }]);
    expect(jsonPayload.stations.length).toBe(before);
  }, 30000);
});

describe('streamChangeGate (#829)', () => {
  const today = '2026-12-20';
  it('goes when the daily probe saw it fail on two days', () => {
    const g = streamChangeGate({ o: 'bad', n: 3, first: '2026-12-18', last: '2026-12-20' }, today);
    expect(g.go).toBe(true);
    expect(g.note).toContain('3 day(s), 2026-12-18 to 2026-12-20');
  });
  it('waits on a single failing day', () => {
    expect(streamChangeGate({ o: 'bad', n: 1, first: today, last: today }, today).go).toBe(false);
  });
  it('waits when the daily probe saw it playing recently', () => {
    const g = streamChangeGate({ o: 'ok', n: 30, first: '2026-11-01', last: '2026-12-19' }, today);
    expect(g).toEqual({ go: false, note: 'daily probe saw it playing on 2026-12-19' });
    expect(streamChangeGate({ o: 'warn', n: 1, first: today, last: today }, today).go).toBe(false);
  });
  it('goes on this run alone without history, or with only an old verdict', () => {
    expect(streamChangeGate(undefined, today)).toEqual({ go: true, note: 'no daily-probe history for this station' });
    const old = streamChangeGate({ o: 'ok', n: 4, first: '2026-10-01', last: '2026-12-01' }, today);
    expect(old.go).toBe(true);
    expect(old.note).toContain('2026-12-01');
  });
});

describe('probeOrigin', () => {
  it('names the machine kind, or the configured origin', () => {
    expect(probeOrigin({})).toBe('a local machine');
    expect(probeOrigin({ GITHUB_ACTIONS: 'true' })).toBe('a github-hosted GitHub runner');
    expect(probeOrigin({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' })).toBe('a self-hosted GitHub runner');
    expect(probeOrigin({ PROBE_ORIGIN: 'Frankfurt' })).toBe('Frankfurt');
  });
});

describe('streamFixPrsToRecheck', () => {
  it('picks the open PR of each station with a stream report', () => {
    const prs = [
      { number: 1, headRefName: branchName('a') },
      { number: 2, headRefName: branchName('b') },
      { number: 3, headRefName: 'feat/other' },
    ];
    const issues = [
      { stationId: 'a', categories: ['no-audio'] },
      { stationId: 'b', categories: ['wrong-logo'] },
      { stationId: 'c', categories: ['interruptions'] },
      { stationId: null, categories: ['no-audio'] },
    ];
    expect(streamFixPrsToRecheck(issues, prs)).toEqual([{ stationId: 'a', number: 1, headRefName: branchName('a') }]);
  });
});
