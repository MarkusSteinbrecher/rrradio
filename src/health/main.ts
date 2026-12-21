/**
 * Station dashboard boot (/dashboard). The page answers two things:
 * how healthy the catalog is, and what to fix next. It reads top to bottom:
 *
 *   key figures   — stations playing, plays, plays that reached a working
 *                   stream, played stations that need work
 *   two panels    — quality by check (stream, now playing, logo, homepage)
 *                   and where the listeners are
 *   stations      — one table, most played first, with tabs that narrow it
 *                   to the stations weak or bad on one check
 *   history       — trend and what the catalog fixed itself, folded away
 *
 * Search, country and tier set the scope: the key figures and the quality
 * panel follow them. Everything else only narrows the table. State lives in
 * the URL, so any view is a link.
 *
 * Data source, in order: the live copy on the health-data branch (fresh
 * every morning without a site deploy), then the same-origin copy deploy.yml
 * overlays into dist/ (in dev: public/catalog-health.json, gitignored).
 */

import { byCountry, playFigures } from './aggregate';
import { columnChart, hbarChart, hideTip, keyed, platformBars, platformColumns, platformDonut, platformKey, platformToggle, type HBarItem } from './charts';
import {
  DEFAULT_FILTERS,
  ISSUES,
  LOGO_ISSUE_LABEL,
  REASON_LABEL,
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
  type FilterKey,
  type Filters,
  type GradePick,
  type Issue,
  type SortKey,
} from './filters';
import { icon, type IconName } from './icons';
import {
  NP_LABEL,
  formatLabel,
  hostOf,
  logoDetailLabel,
  parseDashboard,
  parseStationDetails,
  streamDetailLabel,
  webLink,
  type Dashboard,
  type HealthRow,
  type StationDetail,
} from './model';
import {
  DIMENSIONS,
  DIMENSION_HINT,
  DIMENSION_LABEL,
  FEATURE_LABEL,
  FEATURE_TEXT,
  GRADE_LABEL,
  feature,
  goodShare,
  grade,
  summarise,
  type Dimension,
  type Feature,
  type Grade,
} from './score';
import { STATS_WORKER_BASE } from '../config';
import { dayLabel, type StatsPlatform } from '../dashboard';
import { flagEmoji } from '../station-display';
import { appStoreView, totalDownloads, listenerCharts, listenerCountries, listenerFigures, type ListenerFigure, type ListenerPayload } from './listeners';
import { bootstrapTheme, wireThemeToggle } from './theme';
import { countryName, el, fmtDateTime, fmtDay, fmtInt, fmtPct, relDay, stateMark, trendChart, type MarkState } from './ui';

const DAY_MS = 86_400_000;
const STALE_DAYS = 8;
const PAGE = 25;
const LISTENER_COUNTRIES = 10;

const BASE = import.meta.env.BASE_URL;
const LIVE_URL = 'https://raw.githubusercontent.com/MarkusSteinbrecher/rrradio/health-data/dashboard.json';
const LOCAL_URL = `${BASE}catalog-health.json`;
// Logo, website, stream address and format per station: a file of its
// own, loaded after the page has drawn.
const LIVE_DETAILS_URL = 'https://raw.githubusercontent.com/MarkusSteinbrecher/rrradio/health-data/dashboard-stations.json';
const LOCAL_DETAILS_URL = `${BASE}catalog-health-stations.json`;

function must<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`catalog-health: shell markup missing #${id}`);
  return node as T;
}

bootstrapTheme();
wireThemeToggle(must<HTMLButtonElement>('theme-toggle'));

/* ── Top nav ─────────────────────────────────────────────────────── */

// The app's section icons, drawn here because the page writes no markup
// with inline SVG paths of its own (icons.ts).
const NAV_ICON: Record<string, IconName> = { browse: 'home', fav: 'fav', library: 'library', dashboard: 'dashboard', ios: 'apple' };
for (const link of document.querySelectorAll<HTMLElement>('[data-nav]')) {
  const name = NAV_ICON[link.dataset.nav ?? ''];
  if (name) link.prepend(icon(name));
}

/* ── Listener figures ────────────────────────────────────────────── */

const LISTENER_DAYS = 7;
const LISTENER_LONG_DAYS = 30;
const listenerUrl = (days: number): string => `${STATS_WORKER_BASE}/api/public/dashboard?days=${days}`;
const LISTENER_ICON: Record<ListenerFigure['key'], IconName> = { plays: 'plays', 'plays-long': 'plays', visits: 'visits', stations: 'stream', downloads: 'apple' };

/** The Worker's answer, kept for the country chart (redrawn with the filters). */
let listenerPayload: ListenerPayload | null = null;
/** The same over 30 days: only its plays total is shown. */
let listenerLong: ListenerPayload | null = null;
let listenerFailed = false;
/** Which side the listener charts show; set from their Web / iOS legend. */
let listenerPlatform: StatsPlatform = 'all';
/** How many rows the full-list popup shows at most. */
const DIALOG_ROWS = 500;

/** The Web / iOS legend of a listener chart: each entry filters all of them. */
function platformLegend(): HTMLElement[] {
  const toggle = (side: 'web' | 'ios'): void => {
    listenerPlatform = listenerPlatform === side ? 'all' : side;
    renderListenerFigures(listenerPayload, listenerFailed);
    if (!dash) return;
    // Keyboard focus stays on the legend entry that was pressed.
    must('listener-legend').querySelector<HTMLElement>(`.keyed--toggle:nth-child(${side === 'web' ? 1 : 2})`)?.focus();
  };
  return [platformToggle('web', 'Web', listenerPlatform, toggle), platformToggle('ios', 'iOS', listenerPlatform, toggle)];
}

/** The most-played stations as ranked bars; a row finds the station in the table. */
function topStationsChart(limit: number, after?: () => void): HTMLElement {
  const charts = listenerCharts(listenerPayload, limit, listenerPlatform);
  return platformBars(charts.stations, charts.split, (name) => {
    after?.();
    setFilters({ ...view.f, q: name });
    toTable();
  });
}

/* ── A chart in full, in a popup ─────────────────────────────────── */

function openChartDialog(title: string, note: string, build: (close: () => void) => HTMLElement): void {
  const dialog = must<HTMLDialogElement>('chart-dialog');
  must('chart-dialog-title').textContent = title;
  must('chart-dialog-note').textContent = note;
  must('chart-dialog-body').replaceChildren(build(() => dialog.close()));
  hideTip();
  dialog.showModal();
  must('chart-dialog-body').scrollTop = 0;
}

