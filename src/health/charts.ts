/**
 * Interactive chart pieces for the catalog-health dashboard: ranked
 * horizontal bars (plain or split playing / odd / failing), a daily column
 * chart and a shared hover tooltip. Built with createElement and sized
 * through the CSSOM — the page's CSP allows no inline style attributes.
 *
 * Colour language (health.css): healthy is neutral grey, odd is amber,
 * failing is crimson, and the current pick is the accent red. Every bar
 * carries its number as text, so nothing depends on colour alone.
 */

import { el, fmtInt } from './ui';

/* ── Tooltip ─────────────────────────────────────────────────────── */

let tipNode: HTMLElement | null = null;

function tip(): HTMLElement {
  if (!tipNode) {
    tipNode = el('div', { class: 'tip', role: 'tooltip', hidden: '' });
    document.body.append(tipNode);
  }
  return tipNode;
}

/** Show the tooltip next to the pointer, flipped to stay on screen. */
export function showTip(x: number, y: number, lines: (string | Node)[]): void {
  const node = tip();
  node.replaceChildren(...lines.map((l, i) => el('p', { class: i === 0 ? 'tip__head' : 'tip__line' }, l)));
  node.hidden = false;
  const box = node.getBoundingClientRect();
  const pad = 12;
  const left = x + pad + box.width > window.innerWidth ? x - pad - box.width : x + pad;
  const top = y + pad + box.height > window.innerHeight ? y - pad - box.height : y + pad;
  node.style.left = `${Math.max(4, left)}px`;
  node.style.top = `${Math.max(4, top)}px`;
}

export function hideTip(): void {
  if (tipNode) tipNode.hidden = true;
}

function hover(target: HTMLElement, lines: () => (string | Node)[]): void {
  target.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    showTip(e.clientX, e.clientY, lines());
  });
  target.addEventListener('pointerleave', hideTip);
}

/** A swatch + text, for tooltips and legends: identity is never colour alone. */
export function keyed(grade: 'good' | 'weak' | 'bad' | 'plain' | 'gone', text: string): HTMLElement {
  return el('span', { class: 'keyed' }, el('i', { class: `swatch swatch--${grade}`, 'aria-hidden': 'true' }), text);
}

/** Good / weak / bad parts of one bar. */
export interface Split {
  good: number;
  weak: number;
  bad: number;
}

/* ── Ranked horizontal bars ──────────────────────────────────────── */

export interface HBarItem {
  key: string;
  label: string;
  /** Bar length. For split bars, the row total (unchecked included). */
  value: number;
  split?: Split;
  /** Web and iOS parts of the bar, instead of `split`. */
  platform?: { web: number; ios: number };
  /** Text after the number, e.g. "97% playing". */
  note?: string;
}

export interface HBarOptions {
  selected: string | null;
  onSelect: (key: string) => void;
  /** What one unit is, for tooltips and screen readers ("stations"). */
  unit: string;
  splitLabels?: Record<keyof Split, string>;
  /** Names of the two `platform` parts, when they are not web and iOS. */
  platformLabels?: { web: string; ios: string };
  /** Other colours for the two `platform` parts. */
  scheme?: 'downloads';
  empty?: string;
}

