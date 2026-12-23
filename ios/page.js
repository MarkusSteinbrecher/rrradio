// The live dial on /ios. Stations sit on a 24-hour tape at their current local
// time; turning the dial tunes to one, and play streams it from the broadcaster.
// The list is ios/dial-stations.json, joined with the catalog when the page is
// built (tools/lib/dial-stations.mjs).
import DIAL from 'virtual:dial-stations';

const LOGOS = import.meta.glob('./dial-logos/*', { eager: true, query: '?url', import: 'default' });
const STATIONS = DIAL.map((s) => ({ ...s, logo: LOGOS[`./dial-logos/${s.logo}`] }));

const $ = (s) => document.querySelector(s);
const all = (s) => [...document.querySelectorAll(s)];
const dial = $('#dial'), tape = $('#tape'), play = $('#play'), line = $('#line');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const mod = (a, n) => ((a % n) + n) % n;

const now = $('#now');
const fmts = new Map(STATIONS.map((s) => [s.tz, new Intl.DateTimeFormat('en-GB', { timeZone: s.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })]));
const localTime = (s) => fmts.get(s.tz).format(new Date());
const hours = (s) => { const [h, m] = localTime(s).split(':'); return +h + m / 60; };

// ── tape ─────────────────────────────────────────────────
const MIN_GAP = 0.8; // hours; keeps two city names apart
let px = 120, order = [], pos = 0, current;

// Daylight on the glass: night, dawn, noon, dusk, night.
const SKY = [[0, 20, 20, 17], [5, 32, 31, 24], [7, 150, 138, 62], [10, 232, 230, 150], [15, 238, 236, 170], [18, 150, 128, 58], [20.5, 40, 38, 28], [24, 20, 20, 17]];
const sky = (h) => {
  const i = Math.max(1, SKY.findIndex((k) => k[0] >= h));
  const a = SKY[i - 1], b = SKY[i], t = (h - a[0]) / (b[0] - a[0]);
  return [1, 2, 3].map((c) => Math.round(a[c] + (b[c] - a[c]) * t));
};
const inkAt = (h) => { const [r, g, b] = sky(h); return 0.3 * r + 0.59 * g + 0.11 * b > 105 ? '#0e0e0d' : '#f4f4f2'; };

function place() {
  order = STATIONS.map((s) => ({ s, at: hours(s) })).sort((a, b) => a.at - b.at);
  for (let i = 1; i < order.length; i++) order[i].at = Math.max(order[i].at, order[i - 1].at + MIN_GAP);
}

function build() {
  px = innerWidth < 600 ? 92 : 124;
  place();
  const W = 24 * px, copies = Math.ceil(innerWidth / W) + 2;
  tape.replaceChildren();
  tape.style.width = `${W * copies}px`;
  const glass = document.createElement('div');
  glass.className = 'glass';
  glass.style.cssText = `width:${W * copies}px;background:linear-gradient(90deg,${SKY.map(([h, ...c]) => `rgb(${c}) ${(h / 24) * 100}%`)}) 0 0/${W}px 100% repeat-x`;
  tape.append(glass);
  for (let c = 0; c < copies; c++) {
    for (let q = 0; q < 96; q++) {
      const t = document.createElement('i');
      t.className = q % 4 ? 'tick' : 'tick h';
      t.style.cssText = `left:${c * W + (q / 4) * px}px;background:${inkAt(q / 4)}`;
      if (q % 4 === 0) {
        const n = document.createElement('span');
        n.textContent = String(q / 4).padStart(2, '0');
        n.style.color = inkAt(q / 4);
        t.append(n);
      }
      tape.append(t);
    }
    for (const o of order) {
      const b = document.createElement('span');
      b.className = 'city';
      b.dataset.id = o.s.id;
      b.textContent = o.s.city;
      b.style.left = `${c * W + o.at * px}px`;
      tape.append(b);
    }
  }
  mark();
  draw();
}

function draw() {
  const W = 24 * px, lead = Math.ceil(innerWidth / 2 / W) * W;
  tape.style.transform = `translate3d(${innerWidth / 2 - lead - mod(pos, 24) * px}px,0,0)`;
}

let raf = 0;
function glide(to) {
  cancelAnimationFrame(raf);
  let d = mod(to - pos, 24); if (d > 12) d -= 24;
  const from = pos, t0 = performance.now(), ms = calm.matches ? 0 : Math.min(700, 260 + Math.abs(d) * 60);
  const run = (now) => {
    const t = ms ? Math.min(1, (now - t0) / ms) : 1;
    pos = from + d * (1 - (1 - t) ** 3);
    draw();
    if (t < 1) raf = requestAnimationFrame(run); else pos = mod(pos, 24);
  };
  raf = requestAnimationFrame(run);
}

const slot = () => order.findIndex((o) => o.s === current);
const nearest = (at) => order.reduce((best, o) => {
  const d = Math.min(mod(o.at - at, 24), mod(at - o.at, 24));
  return d < best.d ? { o, d } : best;
}, { d: 99 }).o;

