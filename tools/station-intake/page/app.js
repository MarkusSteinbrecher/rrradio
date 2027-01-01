// Review page: play a station, then add, postpone or skip it. Every choice is saved at once.
const TABS = [
  ['review', 'To review', (s) => !s.decision && s.check?.verdict === 'ready'],
  ['problem', 'Problems', (s) => !s.decision && s.check?.verdict !== 'ready'],
  ['add', 'Add', (s) => s.decision === 'add' && !s.addedAs],
  ['later', 'Later', (s) => s.decision === 'later'],
  ['skip', 'Skipped', (s) => s.decision === 'skip'],
  ['done', 'In catalog', (s) => !!s.addedAs],
];
const CHOICES = [['add', 'Add'], ['later', 'Later'], ['skip', 'Skip']];
const PROBLEM = { 'off-air': 'Off air when checked', 'http-only': 'HTTP only', 'no-stream': 'No stream', 'in-catalog': 'Already in the catalog' };
const MATCH = { stream: 'same stream', site: 'same site', name: 'same name' };

const $ = (id) => document.getElementById(id);
const audio = $('audio');
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (cc) => (/^[A-Z]{2}$/.test(cc) ? regions.of(cc) : cc);
const state = { stations: [], tab: 'review', q: '', country: '', shown: [], playing: '' };
let hls = null;

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...kids.flat().filter((k) => k != null && k !== ''));
  return node;
}

function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}
const PLAY = 'M7 4.5v15l12-7.5z';
const STOP = 'M6 6h12v12H6z';

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
}

async function save(station, patch) {
  const before = { decision: station.decision, note: station.note };
  Object.assign(station, patch);
  try {
    const res = await fetch(`/api/stations/${station.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    Object.assign(station, before);
    toast('Not saved. Is the server running?');
  }
}

/* Playback: one station at a time. */
function stop() {
  state.playing = '';
  hls?.destroy();
  hls = null;
  audio.removeAttribute('src');
  audio.load();
  paintPlayers();
}

function play(station) {
  const again = state.playing === station.id;
  stop();
  if (again) return;
  state.playing = station.id;
  const failed = () => {
    if (state.playing !== station.id) return;
    stop();
    toast(`${station.name} does not play here`);
  };
  const isHls = /\.m3u8?($|\?)/.test(station.stream);
  if (isHls && window.Hls?.isSupported()) {
    hls = new window.Hls();
    hls.on(window.Hls.Events.ERROR, (_event, data) => data.fatal && failed());
    hls.loadSource(station.stream);
    hls.attachMedia(audio);
  } else {
    audio.src = station.stream;
  }
  paintPlayers();
  audio.play().catch((err) => err.name !== 'AbortError' && failed());
}

function paintPlayers() {
  for (const button of document.querySelectorAll('.station__play')) {
    const on = button.dataset.id === state.playing;
    button.setAttribute('aria-pressed', on);
    button.toggleAttribute('data-loading', on && audio.readyState < 3);
    button.replaceChildren(icon(on ? STOP : PLAY));
  }
}
audio.addEventListener('playing', paintPlayers);

/* Rows */
const link = (url, text) => (/^https?:\/\//.test(url) ? el('a', { href: url, target: '_blank', rel: 'noreferrer noopener' }, text) : null);
const badge = (text, tone) => el('span', { class: 'sd-badge', 'data-tone': tone }, text);

function row(station) {
  const { check = {} } = station;
  const node = el('li', { class: 'station', 'data-decision': station.decision });
  const decide = (value) => async () => {
    await save(station, { decision: station.decision === value ? '' : value });
    node.replaceWith(row(station));
    paintPlayers();
    renderTabs();
  };
  // The same station can be in both catalog lists: one hint is enough.
  const matches = [...new Map((check?.matches ?? []).map((m) => [`${MATCH[m.why]}: ${m.name}${m.country ? `, ${m.country}` : ''}`, m.why]))]
    .map(([text, why]) => badge(text, why === 'name' ? null : 'warn'));
  const logo = station.logo
    ? el('img', { class: 'station__logo', src: station.logo, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(el('span', { class: 'station__logo' })) })
    : el('span', { class: 'station__logo' });
  node.append(
    el('button', { class: 'station__play', 'data-id': station.id, 'aria-label': `Play ${station.name}`, disabled: station.stream ? null : '', onclick: () => play(station) }, icon(PLAY)),
    logo,
    el('div', { class: 'station__text' },
      el('div', { class: 'station__head' },
        el('h2', { class: 'station__name' }, station.name),
        el('p', { class: 'station__place' }, [station.place, countryName(station.country)].filter(Boolean).join(', '))),
      station.plays ? el('p', { class: 'station__plays' }, station.plays) : null,
      el('div', { class: 'station__meta' },
        check && PROBLEM[check.verdict] ? badge(PROBLEM[check.verdict], 'warn') : null,
        matches,
        link(station.website, 'Website'),
        station.instagram ? link(`https://www.instagram.com/${encodeURIComponent(station.instagram)}/`, 'Instagram') : null,
        check?.codec ? el('span', {}, `${check.codec}${check.kbps ? ` ${check.kbps}` : ''}`) : null,
        station.stationuuid ? el('span', {}, 'On Radio Browser') : null,
        check?.title ? el('span', {}, 'Sends titles') : null,
        station.logo ? null : el('span', {}, 'No logo'),
        station.addedAs ? el('span', {}, station.addedAs) : null),
      el('input', { class: 'station__note', type: 'text', placeholder: 'Note', 'aria-label': `Note on ${station.name}`, value: station.note, onchange: (e) => save(station, { note: e.target.value }) })),
    el('div', { class: 'station__decide', role: 'group', 'aria-label': `Decision on ${station.name}` },
      station.addedAs ? null : CHOICES.map(([value, label]) => el('button', { 'data-size': 'sm', 'data-value': value, 'aria-pressed': station.decision === value, onclick: decide(value) }, label))),
  );
  return node;
}

function renderTabs() {
  $('tabs').replaceChildren(...TABS.map(([id, label, test]) => el('button', {
    class: 'sd-tab', role: 'tab', 'aria-selected': state.tab === id,
    onclick: () => { state.tab = id; render(); },
  }, `${label} ${state.stations.filter(test).length}`)));
  $('summary').textContent = `${state.stations.filter((s) => s.decision).length} of ${state.stations.length} decided`;
}

/** Rows keep their place after a choice; the list is only rebuilt here. */
function render() {
  const test = TABS.find(([id]) => id === state.tab)[2];
  const q = state.q.toLowerCase();
  const list = state.stations.filter((s) => test(s)
    && (!state.country || s.country === state.country)
    && (!q || [s.name, s.place, countryName(s.country), s.plays, ...(s.tags ?? [])].join(' ').toLowerCase().includes(q)));
  renderTabs();
  $('list').replaceChildren(...list.map(row));
  $('empty').hidden = list.length > 0;
  $('empty').textContent = q || state.country ? 'No stations match.' : 'Nothing here.';
  paintPlayers();
}

async function start() {
  const res = await fetch('/api/stations');
  state.stations = (await res.json()).stations;
  const countries = [...new Set(state.stations.map((s) => s.country).filter(Boolean))].sort((a, b) => countryName(a).localeCompare(countryName(b)));
  $('country').append(el('option', { value: '' }, 'All countries'), ...countries.map((c) => el('option', { value: c }, countryName(c))));
  $('search').addEventListener('input', (e) => { state.q = e.target.value.trim(); render(); });
  $('country').addEventListener('change', (e) => { state.country = e.target.value; render(); });
  render();
}
start().catch(() => toast('Could not load the list.'));