export function hbarChart(items: HBarItem[], opts: HBarOptions): HTMLElement {
  if (items.length === 0) return el('p', { class: 'chart-empty' }, opts.empty ?? 'Nothing matches the filters.');
  const max = Math.max(...items.map((i) => i.value), 1);
  const parts = opts.platformLabels ?? { web: 'web', ios: 'iOS' };
  const list = el('ul', { class: `hbars${opts.selected ? ' has-pick' : ''}` });
  for (const item of items) {
    const picked = item.key === opts.selected;
    const track = el('span', { class: 'hbar__track', 'aria-hidden': 'true' });
    const lane = el('span', { class: 'hbar__lane' });
    lane.style.width = `${(item.value / max) * 100}%`;
    if (item.split) {
      for (const g of ['good', 'weak', 'bad'] as const) {
        const v = item.split[g];
        if (v <= 0) continue;
        const seg = el('i', { class: `hbar__seg hbar__seg--${g}` });
        seg.style.flexGrow = String(v);
        lane.append(seg);
      }
      // Unchecked rows keep their length but get no fill.
      const rest = item.value - item.split.good - item.split.weak - item.split.bad;
      if (rest > 0) {
        const seg = el('i', { class: 'hbar__seg hbar__seg--rest' });
        seg.style.flexGrow = String(rest);
        lane.append(seg);
      }
    } else if (item.platform) {
      for (const side of ['web', 'ios'] as const) {
        if (item.platform[side] <= 0) continue;
        const seg = el('i', { class: `hbar__seg hbar__seg--${side}` });
        seg.style.flexGrow = String(item.platform[side]);
        lane.append(seg);
      }
    } else {
      lane.append(el('i', { class: 'hbar__seg hbar__seg--plain' }));
    }
    track.append(lane);

    const button = el(
      'button',
      { type: 'button', class: 'hbar', 'aria-pressed': String(picked) },
      el('span', { class: 'hbar__label' }, item.label),
      track,
      el('span', { class: 'hbar__value sd-num' }, fmtInt(item.value), item.note ? el('span', { class: 'hbar__note' }, item.note) : null),
    );
    const words = [`${item.label}: ${fmtInt(item.value)} ${opts.unit}`];
    if (item.split && opts.splitLabels) {
      for (const g of ['good', 'weak', 'bad'] as const) words.push(`${fmtInt(item.split[g])} ${opts.splitLabels[g]}`);
    }
    if (item.platform) words.push(`${fmtInt(item.platform.web)} ${parts.web}`, `${fmtInt(item.platform.ios)} ${parts.ios}`);
    button.setAttribute('aria-label', `${words.join(', ')}. ${picked ? 'Selected; press to clear.' : 'Press to filter.'}`);
    button.addEventListener('click', () => {
      hideTip();
      opts.onSelect(item.key);
    });
    hover(button, () => {
      const lines: (string | Node)[] = [`${item.label} · ${fmtInt(item.value)} ${opts.unit}`];
      if (item.split && opts.splitLabels) {
        for (const g of ['good', 'weak', 'bad'] as const) {
          if (item.split[g] > 0) lines.push(keyed(g, `${fmtInt(item.split[g])} ${opts.splitLabels[g]}`));
        }
      }
      if (item.platform) {
        lines.push(
          platformKey('web', `${fmtInt(item.platform.web)} ${parts.web}`, opts.scheme),
          platformKey('ios', `${fmtInt(item.platform.ios)} ${parts.ios}`, opts.scheme),
        );
      }
      lines.push(picked ? 'Click to clear' : 'Click to filter');
      return lines;
    });
    list.append(el('li', {}, button));
  }
  return list;
}

/* ── Daily columns ───────────────────────────────────────────────── */

export interface ColumnPoint {
  day: string;
  label: string;
  value: number;
  /** Tooltip lines under the headline. */
  detail: (string | Node)[];
  /** Drawn as a short dashed stub: e.g. a day the safety brake held every change. */
  flagged?: boolean;
}

export function columnChart(points: ColumnPoint[], unit: string): HTMLElement {
  if (points.length === 0) return el('p', { class: 'chart-empty' }, 'No runs yet.');
  const max = Math.max(...points.map((p) => p.value), 1);
  const plot = el('div', { class: 'cols', role: 'img' });
  for (const p of points) {
    const col = el('span', { class: `col${p.flagged ? ' col--flagged' : ''}` });
    const bar = el('i', { class: 'col__bar' });
    if (!p.flagged) bar.style.height = `${(p.value / max) * 100}%`;
    col.append(bar);
    hover(col, () => [`${p.label} · ${fmtInt(p.value)} ${unit}`, ...p.detail]);
    plot.append(col);
  }
  const total = points.reduce((s, p) => s + p.value, 0);
  plot.setAttribute('aria-label', `${fmtInt(total)} ${unit} over ${points.length} days, at most ${fmtInt(max)} on one day.`);
  return el(
    'div',
    { class: 'colchart' },
    el('div', { class: 'colchart__frame' }, el('span', { class: 'colchart__max sd-num', 'aria-hidden': 'true' }, fmtInt(max)), plot),
    el(
      'div',
      { class: 'colchart__x', 'aria-hidden': 'true' },
      el('span', {}, points[0].label),
      el('span', {}, points[points.length - 1].label),
    ),
  );
}

/* ── Listener charts: web and iOS plays ──────────────────────────── */

export interface PlatformDay {
  day: string;
  /** Day of the month, under the column. */
  label: string;
  web: number;
  ios: number;
  /** A count drawn downwards from the baseline (app deletions). */
  below?: number;
}

/** The part above the baseline takes its share of the height. */
function plotOf(plot: HTMLElement, max: number): HTMLElement {
  plot.style.flexGrow = String(max);
  return plot;
}

/** The part below the baseline: one bar growing downwards. */
function underOf(n: number, max: number): HTMLElement {
  const under = el('span', { class: 'pcol__under' });
  under.style.flexGrow = String(max);
  if (n > 0) {
    const bar = el('i', { class: 'pcol__gone' });
    bar.style.height = `${Math.max(4, (n / max) * 100)}%`;
    under.append(bar);
  }
  return under;
}

