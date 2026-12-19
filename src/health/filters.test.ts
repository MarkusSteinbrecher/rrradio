import { describe, expect, it } from 'vitest';
import { byCountry, playFigures } from './aggregate';
import {
  DEFAULT_FILTERS,
  activeFilters,
  failReason,
  filterRows,
  filtersFromParams,
  filtersToParams,
  hasIssue,
  logoIssue,
  scopeRows,
  sortRows,
  toggle,
  type Filters,
} from './filters';
import { parseDashboard, type HealthRow } from './model';

const COLS = [
  'id', 'name', 'cc', 'tier', 'status', 'stream', 'streamDetail', 'streamSince',
  'streakDays', 'streakClass', 'checked', 'np', 'logo', 'logoDetail', 'home',
];
const ROWS: unknown[][] = [
  ['de-dlf', 'Deutschlandfunk', 'DE', 'curated', 'working', 'ok', 'audio/mpeg', '', 0, '', '', 'api', 'ok', 'curated', 'ok'],
  ['de-arabella', 'Radio Arabella', 'DE', 'curated', 'working', 'bad', 'HTTP 404', '', 6, 'hard', '', 'none', 'warn', 'poor', 'ok'],
  ['gb-heart', 'Heart 90s', 'GB', 'long-tail', 'stream-only', 'ok', 'audio/aacp', '', 0, '', '', 'icy', 'bad', 'missing', 'bad'],
  ['fr-x', 'Radio X', 'FR', 'long-tail', 'stream-only', 'warn', 'content-type "application/ogg"', '', 0, '', '', 'silent', 'bad', 'HTTP 403', ''],
  ['gb-t', '__T', 'GB', 'long-tail', 'stream-only', 'bad', 'timeout', '', 2, 'soft', '', 'icy', 'ok', 'good', 'ok'],
  ['xx-new', 'WDR 5', '', 'long-tail', 'stream-only', '', '', '', 0, '', '', '', '', '', ''],
];
const rows = parseDashboard({ cols: COLS, rows: ROWS }).rows;
const ids = (rs: HealthRow[]): string[] => rs.map((r) => r.id);
const f = (over: Partial<Filters> = {}): Filters => ({ ...DEFAULT_FILTERS, ...over });
const row = (id: string): HealthRow => rows.find((r) => r.id === id) as HealthRow;

describe('reasons', () => {
  it('folds probe details into a few plain reasons', () => {
    expect(failReason(row('de-arabella'))).toBe('not-found');
    expect(failReason(row('gb-t'))).toBe('timeout');
    expect(failReason(row('fr-x'))).toBe('odd');
    expect(failReason(row('de-dlf'))).toBe('');
    const bad = { ...row('gb-t') };
    expect(failReason({ ...bad, streamDetail: 'HTTP 403' })).toBe('blocked');
    expect(failReason({ ...bad, streamDetail: 'HTTP 502' })).toBe('server');
    expect(failReason({ ...bad, streamDetail: 'refused' })).toBe('network');
    expect(failReason({ ...bad, streamDetail: 'tls' })).toBe('tls');
    expect(failReason({ ...bad, streamDetail: 'HTTP 400' })).toBe('other');
  });
  it('folds logo details into issues', () => {
    expect(logoIssue(row('de-arabella'))).toBe('small');
    expect(logoIssue(row('gb-heart'))).toBe('missing');
    expect(logoIssue(row('fr-x'))).toBe('dead');
    expect(logoIssue(row('de-dlf'))).toBe('');
  });
});