// ── sound ────────────────────────────────────────────────
let audio, wanted = false, state = 'idle', timer = 0, ctx, hiss;
function static_(on) { // quiet noise between stations, only once the visitor has pressed play
  if (!ctx) {
    ctx = new AudioContext();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(), band = ctx.createBiquadFilter();
    src.buffer = buf; src.loop = true; band.type = 'bandpass'; band.frequency.value = 1800; band.Q.value = 0.5;
    hiss = ctx.createGain(); hiss.gain.value = 0;
    src.connect(band).connect(hiss).connect(ctx.destination); src.start();
  }
  ctx.resume();
  hiss.gain.setTargetAtTime(on ? 0.035 : 0, ctx.currentTime, 0.12);
}
// One element for every station: iOS lets it change station without a new tap
// once the first play came from one.
let turn = 0, retried = false;
function silence() {
  turn++;
  clearTimeout(timer);
  if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
}
function start(retry = false) {
  silence();
  wanted = true;
  retried = retry;
  audio ??= new Audio();
  const run = turn;
  let played = false;
  const live = (fn) => () => { if (run === turn) fn(); };
  const fail = live(() => {
    if (played && !retried) { start(true); return; } // a stream that dropped gets one new try
    silence();
    wanted = false;
    static_(false);
    set('failed');
  });
  const wait = () => { clearTimeout(timer); timer = setTimeout(fail, 12000); };
  audio.onplaying = live(() => { played = true; clearTimeout(timer); static_(false); set('playing'); });
  audio.onwaiting = live(() => { if (played) { wait(); set('connecting'); } });
  audio.onerror = audio.onended = fail;
  // Paused from outside: the lock screen, a call, another app.
  audio.onpause = live(() => { if (played) stop(); });
  audio.src = current.stream;
  wait();
  static_(true);
  set('connecting');
  audio.play().catch((err) => { if (err.name === 'NotAllowedError') fail(); });
}
function stop() { silence(); wanted = false; if (ctx) static_(false); set('idle'); }

// ── view ─────────────────────────────────────────────────
function set(next) { state = next; view(); }
function mark() { all('.city').forEach((c) => c.classList.toggle('on', c.dataset.id === current?.id)); }
function view() {
  const s = current, t = localTime(s);
  all('[data-clock]').forEach((e) => { e.textContent = t; });
  all('[data-name]').forEach((e) => { e.textContent = s.name; });
  all('[data-logo]').forEach((e) => { if (e.getAttribute('src') !== s.logo) e.src = s.logo; e.style.background = s.darkPlate ? '#0e0e0d' : ''; });
  const lines = [`It’s ${t}`, ` in ${s.city}.`, ` ${s.name} ${state === 'failed' ? 'isn’t answering.' : 'is on.'}`];
  if (now.textContent !== lines.join('')) {
    now.replaceChildren(...lines.map((x) => Object.assign(document.createElement('span'), { textContent: x })));
  }
  $('[data-kind]').textContent = s.kind;
  $('[data-city]').textContent = s.city;
  $('[data-state]').textContent = state === 'connecting' ? 'Connecting' : 'Live';
  line.textContent = { idle: s.kind, playing: 'Playing', connecting: 'Connecting', failed: 'No answer. Try the next one.' }[state];
  play.toggleAttribute('data-on', wanted);
  play.setAttribute('aria-label', wanted ? `Pause ${s.name}` : `Play ${s.name}`);
  dial.setAttribute('aria-valuenow', slot() + 1);
  dial.setAttribute('aria-valuetext', `${s.name}, ${s.city}, ${t}`);
}
function tune(s) {
  const changed = s !== current;
  current = s;
  glide(order[slot()].at);
  if (!changed) { if (wanted && state === 'playing') static_(false); return; }
  mark();
  if (wanted) start(); else set('idle');
}
const step = (n) => tune(order[mod(slot() + n, order.length)].s);

play.onclick = () => { if (wanted) stop(); else start(); };
$('#prev').onclick = () => step(-1);
$('#next').onclick = () => step(1);
dial.onkeydown = (e) => {
  const n = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
  if (n) { e.preventDefault(); step(n); }
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); play.click(); }
};
let grab = null;
dial.onpointerdown = (e) => { cancelAnimationFrame(raf); grab = { x: e.clientX, pos, moved: false }; dial.setPointerCapture(e.pointerId); };
dial.onpointermove = (e) => {
  if (!grab) return;
  if (Math.abs(e.clientX - grab.x) > 5) grab.moved = true;
  if (!grab.moved) return;
  pos = grab.pos - (e.clientX - grab.x) / px;
  if (wanted && ctx) static_(true);
  draw();
};
dial.onpointerup = (e) => {
  if (!grab) return;
  const at = grab.moved ? pos : pos + (e.clientX - innerWidth / 2) / px;
  grab = null;
  tune(nearest(mod(at, 24)).s);
};
dial.onpointercancel = () => { if (grab) { grab = null; tune(current); } };

dial.setAttribute('aria-valuemax', STATIONS.length);
place();
current = nearest(7.5).s; // open where it is morning
pos = order[slot()].at;
build();
view();
let width = innerWidth;
addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; build(); } });
setInterval(() => { if (!grab) { build(); pos = order[slot()].at; draw(); view(); } }, 30000);