function initChartDialog(): void {
  const dialog = must<HTMLDialogElement>('chart-dialog');
  const close = must('chart-dialog-close');
  close.append(icon('close'));
  close.addEventListener('click', () => dialog.close());
  // A click on the backdrop lands on the dialog element itself.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', hideTip);
  const top = must('top-expand');
  top.append(icon('expand'));
  top.addEventListener('click', () => {
    const days = listenerPayload?.range_days ?? LISTENER_DAYS;
    openChartDialog('Top stations', `Every station played, last ${days} days${platformWords()}.`, (done) =>
      topStationsChart(DIALOG_ROWS, done),
    );
  });
  const countries = must('countries-expand');
  countries.append(icon('expand'));
  countries.addEventListener('click', () => {
    const days = listenerPayload?.range_days ?? LISTENER_DAYS;
    openChartDialog('Where listeners are', `Every listener country, last ${days} days${platformWords()}.`, (done) =>
      countriesChart(DIALOG_ROWS, done) ?? el('p', { class: 'chart-empty' }, 'No listener data in this build.'),
    );
  });
}

/** ", web only" when the legend filter is on. */
function platformWords(): string {
  return listenerPlatform === 'all' ? '' : listenerPlatform === 'web' ? ', web only' : ', iOS only';
}

function renderListenerFigures(payload: ListenerPayload | null, failed = false): void {
  listenerPayload = payload;
  if (dash) renderListeners();
  must('listener-kpis').replaceChildren(
    ...listenerFigures(payload, LISTENER_DAYS, listenerLong, LISTENER_LONG_DAYS).map((f) =>
      figureTile({
        icon: LISTENER_ICON[f.key],
        title: f.title,
        value: f.value == null ? '—' : fmtInt(f.value),
        sub: failed && f.value == null ? 'Could not be loaded just now' : f.sub,
        split: f.split,
      }),
    ),
  );
  const charts = listenerCharts(payload, 10, listenerPlatform);
  const legend = must('listener-legend');
  legend.hidden = !charts.split;
  legend.replaceChildren(...platformLegend());
  const topLegend = must('top-legend');
  topLegend.hidden = !charts.split;
  topLegend.replaceChildren(...platformLegend());
  must('daily-chart').replaceChildren(platformColumns(charts.days, charts.split));
  must('top-chart').replaceChildren(topStationsChart(10));
  must('top-expand').hidden = charts.stations.length === 0;
}

/** The listener numbers. A failure leaves dashes: the health part
 *  of the page does not depend on the Worker. */
async function loadListeners(): Promise<void> {
  renderListenerFigures(null);
  const get = async (days: number): Promise<ListenerPayload> => {
    const res = await fetch(listenerUrl(days), { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as ListenerPayload;
  };
  // The 30-day total fills in when it arrives; it never holds up the rest.
  void get(LISTENER_LONG_DAYS)
    .then((long) => {
      listenerLong = long;
      renderListenerFigures(listenerPayload, listenerFailed);
    })
    .catch(() => undefined);
  try {
    renderListenerFigures(await get(LISTENER_DAYS));
  } catch {
    listenerFailed = true;
    renderListenerFigures(null, true);
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function loadDashboard(): Promise<Dashboard> {
  // In dev the local artifact wins, so a freshly built one can be tried
  // before the live copy on health-data carries its changes.
  const [first, second] = import.meta.env.DEV ? [LOCAL_URL, LIVE_URL] : [LIVE_URL, LOCAL_URL];
  let raw: unknown;
  try {
    raw = await fetchJson(first);
  } catch {
    raw = await fetchJson(second);
  }
  return parseDashboard(raw as Parameters<typeof parseDashboard>[0]);
}

/** Station details by id; empty until loaded, or when neither copy answers. */
let details = new Map<string, StationDetail>();

async function loadDetails(): Promise<void> {
  const [first, second] = import.meta.env.DEV ? [LOCAL_DETAILS_URL, LIVE_DETAILS_URL] : [LIVE_DETAILS_URL, LOCAL_DETAILS_URL];
  let raw: unknown;
  try {
    raw = await fetchJson(first);
  } catch {
    try {
      raw = await fetchJson(second);
    } catch {
      return; // rows keep their initials, the info column stays empty
    }
  }
  details = parseStationDetails(raw as Parameters<typeof parseStationDetails>[0]);
}

/** Site-relative logos (stations/…) resolve against the app's base. */
function logoUrl(id: string): string | null {
  const v = details.get(id)?.logo;
  if (!v) return null;
  if (/^https:\/\//i.test(v)) return v;
  return /^[a-z][a-z0-9+.-]*:/i.test(v) ? null : BASE + v.replace(/^\/+/, '');
}

/* ── State ───────────────────────────────────────────────────────── */

interface View {
  f: Filters;
  page: number;
  trend: 'bad' | 'share' | 'logo';
}

const view: View = {
  f: filtersFromParams(new URLSearchParams(location.search)),
  page: 0,
  trend: 'bad',
};

let dash: Dashboard;

function setFilters(next: Filters): void {
  view.f = next;
  view.page = 0;
  const qs = filtersToParams(next).toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  render();
}

function pick<K extends FilterKey>(key: K, value: Filters[K]): void {
  setFilters(toggle(view.f, key, value));
}

function playDays(): number {
  return dash.plays?.days ?? 30;
}

/* ── Filter bar ──────────────────────────────────────────────────── */

function gradePickLabel(dim: Dimension, g: GradePick): string {
  return g === 'all' ? 'All' : GRADE_LABEL[dim][g];
}

const ISSUE_ICON: Record<Issue, IconName> = { any: 'work', stream: 'stream', np: 'np', logo: 'logo', home: 'home', all: 'all' };

const ISSUE_LABEL: Record<Issue, string> = {
  any: 'Needs work',
  stream: 'Stream',
  np: 'Now playing',
  logo: 'Logo',
  home: 'Homepage',
  all: 'All stations',
};

/** Chip text for an active filter. The tabs show `issue` themselves. */
function filterLabel(key: FilterKey, f: Filters): string {
  switch (key) {
    case 'cc': return `Country: ${countryName(f.cc)}`;
    case 'tier': return f.tier === 'curated' ? 'Curated' : 'Long tail';
    case 'stream': return `Stream: ${gradePickLabel('stream', f.stream)}`;
    case 'why': return f.why === 'all' ? '' : `Fails: ${REASON_LABEL[f.why]}`;
    case 'np': return f.np === 'all' ? '' : `Now playing: ${NP_LABEL[f.np]}`;
    case 'logo': return `Logo: ${gradePickLabel('logo', f.logo)}`;
    case 'logoWhy': return f.logoWhy === 'all' ? '' : `Logo: ${LOGO_ISSUE_LABEL[f.logoWhy]}`;
    case 'home': return `Homepage: ${gradePickLabel('home', f.home)}`;
    case 'played': return 'Played only';
    case 'issue': return '';
  }
}

function option(value: string, label: string): HTMLOptionElement {
  return el('option', { value }, label);
}

function initFilterBar(): void {
  const q = must<HTMLInputElement>('f-q');
  q.value = view.f.q;
  let timer = 0;
  q.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => setFilters({ ...view.f, q: q.value }), 150);
  });

  const cc = must<HTMLSelectElement>('f-cc');
  const countries = byCountry(dash.rows)
    .filter((c) => c.cc)
    .sort((a, b) => countryName(a.cc).localeCompare(countryName(b.cc)));
  cc.replaceChildren(
    option('all', `All countries (${fmtInt(countries.length)})`),
    ...countries.map((c) => option(c.cc, `${countryName(c.cc)} · ${fmtInt(c.total)}`)),
  );
  cc.addEventListener('change', () => setFilters({ ...view.f, cc: cc.value }));

  for (const btn of document.querySelectorAll<HTMLButtonElement>('.seg__btn[data-tier]')) {
    btn.addEventListener('click', () => setFilters({ ...view.f, tier: btn.dataset.tier as Filters['tier'] }));
  }

  const played = must<HTMLInputElement>('f-played');
  played.addEventListener('change', () => setFilters({ ...view.f, played: played.checked }));
  if (!dash.plays) played.disabled = true;

  must('f-clear').addEventListener('click', () => {
    q.value = '';
    setFilters({ ...DEFAULT_FILTERS, sort: view.f.sort, dir: view.f.dir });
  });
}

function renderFilterBar(): void {
  const f = view.f;
  const q = must<HTMLInputElement>('f-q');
  if (document.activeElement !== q && q.value !== f.q) q.value = f.q;
  must<HTMLSelectElement>('f-cc').value = f.cc;
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.seg__btn[data-tier]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.tier === f.tier));
  }
  must<HTMLInputElement>('f-played').checked = f.played;

  // Country, tier and "played" have their own control in the bar; chips
  // are for the picks made in the panels.
  const chipKeys = activeFilters(f).filter((k) => filterLabel(k, f) && k !== 'cc' && k !== 'tier' && k !== 'played');
  must('chips').replaceChildren(
    ...chipKeys.map((key) => {
      const label = filterLabel(key, f);
      const btn = el('button', { type: 'button', class: 'chip' }, label, el('span', { class: 'chip__x', 'aria-hidden': 'true' }, '×'));
      btn.setAttribute('aria-label', `Remove filter ${label}`);
      btn.addEventListener('click', () => setFilters({ ...f, [key]: DEFAULT_FILTERS[key] }));
      return el('li', {}, btn);
    }),
  );
  must('f-clear').hidden = activeFilters(f).length === 0 && !f.q.trim();
}