describe('filterRows', () => {
  it('passes everything by default', () => {
    expect(filterRows(rows, f())).toHaveLength(6);
  });
  it('combines filters', () => {
    expect(ids(filterRows(rows, f({ cc: 'DE' })))).toEqual(['de-dlf', 'de-arabella']);
    expect(ids(filterRows(rows, f({ stream: 'bad' })))).toEqual(['de-arabella', 'gb-t']);
    expect(ids(filterRows(rows, f({ stream: 'bad', cc: 'GB' })))).toEqual(['gb-t']);
    expect(ids(filterRows(rows, f({ why: 'odd' })))).toEqual(['fr-x']);
    expect(ids(filterRows(rows, f({ np: 'icy', tier: 'long-tail' })))).toEqual(['gb-heart', 'gb-t']);
    expect(ids(filterRows(rows, f({ logoWhy: 'missing' })))).toEqual(['gb-heart']);
    expect(ids(filterRows(rows, f({ home: 'bad' })))).toEqual(['gb-heart']);
    expect(ids(filterRows(rows, f({ q: 'wdr5' })))).toEqual(['xx-new']);
  });
  it('leaves out one filter for crossfilter charts', () => {
    const picked = f({ cc: 'DE', stream: 'bad' });
    expect(ids(filterRows(rows, picked, 'cc'))).toEqual(['de-arabella', 'gb-t']);
    expect(ids(filterRows(rows, picked, 'stream'))).toEqual(['de-dlf', 'de-arabella']);
  });
});

describe('toggle and active filters', () => {
  it('clears a pick when clicked again', () => {
    const once = toggle(f(), 'cc', 'DE');
    expect(once.cc).toBe('DE');
    expect(toggle(once, 'cc', 'DE').cc).toBe('all');
    expect(activeFilters(toggle(once, 'stream', 'bad'))).toEqual(['cc', 'stream']);
  });
});

describe('sortRows', () => {
  it('defaults to curated first, failing longest first', () => {
    expect(ids(sortRows(rows, 'default', 'asc')).slice(0, 3)).toEqual(['de-arabella', 'de-dlf', 'gb-t']);
  });
  it('sorts by streak and name, punctuation last', () => {
    expect(ids(sortRows(rows, 'streak', 'asc')).slice(0, 2)).toEqual(['de-arabella', 'gb-t']);
    expect(ids(sortRows(rows, 'name', 'asc')).at(-1)).toBe('gb-t');
    expect(ids(sortRows(rows, 'name', 'desc'))[0]).toBe('gb-t');
  });
});

describe('URL state', () => {
  it('round-trips and keeps the bare URL bare', () => {
    expect(filtersToParams(f()).toString()).toBe('');
    const state = f({ q: 'heart', cc: 'GB', stream: 'bad', why: 'timeout', np: 'icy', sort: 'streak', dir: 'desc' });
    expect(filtersFromParams(filtersToParams(state))).toEqual(state);
  });
  it('ignores junk', () => {
    const s = filtersFromParams(new URLSearchParams('cc=germany&stream=meh&why=x&sort=y&dir=up'));
    expect(s).toEqual(f());
  });
});

describe('aggregates', () => {
  it('counts stream verdicts per country, biggest first', () => {
    const c = byCountry(rows);
    expect(c[0]).toEqual({ cc: 'DE', total: 2, good: 1, weak: 0, bad: 1 });
    expect(c.find((x) => x.cc === '')).toEqual({ cc: '', total: 1, good: 0, weak: 0, bad: 0 });
  });
});

/* ── Plays ───────────────────────────────────────────────────────── */

const PLAYED = parseDashboard({
  cols: [...COLS, 'plays'],
  rows: [
    [...ROWS[0], 40], // de-dlf: plays, nothing to fix
    [...ROWS[1], 25], // de-arabella: failing, 25 plays
    [...ROWS[2], 5], // gb-heart: plays, logo and homepage bad
    [...ROWS[3], 0],
    [...ROWS[4], 0],
    [...ROWS[5], 3], // xx-new: played, never checked
  ],
  plays: { days: 30, total: 80, matched: 73, unmatched: 7, countries: [['DE', 50], ['gb', 9], ['??']], listeners: { 'de-dlf': [['DE', 30], ['CH', 4]] } },
}).rows;