/** One stacked column per day, web below and iOS on top, with the
 *  day's total above it (the Stats sheet's "Plays per day"). */
export function platformColumns(
  days: PlatformDay[],
  split: boolean,
  /** Other wording for charts that reuse the two-part column, and
   *  `dense` for a month of days instead of a week. */
  opts: { unit?: string; web?: string; ios?: string; dense?: boolean; scheme?: 'downloads'; below?: string } = {},
): HTMLElement {
  const unit = opts.unit ?? 'plays';
  if (days.length === 0) return el('p', { class: 'chart-empty' }, `No ${unit} to show.`);
  const max = Math.max(...days.map((d) => d.web + d.ios), 1);
  const plot = el('div', { class: `pcols${opts.dense ? ' pcols--dense' : ''}`, role: 'img' });
  // Counts below the baseline share the scale of the columns above it.
  const maxBelow = opts.below ? Math.max(...days.map((d) => d.below ?? 0), 0) : 0;
  for (const d of days) {
    const total = d.web + d.ios;
    const stack = el('span', { class: 'pcol__stack' });
    stack.style.height = `${total > 0 ? Math.max(2, (total / max) * 100) : 0}%`;
    for (const side of ['ios', 'web'] as const) {
      if (d[side] <= 0) continue;
      const seg = el('i', { class: `pcol__seg pcol__seg--${side}` });
      seg.style.flexGrow = String(d[side]);
      stack.append(seg);
    }
    const col = el(
      'span',
      { class: 'pcol' },
      plotOf(el('span', { class: 'pcol__plot' }, el('span', { class: 'pcol__num sd-num' }, total > 0 ? fmtInt(total) : ''), stack), max),
      maxBelow > 0 ? underOf(d.below ?? 0, maxBelow) : null,
      // A day without a label still takes the label's line, or its bar would
      // reach lower than its neighbours' (the month view labels every fifth day).
      el('span', { class: 'pcol__day sd-num' }, d.label || '\u00a0'),
    );
    hover(col, () => {
      const lines: (string | Node)[] = [`${d.day} · ${fmtInt(total)} ${unit}`];
      if (split) {
        lines.push(
          platformKey('web', `${fmtInt(d.web)} ${opts.web ?? 'web'}`, opts.scheme),
          platformKey('ios', `${fmtInt(d.ios)} ${opts.ios ?? 'iOS'}`, opts.scheme),
        );
      }
      if (opts.below && maxBelow > 0) lines.push(keyed('gone', `${fmtInt(d.below ?? 0)} ${opts.below}`));
      return lines;
    });
    plot.append(col);
  }
  const sum = days.reduce((n, d) => n + d.web + d.ios, 0);
  plot.setAttribute('aria-label', `${fmtInt(sum)} ${unit} over ${days.length} days, at most ${fmtInt(max)} on one day.`);
  // The month under the day numbers, each as wide as its days.
  const months = el('div', { class: `pcols__months${opts.dense ? ' pcols__months--dense' : ''}`, 'aria-hidden': 'true' });
  for (const span of monthSpans(days.map((d) => d.day))) {
    const cell = el('span', { class: 'pcols__month' }, span.label);
    cell.style.flexGrow = String(span.days);
    months.append(cell);
  }
  return el('div', { class: 'pcols-wrap' }, plot, months);
}

/** A legend entry that filters: pressed shows only that side. */
export function platformToggle(side: 'web' | 'ios', text: string, active: 'all' | 'web' | 'ios', onToggle: (side: 'web' | 'ios') => void): HTMLElement {
  const pressed = active === side;
  const button = el(
    'button',
    { type: 'button', class: `keyed keyed--toggle${active !== 'all' && !pressed ? ' is-off' : ''}`, 'aria-pressed': String(pressed) },
    el('i', { class: `swatch swatch--${side}`, 'aria-hidden': 'true' }),
    text,
  );
  button.title = pressed ? `Showing ${text} only. Press to show both.` : `Show ${text} only`;
  button.addEventListener('click', () => onToggle(side));
  return button;
}

/** `scheme` picks other colours for the two parts where they are not
 *  web and iOS (the App Store downloads). */
export function platformKey(side: 'web' | 'ios', text: string, scheme?: 'downloads'): HTMLElement {
  return el(
    'span',
    { class: scheme ? `keyed keyed--${scheme}` : 'keyed' },
    el('i', { class: `swatch swatch--${side}`, 'aria-hidden': 'true' }),
    text,
  );
}

const MONTH_LONG = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });
const MONTH_SHORT = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });

/** The months a run of days covers, with how many days fall in each. */
export function monthSpans(days: string[]): { label: string; days: number }[] {
  const spans: { key: string; days: number }[] = [];
  for (const day of days) {
    const key = day.slice(0, 7);
    const last = spans[spans.length - 1];
    if (last && last.key === key) last.days++;
    else spans.push({ key, days: 1 });
  }
  const name = spans.length === 1 ? MONTH_LONG : MONTH_SHORT;
  return spans.map((s) => {
    const date = new Date(`${s.key}-01T00:00:00Z`);
    return { label: Number.isNaN(date.getTime()) ? '' : name.format(date), days: s.days };
  });
}

export interface PlatformBar {
  name: string;
  web: number;
  ios: number;
}

/** Ranked stations, each bar split web / iOS (the Stats sheet's "Top
 *  stations"). A row is a button: it finds that station in the table. */
export function platformBars(items: PlatformBar[], split: boolean, onSelect: (name: string) => void): HTMLElement {
  if (items.length === 0) return el('p', { class: 'chart-empty' }, 'No plays to show.');
  const max = Math.max(...items.map((i) => i.web + i.ios), 1);
  const list = el('ul', { class: 'hbars' });
  for (const item of items) {
    const total = item.web + item.ios;
    const lane = el('span', { class: 'hbar__lane' });
    lane.style.width = `${(total / max) * 100}%`;
    for (const side of ['web', 'ios'] as const) {
      if (item[side] <= 0) continue;
      const seg = el('i', { class: `hbar__seg hbar__seg--${side}` });
      seg.style.flexGrow = String(item[side]);
      lane.append(seg);
    }
    const button = el(
      'button',
      { type: 'button', class: 'hbar hbar--station' },
      el('span', { class: 'hbar__label' }, item.name),
      el('span', { class: 'hbar__track', 'aria-hidden': 'true' }, lane),
      el('span', { class: 'hbar__value sd-num' }, fmtInt(total)),
    );
    button.setAttribute(
      'aria-label',
      `${item.name}: ${fmtInt(total)} plays${split ? `, ${fmtInt(item.web)} web, ${fmtInt(item.ios)} iOS` : ''}. Press to find it in the table.`,
    );
    button.addEventListener('click', () => {
      hideTip();
      onSelect(item.name);
    });
    hover(button, () => {
      const lines: (string | Node)[] = [`${item.name} · ${fmtInt(total)} plays`];
      if (split) lines.push(platformKey('web', `${fmtInt(item.web)} web`), platformKey('ios', `${fmtInt(item.ios)} iOS`));
      lines.push('Click to find in the table');
      return lines;
    });
    list.append(el('li', {}, button));
  }
  return list;
}

/** A small ring in two arcs, web on the left and iOS on the right, with a gap between them like
 *  the gap between the parts of a column. The numbers stand beside it as
 *  text, so the ring is decoration with a label. */
export function platformDonut(web: number, ios: number, labels: { web: string; ios: string } = { web: 'web', ios: 'iOS' }): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const total = web + ios;
  const share = total > 0 ? (web / total) * 100 : 0;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('class', 'donut');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${Math.round(share)}% ${labels.web}, ${100 - Math.round(share)}% ${labels.ios}`);
  // Gap between the arcs, in hundredths of the ring; none when one side is all of it.
  const gap = web > 0 && ios > 0 ? 1.6 : 0;
  for (const side of ['ios', 'web'] as const) {
    const part = side === 'web' ? share : 100 - share;
    if (total > 0 && part <= 0) continue;
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '20');
    c.setAttribute('cy', '20');
    c.setAttribute('r', '15');
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke-width', '7');
    c.setAttribute('pathLength', '100');
    c.setAttribute('class', `donut__${side}`);
    if (total > 0) {
      // Web is the left half, as in the legend and the numbers under the
      // ring: iOS runs clockwise from twelve o'clock, web takes the rest.
      const start = side === 'ios' ? 0 : 100 - share;
      c.setAttribute('stroke-dasharray', `${Math.max(0.5, part - gap)} 100`);
      c.setAttribute('transform', `rotate(${-90 + (start + gap / 2) * 3.6} 20 20)`);
    }
    svg.append(c);
  }
  if (total > 0) {
    // The larger side's share in the middle, in that side's colour.
    const lead = share >= 50 ? 'web' : 'ios';
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', '20');
    t.setAttribute('y', '20');
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('dominant-baseline', 'central');
    t.setAttribute('class', `donut__pct donut__pct--${lead}`);
    t.setAttribute('aria-hidden', 'true');
    t.textContent = `${Math.round(lead === 'web' ? share : 100 - share)}%`;
    svg.append(t);
  }
  return svg;
}