/* ── Key figures ─────────────────────────────────────────────────── */

interface Figure {
  icon: IconName;
  title: string;
  value: string;
  sub: string;
  /** Web / iOS parts of the value: drawn as a small ring on the right. */
  split?: { web: number; ios: number };
  /** A way into the table for this figure. */
  action?: { label: string; run: () => void };
}

/** The web / iOS ring of a figure with its two numbers underneath:
 *  web on the left, iOS on the right, each in its colour. */
function splitRing(split: { web: number; ios: number }): HTMLElement {
  const part = (side: 'web' | 'ios', n: number, name: string): HTMLElement => {
    const span = el('span', { class: `tile__part tile__part--${side}` }, fmtInt(n));
    span.title = `${fmtInt(n)} ${name}`;
    return span;
  };
  return el(
    'div',
    { class: 'tile__ring' },
    platformDonut(split.web, split.ios),
    el('p', { class: 'tile__parts sd-num' }, part('web', split.web, 'web'), part('ios', split.ios, 'iOS')),
  );
}

function figureTile(fig: Figure): HTMLElement {
  let action: HTMLElement | null = null;
  if (fig.action) {
    action = el('button', { type: 'button', 'data-variant': 'ghost', 'data-size': 'sm', class: 'tile__action' }, fig.action.label, icon('chevron'));
    action.addEventListener('click', fig.action.run);
  }
  return el(
    'li',
    { class: fig.split ? 'tile tile--donut' : 'tile' },
    fig.split ? splitRing(fig.split) : null,
    el('h2', { class: 'tile__title' }, icon(fig.icon), fig.title),
    el('p', { class: 'tile__value sd-num' }, fig.value),
    // With a ring the two parts stand under it, so the line is not repeated.
    fig.split ? null : el('p', { class: 'tile__sub sd-num' }, fig.sub),
    action,
  );
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

function toTable(): void {
  must('stations').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFigures(scope: HealthRow[]): void {
  const stream = summarise(scope).stream;
  const figures: Figure[] = [
    {
      icon: 'stream',
      title: 'Stations playing',
      value: fmtPct(goodShare(stream)),
      sub: stream.checked ? `${fmtInt(stream.bad)} failing, ${fmtInt(stream.weak)} with an odd reply` : 'None checked',
      action:
        stream.bad > 0
          ? {
              label: 'Show failing',
              run: () => {
                setFilters({ ...view.f, issue: 'all', stream: 'bad', played: false });
                toTable();
              },
            }
          : undefined,
    },
  ];
  if (!dash.plays) {
    const none = 'No play data in this build';
    figures.push(
      { icon: 'yes', title: 'Share of plays on working stations', value: '—', sub: none },
      { icon: 'work', title: 'Played stations needing work', value: '—', sub: none },
    );
  } else {
    const p = playFigures(scope);
    figures.push(
      {
        icon: 'yes',
        title: 'Share of plays on working stations',
        value: fmtPct(p.playsChecked ? p.playsOnPlaying / p.playsChecked : null),
        sub: p.playedFailing
          ? `Of the last ${playDays()} days' plays, ${fmtInt(p.playsOnFailing)} went to ${plural(p.playedFailing, 'station')} whose stream fails today`
          : `No station played in the last ${playDays()} days fails today`,
      },
      {
        icon: 'work',
        title: 'Played stations needing work',
        value: fmtInt(p.playedNeedingWork),
        sub: `of ${fmtInt(p.played)} played`,
        action:
          p.playedNeedingWork > 0
            ? {
                label: 'Show work list',
                run: () => {
                  setFilters({ ...view.f, issue: 'any', played: true, sort: 'default', dir: 'asc' });
                  toTable();
                },
              }
            : undefined,
      },
    );
  }
  must('kpis').replaceChildren(...figures.map(figureTile));
}

/* ── Quality by check ────────────────────────────────────────────── */

/** When each check last ran. Now playing folds stream titles and the
 *  metadata probe, so it is as old as the older of the two. */
function lastChecked(dim: Dimension): string {
  const r = dash.runs;
  if (dim === 'stream') return r.stream ?? dash.generatedAt;
  if (dim === 'np') return [r.icy, r.metadata].filter(Boolean).sort()[0] ?? '';
  return (dim === 'logo' ? r.logo : r.homepage) ?? '';
}

/** What a segment filters on. Now playing's grades span several kinds,
 *  so only its weak and bad ends are a filter of their own. */
function checkPick(dim: Dimension, g: 'good' | 'weak' | 'bad'): (() => void) | null {
  if (dim === 'np') {
    if (g === 'weak') return () => pick('np', 'silent');
    if (g === 'bad') return () => pick('np', 'none');
    return null;
  }
  return () => pick(dim, g);
}

function checkSelected(dim: Dimension, g: 'good' | 'weak' | 'bad'): boolean {
  if (dim === 'np') return (g === 'weak' && view.f.np === 'silent') || (g === 'bad' && view.f.np === 'none');
  return view.f[dim] === g;
}

function checkRow(dim: Dimension, scope: HealthRow[]): HTMLElement {
  const s = summarise(scope)[dim];
  const labels = GRADE_LABEL[dim];
  const grades = ['good', 'weak', 'bad'] as const;
  const anyPicked = grades.some((g) => checkSelected(dim, g));

  const meter = el('div', { class: `meter${anyPicked ? ' has-pick' : ''}`, 'aria-hidden': 'true' });
  const keys = el('ul', { class: 'check__keys' });
  for (const g of grades) {
    const n = s[g];
    const selected = checkSelected(dim, g);
    if (n > 0) {
      const seg = el('i', { class: `meter__seg meter__seg--${g}${selected ? ' is-picked' : ''}` });
      seg.style.flexGrow = String(n);
      meter.append(seg);
    }
    if (g === 'good') continue;
    const action = checkPick(dim, g);
    // A 3rd-party logo may look fine: it counts toward the weak segment of
    // the bar, but is named for what it is, with a count of its own.
    const thirdParty = dim === 'logo' && g === 'weak' ? scope.filter((r) => logoIssue(r) === 'third-party').length : 0;
    const text = `${fmtInt(n - thirdParty)} ${labels[g].toLowerCase()}`;
    if (action) {
      const btn = el('button', { type: 'button', class: 'check__key', 'aria-pressed': String(selected) }, keyed(g, text));
      btn.setAttribute('aria-label', `${text}. ${selected ? 'Selected; press to clear.' : 'Press to list them.'}`);
      btn.disabled = n === 0 && !selected;
      btn.addEventListener('click', action);
      keys.append(el('li', {}, btn));
    } else {
      keys.append(el('li', {}, el('span', { class: 'check__key check__key--static' }, keyed(g, text))));
    }
    if (thirdParty > 0) {
      const on = view.f.logoWhy === 'third-party';
      const label = `${fmtInt(thirdParty)} 3rd party`;
      const btn = el('button', { type: 'button', class: 'check__key', 'aria-pressed': String(on) }, keyed('weak', label));
      btn.setAttribute('aria-label', `${label}. ${on ? 'Selected; press to clear.' : 'Press to list them.'}`);
      btn.addEventListener('click', () => pick('logoWhy', 'third-party'));
      keys.append(el('li', {}, btn));
    }
  }

  const checked = lastChecked(dim);
  const stale = !checked || (Date.now() - new Date(checked).getTime()) / DAY_MS > STALE_DAYS;
  return el(
    'li',
    { class: 'check' },
    el(
      'div',
      { class: 'check__head' },
      el('h3', { class: 'check__title', title: DIMENSION_HINT[dim] }, icon(dim), DIMENSION_LABEL[dim]),
      el('span', { class: 'check__value sd-num' }, fmtPct(goodShare(s), dim === 'stream' ? 1 : 0), el('span', { class: 'check__good' }, ` ${labels.good.toLowerCase()}`)),
    ),
    meter,
    el(
      'div',
      { class: 'check__foot' },
      keys,
      el(
        'span',
        { class: `check__when${stale ? ' check__when--stale' : ''}` },
        checked ? `Checked ${stale ? fmtDay(checked) : relDay(checked)}` : 'Not checked yet',
      ),
    ),
  );
}

function renderChecks(scope: HealthRow[]): void {
  must('checks').replaceChildren(...DIMENSIONS.map((dim) => checkRow(dim, scope)));
}

/* ── Listeners by country ────────────────────────────────────────── */

/** The listener countries as ranked bars, or null when there is no data. */
function countriesChart(limit: number, after?: () => void): HTMLElement | null {
  // Live from the Worker, split web / iOS like the other listener charts;
  // the build's own unsplit list stands in until (or unless) it answers.
  const live = listenerCountries(listenerPayload, listenerPlatform);
  const fallback = dash.plays?.countries ?? [];
  if (!live && fallback.length === 0) return null;
  // What the catalog offers each of those countries: how many stations
  // from there, and how many of them play.
  const catalog = new Map(byCountry(dash.rows).map((c) => [c.cc, c]));
  const offer = (cc: string): string => {
    const c = catalog.get(cc);
    const checked = c ? c.good + c.weak + c.bad : 0;
    return c ? `${fmtInt(c.total)} stations, ${fmtPct(checked ? c.good / checked : null, 0)} playing` : 'no stations';
  };
  const items: HBarItem[] = live
    ? live.items.slice(0, limit).map((c) => ({
        key: c.cc,
        label: countryName(c.cc),
        value: c.web + c.ios,
        platform: live.split ? { web: c.web, ios: c.ios } : undefined,
        note: offer(c.cc),
      }))
    : fallback.slice(0, limit).map(([cc, count]) => ({ key: cc, label: countryName(cc), value: count, note: offer(cc) }));
  return hbarChart(items, {
    selected: view.f.cc === 'all' ? null : view.f.cc,
    onSelect: (cc) => {
      after?.();
      pick('cc', cc);
    },
    unit: listenerPlatform === 'web' ? 'visits' : listenerPlatform === 'ios' ? 'plays' : 'visits and plays',
    empty: 'No listeners to show.',
  });
}

function renderListeners(): void {
  renderAppStore();
  const body = must('listeners-chart');
  const note = must('listeners-note');
  const legend = must('countries-legend');
  const live = listenerCountries(listenerPayload, listenerPlatform);
  legend.hidden = !live?.split;
  legend.replaceChildren(...platformLegend());
  const chart = countriesChart(LISTENER_COUNTRIES);
  must('countries-expand').hidden = !chart;
  if (!chart) {
    note.textContent = '';
    body.replaceChildren(el('p', { class: 'chart-empty' }, 'No listener data in this build.'));
    return;
  }
  const days = live ? (listenerPayload?.range_days ?? LISTENER_DAYS) : playDays();
  const what = listenerPlatform === 'web' ? 'Web visits' : listenerPlatform === 'ios' ? 'iOS plays' : 'Visits and plays';
  note.textContent = `${what} by country, last ${days} days.`;
  body.replaceChildren(chart);
}

/* ── iOS app in the App Store ────────────────────────────────────── */

function renderAppStore(): void {
  const store = appStoreView(listenerPayload);
  must('app-store').hidden = !store;
  if (!store) return;
  const r = store.recent;
  must('downloads-note').textContent =
    `Last ${r.days} days, plus ${fmtInt(r.updates)} updates. Through ${fmtDay(store.through)}.` +
    (store.deletions ? ' Deletions: devices sharing analytics only.' : '');
  // The window's total and its two parts, as a ring above the days.
  must('downloads-summary').replaceChildren(
    platformDonut(Math.max(0, r.downloads), Math.max(0, r.redownloads), { web: 'first-time', ios: 'redownloads' }),
    el(
      'div',
      { class: 'donut-figure__text' },
      el('p', { class: 'donut-figure__value sd-num' }, fmtInt(totalDownloads(r))),
      el(
        'p',
        { class: 'donut-figure__parts sd-num' },
        platformKey('web', `${fmtInt(r.downloads)} first-time`, 'downloads'),
        platformKey('ios', `${fmtInt(r.redownloads)} redownloads`, 'downloads'),
        store.deletions ? keyed('gone', `${fmtInt(r.deletions ?? 0)} deletions`) : null,
      ),
    ),
  );
  const key = (): HTMLElement[] => [platformKey('web', 'First-time', 'downloads'), platformKey('ios', 'Redownloads', 'downloads')];
  must('downloads-legend').replaceChildren(...key(), ...(store.deletions ? [keyed('gone', 'Deletions')] : []));
  must('download-countries-legend').replaceChildren(...key());
  // Drawn like the plays: first-time downloads below, redownloads on top.
  must('downloads-chart').replaceChildren(
    platformColumns(
      store.days.map((d) => ({
        day: d.day,
        label: dayLabel(d.day, store.days.length),
        web: Math.max(0, d.downloads),
        ios: Math.max(0, d.redownloads),
        below: Math.max(0, d.deletions ?? 0),
      })),
      true,
      { unit: 'downloads', web: 'first-time', ios: 'redownloads', dense: true, scheme: 'downloads', below: store.deletions ? 'deletions' : undefined },
    ),
  );
  must('download-countries-chart').replaceChildren(
    hbarChart(
      store.countries.slice(0, LISTENER_COUNTRIES).map((c) => ({
        key: c.cc,
        label: countryName(c.cc),
        value: c.total,
        platform: { web: Math.max(0, c.first), ios: Math.max(0, c.again) },
      })),
      {
        selected: view.f.cc === 'all' ? null : view.f.cc,
        onSelect: (cc) => pick('cc', cc),
        unit: 'downloads',
        platformLabels: { web: 'first-time', ios: 'redownloads' },
        scheme: 'downloads',
        empty: 'No downloads reported yet.',
      },
    ),
  );
}

/* ── History (folded away) ───────────────────────────────────────── */

function renderTrend(): void {
  // Start once the probe covered the whole catalog: before that the count
  // climbs only because more stations were being checked.
  const firstFull = dash.history.findIndex((h) => (h.freshness ?? 0) >= 0.95);
  const hist = dash.history.slice(Math.max(0, firstFull));
  let chart: HTMLElement;
  if (view.trend === 'logo') {
    const points = hist.flatMap((h) => {
      const graded = (h.logoOk ?? 0) + (h.logoWarn ?? 0) + (h.logoBad ?? 0);
      return graded > 0 ? [{ day: h.day, value: (h.logoOk ?? 0) / graded }] : [];
    });
    chart = trendChart(points, (v) => fmtPct(v, 1), 'with a good logo');
  } else if (view.trend === 'bad') {
    const points = hist.flatMap((h) => (typeof h.bad === 'number' ? [{ day: h.day, value: h.bad }] : []));
    chart = trendChart(points, fmtInt, 'failing');
  } else {
    const points = hist.flatMap((h) => {
      const checked = (h.ok ?? 0) + (h.warn ?? 0) + (h.bad ?? 0);
      return checked > 0 ? [{ day: h.day, value: (h.ok ?? 0) / checked }] : [];
    });
    chart = trendChart(points, (v) => fmtPct(v, 1), 'playing');
  }
  must('trend-chart').replaceChildren(chart);
  must('trend-bad').setAttribute('aria-selected', String(view.trend === 'bad'));
  must('trend-share').setAttribute('aria-selected', String(view.trend === 'share'));
  must('trend-logo').setAttribute('aria-selected', String(view.trend === 'logo'));
}

const AUTO_KINDS = [
  ['retired', 'Retired', 'Dead streams taken out of the catalog'],
  ['recovered', 'Back on air', 'Retired stations that played again'],
  ['urlSwapped', 'Stream replaced', 'Dead URL swapped for a working one'],
  ['logoCleared', 'Dead logo removed', 'The app shows a placeholder instead'],
  ['logoUpgraded', 'Logo moved to https', 'Same image, now allowed by the app'],
  ['logoFilled', 'Logo added or improved', 'Found on the station’s own site, picked by two judges before it ships'],
  ['review', 'Sent to review', 'Curated stations wait for a human'],
] as const;

/** Did the logos the loop added hold up? Catalog-wide, last 30 days. */
function logoFillText(): string {
  const f = dash.logoFill;
  const queue =
    f && (f.pending ?? 0) > 0
      ? ` ${fmtInt(f.pending ?? 0)} found and waiting for the vision check${f.oldestPending ? `, oldest since ${fmtDay(f.oldestPending)}` : ''}.`
      : '';
  if (!f || f.proposed === 0) return `No logos added automatically in the last 30 days.${queue}`;
  const held =
    f.survival === null
      ? 'none re-checked yet'
      : `${fmtInt(f.ok)} of ${fmtInt(f.graded)} re-checked since still load as good (${fmtPct(f.survival, 0)})`;
  return `Logos added automatically in the last 30 days: ${fmtInt(f.landed)} of ${fmtInt(f.proposed)} proposed are live; ${held}.${queue}`;
}

function renderAutomation(): void {
  must('logo-fill-note').textContent = logoFillText();
  const days = dash.automation;
  if (days.length === 0) {
    must('auto-note').textContent = 'No runs yet.';
    return;
  }
  const points = days.map((d) => {
    const total = AUTO_KINDS.reduce((n, [k]) => n + (d[k] ?? 0), 0);
    const detail = d.held
      ? ['Safety brake held every change']
      : AUTO_KINDS.filter(([k]) => (d[k] ?? 0) > 0).map(([k, label]) => `${fmtInt(d[k] ?? 0)} ${label.toLowerCase()}`);
    return { day: d.day, label: fmtDay(d.day), value: total, detail, flagged: d.held };
  });
  must('auto-chart').replaceChildren(columnChart(points, 'changes'));
  const held = days.filter((d) => d.held).length;
  must('auto-note').textContent =
    `Changes per daily run, ${fmtDay(days[0].day)} to ${fmtDay(days[days.length - 1].day)}.` +
    (held ? ` Dashed: ${held} ${held === 1 ? 'day' : 'days'} the safety brake held every change.` : '');
  must('auto-totals').replaceChildren(
    ...AUTO_KINDS.map(([k, label, hint]) =>
      el(
        'div',
        { class: 'total', title: hint },
        el('dt', { class: 'total__label' }, label),
        el('dd', { class: 'total__value sd-num' }, fmtInt(days.reduce((n, d) => n + (d[k] ?? 0), 0))),
      ),
    ),
  );
}

/* ── Stations ────────────────────────────────────────────────────── */

const SORT_HEAD: Record<Exclude<SortKey, 'default' | 'streak'>, string> = {
  name: 'Station',
  country: 'Country',
  plays: 'Plays',
  stream: 'Stream',
};

/** Column heads that are an icon with its word: data-head on the <th>. */
const HEAD: Record<string, { icon: IconName; label: string; hint: string }> = {
  country: { icon: 'country', label: 'Country', hint: 'Where the station is from' },
  plays: { icon: 'plays', label: 'Plays', hint: 'Plays in the last 30 days, and where the listeners are' },
  stream: { icon: 'stream', label: 'Stream', hint: DIMENSION_HINT.stream },
  np: { icon: 'np', label: 'Titles', hint: DIMENSION_HINT.np },
  lyrics: { icon: 'lyrics', label: 'Lyrics', hint: 'Can the app look up lyrics for what is on air?' },
  program: { icon: 'program', label: 'Program', hint: 'Does the app have the programme schedule?' },
  logo: { icon: 'logo', label: 'Logo', hint: DIMENSION_HINT.logo },
  home: { icon: 'home', label: 'Home', hint: DIMENSION_HINT.home },
};

const issueTabs = new Map<Issue, HTMLButtonElement>();

function initTable(): void {
  const tabs = must('issue-tabs');
  for (const issue of ISSUES) {
    const btn = el('button', { type: 'button', class: 'sd-tab', role: 'tab' });
    btn.addEventListener('click', () => setFilters({ ...view.f, issue }));
    issueTabs.set(issue, btn);
    tabs.append(btn);
  }
  for (const th of document.querySelectorAll<HTMLTableCellElement>('th[data-sort]')) {
    const key = th.dataset.sort as keyof typeof SORT_HEAD;
    const head = HEAD[th.dataset.head ?? ''];
    const btn = el('button', { type: 'button', class: 'sort' }, head ? icon(head.icon) : null, SORT_HEAD[key], el('span', { class: 'sort__arrow', 'aria-hidden': 'true' }));
    if (head) th.title = head.hint;
    btn.addEventListener('click', () => {
      const f = view.f;
      // First click: ascending (most plays / worst stream first), second flips, third resets.
      const next: Pick<Filters, 'sort' | 'dir'> =
        f.sort !== key ? { sort: key, dir: 'asc' } : f.dir === 'asc' ? { sort: key, dir: 'desc' } : { sort: 'default', dir: 'asc' };
      setFilters({ ...f, ...next });
    });
    th.append(btn);
  }
  for (const th of document.querySelectorAll<HTMLTableCellElement>('th[data-head]:not([data-sort])')) {
    const head = HEAD[th.dataset.head ?? ''];
    if (!head) continue;
    th.title = head.hint;
    th.append(el('span', { class: 'th__head' }, icon(head.icon), el('span', { class: 'th__label' }, head.label)));
  }
  must('page-prev').addEventListener('click', () => {
    view.page = Math.max(0, view.page - 1);
    renderTable();
  });
  must('page-next').addEventListener('click', () => {
    view.page += 1;
    renderTable();
  });
}

function renderIssueTabs(): void {
  // Each tab counts what it would list with every other filter kept.
  const base = filterRows(dash.rows, view.f, 'issue');
  for (const [issue, btn] of issueTabs) {
    const n = issue === 'all' ? base.length : base.filter((r) => hasIssue(r, issue)).length;
    btn.replaceChildren(icon(ISSUE_ICON[issue]), ISSUE_LABEL[issue], el('span', { class: 'tab__count sd-num' }, fmtInt(n)));
    btn.setAttribute('aria-selected', String(view.f.issue === issue));
  }
}

const GRADE_STATE: Record<Grade, MarkState> = { good: 'good', weak: 'weak', bad: 'bad', skip: 'none' };

/** A check as one icon; the word is in the tooltip and, on a phone, beside it. */
function dimCell(row: HealthRow, dim: Dimension, title: string): HTMLElement {
  const g = grade(row, dim);
  const label = g === 'skip' ? 'Not checked' : GRADE_LABEL[dim][g];
  return el('td', { class: 'col-dim', 'data-label': DIMENSION_LABEL[dim] }, stateMark(GRADE_STATE[g], label, { title: `${DIMENSION_LABEL[dim]}: ${title}`, iconOnly: true }));
}

/** Lyrics and programme: there or not, never a fault. */
function featureCell(row: HealthRow, f: Feature): HTMLElement {
  const state = feature(row, f);
  return el(
    'td',
    { class: 'col-dim', 'data-label': FEATURE_LABEL[f] },
    stateMark(state === 'yes' ? 'yes' : 'none', state === 'yes' ? 'Yes' : state === 'no' ? 'No' : 'Not checked', { title: FEATURE_TEXT[f][state], iconOnly: true }),
  );
}

/** Codec for playing streams; a plain reason (keeping HTTP codes) and how
 *  long it has lasted otherwise. */
function streamLabel(row: HealthRow): string {
  if (grade(row, 'stream') === 'skip') return 'Not checked';
  let label = streamDetailLabel(row);
  if (row.stream === 'bad' && !/^HTTP /.test(row.streamDetail)) {
    const why = failReason(row);
    if (why) label = REASON_LABEL[why];
  }
  return row.streakDays > 0 ? `${label}, ${row.streakDays} ${row.streakDays === 1 ? 'day' : 'days'}` : label;
}

function playsCell(row: HealthRow, max: number): HTMLElement {
  const td = el('td', { class: 'col-plays', 'data-label': 'Plays' });
  if (row.plays <= 0) {
    td.append(el('span', { class: 'plays__none' }, '—'));
    return td;
  }
  const bar = el('i', { class: 'plays__bar', 'aria-hidden': 'true' });
  bar.style.width = `${Math.max(2, (row.plays / max) * 100)}%`;
  td.append(el('span', { class: 'plays__num sd-num' }, fmtInt(row.plays)), el('span', { class: 'plays__track' }, bar));
  if (row.listeners.length) {
    const where = row.listeners.map(([cc, n]) => `${countryName(cc)} ${fmtInt(n)}`).join(', ');
    td.append(el('span', { class: 'plays__where', title: `Listeners by country: ${where}` }, row.listeners.slice(0, 3).map(([cc, n]) => `${cc} ${fmtInt(n)}`).join(' · ')));
  }
  return td;
}

/** The logo check with its reason spelled out when it is not good: "weak"
 *  alone hides whether the image is small, gone, or hosted somewhere we
 *  don't control. */
function logoCell(row: HealthRow): HTMLElement {
  const g = grade(row, 'logo');
  const reason = logoDetailLabel(row);
  if (g === 'good' || g === 'skip') return dimCell(row, 'logo', reason);
  return el(
    'td',
    { class: 'col-dim col-logo', 'data-label': DIMENSION_LABEL.logo },
    stateMark(GRADE_STATE[g], reason, { title: logoIssue(row) === 'third-party' ? 'Logo: 3rd party (hosted by a directory, not the station)' : `Logo: ${reason}` }),
  );
}

/* ── Station info ────────────────────────────────────────────────── */

/** One row of the info card: label, value, and where it leads. */
function infoLink(label: string, value: string, href: string): HTMLElement {
  return el(
    'a',
    { class: 'info__row', href, target: '_blank', rel: 'noopener noreferrer' },
    el('span', { class: 'info__k' }, label),
    el('span', { class: 'info__v' }, value),
    icon('external'),
  );
}

function infoCellOf(label: string, value: string): HTMLElement {
  return el('div', { class: 'info__cell' }, el('div', { class: 'info__k' }, label), el('div', { class: 'info__v sd-num' }, value));
}

/** The app's station-info card (Now Playing): format, country, a count,
 *  then stream and site links. The app shows live listeners; here the
 *  third figure is the station's plays. */
function fillInfoCard(row: HealthRow): void {
  const d = details.get(row.id);
  const site = webLink(d?.home);
  const stream = webLink(d?.stream);
  const links: HTMLElement[] = [];
  if (stream) links.push(infoLink('Stream', hostOf(stream), stream));
  if (site) links.push(infoLink('Site', hostOf(site), site));
  links.push(
    infoLink('App', 'Open on rrradio', `${BASE}station/${encodeURIComponent(row.id)}/`),
    infoLink('Tracker', 'Station record', `${BASE}station-tracker.html#/station/${encodeURIComponent(row.id)}`),
  );
  must('station-info').replaceChildren(
    el('p', { class: 'info__name' }, row.name),
    el(
      'div',
      { class: 'info__meta' },
      infoCellOf('Format', (d && formatLabel(d)) || '—'),
      infoCellOf('Country', row.cc ? countryName(row.cc) : '—'),
      infoCellOf('Plays', dash.plays ? fmtInt(row.plays) : '—'),
    ),
    el('div', { class: 'info__links' }, ...links),
  );
}

let infoAnchor: HTMLElement | null = null;

function initInfoCard(): void {
  const card = must('station-info');
  // Popovers open at the viewport origin; pin this one beside its button, kept on screen.
  const place = (): void => {
    if (!infoAnchor) return;
    const a = infoAnchor.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    const left = Math.min(a.left, window.innerWidth - box.width - 8);
    const below = a.bottom + 6 + box.height <= window.innerHeight;
    card.style.left = `${Math.max(8, left)}px`;
    card.style.top = `${Math.max(8, below ? a.bottom + 6 : a.top - 6 - box.height)}px`;
  };
  card.addEventListener('toggle', (e) => {
    if ((e as ToggleEvent).newState === 'open') place();
  });
  // The card follows its button when the page moves (a scroll, or the
  // layout settling as fonts arrive), and leaves once the button is gone
  // from view. Closing on any movement made it vanish under a slow load.
  const follow = (): void => {
    if (!card.matches(':popover-open') || !infoAnchor) return;
    const a = infoAnchor.getBoundingClientRect();
    const gone = !infoAnchor.isConnected || a.bottom < 0 || a.top > window.innerHeight;
    if (gone) card.hidePopover();
    else place();
  };
  window.addEventListener('scroll', follow, { passive: true });
  window.addEventListener('resize', follow);
}

/** The station's country as its flag; the name is the tooltip (and is
 *  written out on phones, where the row has the room and no hover). */
function countryCell(row: HealthRow): HTMLElement {
  if (!row.cc) return el('td', { class: 'col-cc', 'data-label': 'Country' }, '—');
  const name = countryName(row.cc);
  return el(
    'td',
    { class: 'col-cc', 'data-label': 'Country', title: name },
    el('span', { class: 'cc__flag', role: 'img', 'aria-label': name }, flagEmoji(row.cc) || row.cc),
    el('span', { class: 'cc__name', 'aria-hidden': 'true' }, name),
  );
}

/** Info button (the full card) and, where the station has one, a direct
 *  link to its website. */
function infoCell(row: HealthRow): HTMLElement {
  const info = el('button', { type: 'button', class: 'info-btn', popovertarget: 'station-info', popovertargetaction: 'show' }, icon('info'));
  info.setAttribute('aria-label', `Station info: ${row.name}`);
  info.title = 'Station info';
  // Listeners run before the popover opens, so the card is filled in time.
  info.addEventListener('click', () => {
    infoAnchor = info;
    fillInfoCard(row);
  });
  const td = el('td', { class: 'col-info', 'data-label': 'Info' }, info);
  const site = webLink(details.get(row.id)?.home);
  if (site) {
    const link = el('a', { class: 'info-btn', href: site, target: '_blank', rel: 'noopener noreferrer', title: `Website: ${hostOf(site)}` }, icon('external'));
    link.setAttribute('aria-label', `Website of ${row.name}`);
    td.append(link);
  }
  return td;
}

/** Up to two initials, as the app draws a station with no logo. */
function initials(name: string): string {
  const letters = name
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join('')
    .toUpperCase();
  return letters || '··';
}

/** The station's logo as the app shows it: a round tile, initials when
 *  there is no logo or it fails to load. */
function logoTile(row: HealthRow): HTMLElement {
  const tile = el('span', { class: 'fav', 'aria-hidden': 'true' });
  const drawInitials = (): void => tile.replaceChildren(el('span', {}, initials(row.name)));
  const url = logoUrl(row.id);
  if (!url) {
    drawInitials();
    return tile;
  }
  const img = el('img', { src: url, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', drawInitials, { once: true });
  tile.append(img);
  return tile;
}

function stationRow(row: HealthRow, maxPlays: number): HTMLElement {
  const streamG = grade(row, 'stream');
  const homeG = grade(row, 'home');
  return el(
    'tr',
    {},
    el(
      'td',
      { class: 'col-station' },
      el(
        'div',
        { class: 'station' },
        logoTile(row),
        el(
          'div',
          { class: 'station__text' },
          el('a', { class: 'station__name', href: `${BASE}station/${encodeURIComponent(row.id)}/` }, row.name),
          el(
            'span',
            { class: 'station__meta' },
            el('a', { class: 'station__id', href: `${BASE}station-tracker.html#/station/${encodeURIComponent(row.id)}`, title: 'Open in the station tracker' }, row.id),
            row.tier === 'curated' ? el('span', { class: 'sd-badge' }, 'Curated') : null,
          ),
        ),
      ),
    ),
    infoCell(row),
    countryCell(row),
    playsCell(row, maxPlays),
    el(
      'td',
      { class: 'col-stream', 'data-label': 'Stream' },
      stateMark(GRADE_STATE[streamG], streamLabel(row), { title: streamG === 'skip' ? 'Not checked yet' : `${GRADE_LABEL.stream[streamG]}: ${row.streamDetail}` }),
    ),
    dimCell(row, 'np', NP_LABEL[row.np]),
    featureCell(row, 'lyrics'),
    featureCell(row, 'program'),
    logoCell(row),
    dimCell(row, 'home', homeG === 'skip' ? 'Not checked' : GRADE_LABEL.home[homeG]),
  );
}

let tableRows: HealthRow[] = [];
let maxPlays = 1;

function renderTable(): void {
  const total = tableRows.length;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  view.page = Math.min(view.page, pages - 1);
  const start = view.page * PAGE;
  const slice = tableRows.slice(start, start + PAGE);
  must('table-body').replaceChildren(
    ...(slice.length
      ? slice.map((r) => stationRow(r, maxPlays))
      : [el('tr', {}, el('td', { class: 'empty', colspan: '10' }, 'No station matches these filters.'))]),
  );
  must('page-info').textContent = total ? `${fmtInt(start + 1)}–${fmtInt(start + slice.length)} of ${fmtInt(total)}` : '';
  must<HTMLButtonElement>('page-prev').disabled = view.page === 0;
  must<HTMLButtonElement>('page-next').disabled = view.page >= pages - 1;

  for (const th of document.querySelectorAll<HTMLTableCellElement>('th[data-sort]')) {
    const on = th.dataset.sort === view.f.sort;
    th.setAttribute('aria-sort', on ? (view.f.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    const arrow = th.querySelector('.sort__arrow');
    if (arrow) arrow.textContent = on ? (view.f.dir === 'asc' ? '↑' : '↓') : '';
  }
}

/* ── Render ──────────────────────────────────────────────────────── */

function render(): void {
  hideTip();
  const scope = scopeRows(dash.rows, view.f);
  const rows = filterRows(dash.rows, view.f);
  tableRows = sortRows(rows, view.f.sort, view.f.dir);
  maxPlays = Math.max(1, ...scope.map((r) => r.plays));
  must('result-line').textContent =
    scope.length !== dash.rows.length
      ? `${fmtInt(scope.length)} of ${fmtInt(dash.rows.length)} stations in view`
      : `${fmtInt(dash.rows.length)} stations`;
  must('table-count').textContent = `${plural(rows.length, 'station')}, ${view.f.sort === 'default' ? 'most played first' : 'sorted'}`;
  renderFilterBar();
  renderFigures(scope);
  renderChecks(scope);
  renderListeners();
  renderIssueTabs();
  renderTable();
}

function renderMeta(): void {
  const parts = [
    `${fmtInt(dash.counts.countries)} countries`,
    `${fmtInt(dash.counts.curated)} curated`,
    `checked ${fmtDateTime(dash.runs.stream ?? dash.generatedAt)}`,
  ];
  if (dash.plays?.at) parts.push(`plays as of ${fmtDateTime(dash.plays.at)}`);
  // The total leads on phones; in the filter bar the result line beside it says it.
  must('dash-meta').replaceChildren(el('span', { class: 'dash-head__total' }, `${fmtInt(dash.counts.published)} stations · `), parts.join(' · '));
}

function wireStaticControls(): void {
  const trend = (id: string, kind: View['trend']): void =>
    must(id).addEventListener('click', () => {
      view.trend = kind;
      renderTrend();
    });
  trend('trend-bad', 'bad');
  trend('trend-share', 'share');
  trend('trend-logo', 'logo');
  window.addEventListener('scroll', hideTip, { passive: true });
}

/** What is pinned at the top: the masthead (top nav + section nav) and,
 *  on desktop, the filter bar under it. Their heights change with the
 *  window width and the filter chips; sticky things and anchors read them. */
function stickyHeight(): number {
  const bar = must('filterbar');
  const pinned = !bar.hidden && getComputedStyle(bar).position === 'sticky';
  return must('masthead').offsetHeight + (pinned ? bar.offsetHeight : 0);
}

/** On phones the filter bar belongs with the list it filters, not above
 *  the page title: it moves into the Stations section, and back under
 *  the masthead on wider screens. */
function placeFilterBar(): void {
  const bar = must('filterbar');
  const mast = must('masthead');
  const tabs = must('issue-tabs');
  const phone = window.matchMedia('(max-width: 760px)');
  // The page title rides in the bar's first row, left of the search;
  // on phones it stays at the top of the page.
  // The catalog line follows the result line in the bar's second row.
  const title = must('page-title');
  const meta = must('dash-meta');
  const head = title.closest('section') ?? meta.parentElement;
  const place = (): void => {
    if (phone.matches) {
      tabs.before(bar);
      head?.append(title, meta);
    } else {
      mast.after(bar);
      must('f-q').parentElement?.prepend(title);
      must('result-line').after(meta);
    }
  };
  phone.addEventListener('change', place);
  place();
}

function trackStickyTop(): void {
  const mast = must('masthead');
  const bar = must('filterbar');
  const set = (): void => {
    const root = document.documentElement.style;
    root.setProperty('--mast-h', `${mast.offsetHeight}px`);
    root.setProperty('--sticky-top', `${stickyHeight()}px`);
  };
  const ro = new ResizeObserver(set);
  ro.observe(mast);
  ro.observe(bar);
  window.addEventListener('resize', set);
  set();
}

/** Section nav: mark the section in view. */
function initSectionNav(): void {
  const links = [...must('secnav').querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
  const targets = links.map((a) => document.getElementById(a.hash.slice(1)));
  const mark = (): void => {
    const line = stickyHeight() + 24;
    let current = 0;
    let top = -Infinity;
    targets.forEach((t, i) => {
      if (!t) return;
      const y = t.getBoundingClientRect().top;
      // Side-by-side sections share a top: the first of them keeps the mark.
      if (y <= line && y > top + 1) {
        current = i;
        top = y;
      }
    });
    // At the very bottom the last section may never reach the line.
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
      targets.forEach((t, i) => {
        if (t && t.getBoundingClientRect().top < window.innerHeight) current = i;
      });
    }
    links.forEach((a, i) => {
      if (i === current) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  };
  window.addEventListener('scroll', mark, { passive: true });
  window.addEventListener('resize', mark);
  mark();
}

async function boot(): Promise<void> {
  const status = must('load-status');
  try {
    dash = await loadDashboard();
  } catch (err) {
    status.textContent = `Couldn’t load today’s checks (${err instanceof Error ? err.message : 'unknown error'}). Try again in a minute.`;
    status.classList.add('is-error');
    return;
  }
  status.hidden = true;
  must('dash').hidden = false;
  must('filterbar').hidden = false;
  placeFilterBar();
  renderMeta();
  void loadListeners();
  initFilterBar();
  initTable();
  initInfoCard();
  initChartDialog();
  wireStaticControls();
  renderTrend();
  renderAutomation();
  render();
  trackStickyTop();
  initSectionNav();
  // Logos and the info column arrive after the first paint.
  await loadDetails();
  renderTable();
  // Rows are final from here on (the e2e waits for this before it clicks).
  must('table-body').dataset.details = 'ready';
}

void boot();