describe('plays', () => {
  it('reads plays and listener countries from the artifact', () => {
    const dash = parseDashboard({ cols: [...COLS, 'plays'], rows: [[...ROWS[0], 40]], plays: { days: 30, total: 80, countries: [['DE', 50], ['gb', 9], ['??']], listeners: { 'de-dlf': [['DE', 30]] } } });
    expect(dash.rows[0].plays).toBe(40);
    expect(dash.rows[0].listeners).toEqual([['DE', 30]]);
    expect(dash.plays?.countries).toEqual([['DE', 50], ['GB', 9]]);
    // An artifact built before plays existed still parses.
    expect(parseDashboard({ cols: COLS, rows: ROWS }).plays).toBeNull();
    expect(rows[0].plays).toBe(0);
  });
  it('lists the most played first by default', () => {
    expect(ids(sortRows(PLAYED, 'default', 'asc')).slice(0, 4)).toEqual(['de-dlf', 'de-arabella', 'gb-heart', 'xx-new']);
    expect(ids(sortRows(PLAYED, 'plays', 'desc'))[0]).not.toBe('de-dlf');
  });
  it('narrows to played stations and to one kind of issue', () => {
    expect(ids(filterRows(PLAYED, f({ played: true })))).toEqual(['de-dlf', 'de-arabella', 'gb-heart', 'xx-new']);
    expect(ids(filterRows(PLAYED, f({ played: true, issue: 'any' })))).toEqual(['de-arabella', 'gb-heart']);
    expect(ids(filterRows(PLAYED, f({ issue: 'stream' })))).toEqual(['de-arabella', 'fr-x', 'gb-t']);
    expect(ids(filterRows(PLAYED, f({ issue: 'logo' })))).toEqual(['de-arabella', 'gb-heart', 'fr-x']);
    expect(hasIssue(PLAYED[0], 'all')).toBe(true);
    // Each tab counts with its own filter left out.
    expect(filterRows(PLAYED, f({ played: true, issue: 'logo' }), 'issue')).toHaveLength(4);
  });
  it('scopes the key figures to search, country and tier only', () => {
    expect(ids(scopeRows(PLAYED, f({ cc: 'DE', stream: 'bad', issue: 'logo', played: true })))).toEqual(['de-dlf', 'de-arabella']);
  });
  it('weighs station health by plays', () => {
    expect(playFigures(PLAYED)).toEqual({
      plays: 73,
      played: 4,
      playsChecked: 70,
      playsOnPlaying: 45,
      playedFailing: 1,
      playsOnFailing: 25,
      playedNeedingWork: 2,
    });
  });
  it('keeps played and issue in the URL', () => {
    const state = f({ played: true, issue: 'any', sort: 'plays' });
    expect(filtersToParams(state).toString()).toBe('issue=any&played=1&sort=plays');
    expect(filtersFromParams(filtersToParams(state))).toEqual(state);
  });
});

describe('station details', () => {
  it('reads the lazy file by column name and only links to the web', async () => {
    const { formatLabel, hostOf, parseStationDetails, webLink } = await import('./model');
    const d = parseStationDetails({
      cols: ['logo', 'home', 'stream', 'codec', 'bitrate'],
      stations: { a: ['stations/a.png', 'https://www.a.example/x', 'https://s.example/a', 'AAC', 128], b: ['', 'javascript:alert(1)', '', '', 0], c: 'nope' },
    });
    expect(d.size).toBe(2);
    const a = d.get('a');
    expect(a && formatLabel(a)).toBe('AAC · 128 kbps');
    expect(webLink(a?.home)).toBe('https://www.a.example/x');
    expect(hostOf('https://www.a.example/x')).toBe('a.example');
    expect(webLink(d.get('b')?.home)).toBeNull();
    expect(webLink('')).toBeNull();
    expect(parseStationDetails(null).size).toBe(0);
  });
});

describe('3rd-party logos', () => {
  it('are listed on their own, never under weak', () => {
    const rows = parseDashboard({
      cols: ['id', 'name', 'stream', 'np', 'logo', 'logoDetail', 'home'],
      rows: [
        ['small', 'Small', 'ok', 'api', 'warn', 'poor', 'ok'],
        ['dir', 'Directory', 'ok', 'api', 'warn', 'third-party', 'ok'],
      ],
    }).rows;
    expect(filterRows(rows, { ...DEFAULT_FILTERS, logo: 'weak' }).map((r) => r.id)).toEqual(['small']);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, logoWhy: 'third-party' }).map((r) => r.id)).toEqual(['dir']);
  });
});
