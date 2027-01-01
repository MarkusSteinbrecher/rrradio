/**
 * Check one station: is it in the catalog, where is its stream, does the
 * stream carry sound, does Radio Browser know it, which logo does its site
 * offer. Everything read from a website is data and is only ever compared,
 * fetched as a URL or shown as text.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickServer } from '../rb-client.mjs';
import { buildIndex, domainOf, findMatches, ownDomain, streamKey, verdict } from './match.mjs';
import { HOME, ROOT } from './store.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const PLAYER = /airtime\.pro|radiocult\.fm|radio\.co\/|radiojar\.com|\/listen\/|\.(mp3|aac|ogg|opus|m3u8?)([?#]|$)|live365|streamtheworld|radioking\.com\/radio|icecast|shoutcast|\/stream|streamguys|securenet|zeno\.fm|creek\.org|stream\.|streamer/i;
const NOT_STREAM = /\.(m?js|css|png|jpe?g|svg|webp|gif|woff2?|json|xml|html?)([?#]|$)|googleapis|facebook\.com|instagram|spotify|youtube|apple\.com|soundcloud\.com|mixcloud\.com|w3\.org|twitch|schema\.org|github\.com|podcast|wp-content\/uploads|sentry|radio\.garden/i;

/** Published, larger app list, and the unpublished rows in the YAML. */
export function loadCatalog() {
  const all = new Map();
  for (const file of [join(ROOT, 'public/stations.json'), join(HOME, 'public/stations-ios-local.json')]) {
    if (!existsSync(file)) continue;
    for (const s of JSON.parse(readFileSync(file, 'utf8')).stations) if (!all.has(s.id)) all.set(s.id, s);
  }
  // Four flat fields from 500k lines: a full YAML parse takes far longer.
  let row = null;
  const clean = (v) => v.trim().replace(/^(["'])(.*)\1$/, '$2');
  for (const line of readFileSync(join(ROOT, 'data/stations.yaml'), 'utf8').split('\n')) {
    const id = /^- id: (.+)$/.exec(line);
    if (id) {
      row = { id: clean(id[1]), name: '', streamUrl: '', homepage: '', country: '' };
      if (all.has(row.id)) row = null;
      else all.set(row.id, row);
      continue;
    }
    const field = row && /^ {2}(name|streamUrl|homepage|country): (.+)$/.exec(line);
    if (field) row[field[1]] = clean(field[2]);
  }
  return buildIndex(all.values());
}

async function getText(url, { max = 2_500_000, timeout = 12_000 } = {}) {
  const res = await fetch(url, { headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(timeout) });
  const type = res.headers.get('content-type') ?? '';
  // A "listen" page can be the endless stream itself: never read audio here.
  if (!res.ok || /^(audio|video|image)|ogg|octet-stream/i.test(type)) {
    await res.body?.cancel();
    return { url: res.url, text: '', ok: res.ok, status: res.status };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > max) break;
  }
  return { url: res.url, text: Buffer.concat(chunks).toString('utf8'), ok: true, status: res.status };
}

/** Player pages and embeds → the stream behind them. */
export function streamFromUrl(raw) {
  const u = raw.replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/[.;,]+$/, '');
  let m;
  if ((m = /https?:\/\/([\w-]+)\.(?:out\.)?airtime\.pro/.exec(u))) return /\.out\./.test(u) ? u.split('?')[0] : `https://${m[1]}.out.airtime.pro/${m[1]}_a`;
  if ((m = /app\.radiocult\.fm\/embed\/[^/]+\/([\w-]+)/.exec(u))) return `https://${m[1]}.radiocult.fm/stream`;
  if ((m = /\/\/([\w-]+)\.radiocult\.fm/.exec(u))) return ['app', 'www', 'api', 'embed', 'cdn'].includes(m[1]) ? '' : `https://${m[1]}.radiocult.fm/stream`;
  if ((m = /radio\.co\/(?:embed\/|stations\/|player\/)?(s[0-9a-f]{9})/.exec(u))) return `https://streams.radio.co/${m[1]}/listen`;
  if ((m = /radiojar\.com\/(?:api\/stations\/)?([a-z0-9]{12,16})/.exec(u))) return `https://stream.radiojar.com/${m[1]}`;
  return u;
}

export function streamCandidates(text) {
  const urls = text.match(/https?:(?:\\?\/){2}[^\s"'<>)`,]+/g) ?? [];
  const out = new Set();
  for (const raw of urls) {
    if (raw.length > 250 || raw.includes('${') || NOT_STREAM.test(raw.replace(/\\\//g, '/'))) continue;
    if (!PLAYER.test(raw.replace(/\\\//g, '/'))) continue;
    const u = streamFromUrl(raw);
    if (!URL.canParse(u)) continue;
    if (u.startsWith('http:')) out.add(u.replace('http:', 'https:'));
    out.add(u);
  }
  return [...out].slice(0, 14);
}

const abs = (href, base) => (URL.canParse(href, base) ? new URL(href, base).href : '');
const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)`, 'i').exec(tag)?.[1]?.replace(/&amp;/g, '&') ?? '';

/** The site's own app icon is square and meant as its mark; og:image is not. */
function findLogo(html, base) {
  const icons = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map(([tag]) => ({ rel: attr(tag, 'rel').toLowerCase(), size: parseInt(attr(tag, 'sizes'), 10) || 0, url: abs(attr(tag, 'href'), base) }))
    .filter((i) => i.url.startsWith('https://') && /icon/.test(i.rel) && !/mask/.test(i.rel));
  const score = (i) => (i.rel.includes('apple') ? 180 : 0) + i.size;
  const best = icons.sort((a, b) => score(b) - score(a))[0];
  return best && score(best) >= 120 ? best.url : '';
}

async function scanSite(site) {
  const page = await getText(site);
  const own = domainOf(page.url);
  const pick = (re, n, ok) => [...new Set([...page.text.matchAll(re)].map((m) => abs(m[1].replace(/&amp;/g, '&'), page.url)).filter((u) => u && ok(u)))].slice(0, n);
  const more = [
    ...pick(/<(?:script|link)[^>]+(?:src|href)=["']([^"']+\.m?js[^"']*)/gi, 14, (u) => domainOf(u) === own || u.includes('cdn')),
    ...pick(/<iframe[^>]+src=["']([^"']+)/gi, 3, (u) => !/youtube|instagram|facebook|spotify|soundcloud|mixcloud/.test(u)),
    ...pick(/<a[^>]+href=["']([^"'#]*(?:listen|live|player|escuch|ecout)[^"'#]*)/gi, 3, (u) => domainOf(u) === own),
  ];
  const texts = await Promise.all(more.map((u) => getText(u, { timeout: 8000 }).then((r) => r.text, () => '')));
  return { status: page.status, logo: findLogo(page.text, page.url), streams: streamCandidates([page.text, ...more, ...texts].join('\n')) };
}

async function radioBrowser(station) {
  try {
    const server = await pickServer();
    const url = `${server.startsWith('http') ? server : `https://${server}`}/json/stations/search?limit=15&name=${encodeURIComponent(station.name)}`;
    const res = await fetch(url, { headers: { 'user-agent': 'rrradio-build/1.0 (+https://rrradio.org)' }, signal: AbortSignal.timeout(15_000) });
    const rows = await res.json();
    const own = ownDomain(station.website);
    // Same name elsewhere is often another station: the site or stream must agree.
    return rows.find((r) => own && ownDomain(r.homepage) === own)
      ?? rows.find((r) => station.stream && streamKey(r.url_resolved || r.url) === streamKey(station.stream))
      ?? null;
  } catch {
    return null;
  }
}

/** Decode a few seconds and measure them. */
export function listen(url, seconds = 8) {
  return new Promise((done) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-user_agent', BROWSER_UA, '-t', String(seconds), '-i', url, '-af', 'volumedetect', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 35_000);
    p.stderr.on('data', (b) => { log = (log + b).slice(-20_000); });
    p.on('error', () => { clearTimeout(timer); done(null); });
    p.on('close', () => {
      clearTimeout(timer);
      const volume = /mean_volume: (-?[\d.]+|-inf)/.exec(log)?.[1];
      // A file with an end is a recording, not a station.
      const duration = /Duration: (\d\d:\d\d:\d\d)/.exec(log)?.[1];
      if (volume == null || duration) return done(null);
      const codec = /Audio: (\w+)/.exec(log)?.[1] ?? '';
      const title = [...log.matchAll(/StreamTitle\s*: (.*)/g)].at(-1)?.[1]?.trim() ?? '';
      const kbps = Number(/Audio: (?:mp3|aac|vorbis|opus)[^\n]*?(\d+) kb\/s/.exec(log)?.[1]) || 0;
      return done({ loudness: volume === '-inf' ? -91 : Number(volume), codec: { vorbis: 'OGG', opus: 'OPUS' }[codec] ?? codec.toUpperCase(), kbps, title: title.slice(0, 120) });
    });
  });
}

/** Returns the fields to store; the decision is never touched. */
export async function checkStation(station, index) {
  const site = station.website ? await scanSite(station.website).catch((e) => ({ status: 0, logo: '', streams: [], error: String(e.cause?.code ?? e.message) })) : { status: 0, logo: '', streams: [] };
  const rb = await radioBrowser(station);
  const rbUrl = rb ? rb.url_resolved || rb.url : '';
  const tries = [
    ...(station.stream ? [[station.stream, station.streamFrom || 'site']] : []),
    ...site.streams.map((u) => [u, 'site']),
    ...(rbUrl.startsWith('http:') ? [[rbUrl.replace('http:', 'https:'), 'radio-browser']] : []),
    ...(rbUrl ? [[rbUrl, 'radio-browser']] : []),
  ];
  let hit = null;
  for (let i = 0; i < tries.length && !hit; i += 3) {
    const batch = await Promise.all(tries.slice(i, i + 3).map(async ([url, from]) => ({ url, from, sound: await listen(url) })));
    hit = batch.find((t) => t.sound);
  }
  // Slow starters: give the known address a second chance.
  if (!hit && station.stream) hit = [{ url: station.stream, from: station.streamFrom, sound: await listen(station.stream) }].find((t) => t.sound);
  const { url: stream = '', from = '', sound = null } = hit ?? {};
  const matches = findMatches(index, { ...station, stream });
  return {
    // Keep a known address on a failed run: an outage is not a correction.
    stream: stream || station.stream,
    streamFrom: from || station.streamFrom,
    logo: site.logo || station.logo || (rb?.favicon?.startsWith('https://') ? rb.favicon : ''),
    logoFrom: site.logo ? 'site' : station.logoFrom || (rb?.favicon?.startsWith('https://') ? 'radio-browser' : ''),
    stationuuid: rb?.stationuuid ?? '',
    check: {
      at: new Date().toISOString(),
      verdict: verdict({ matches, stream, loudness: sound?.loudness, title: sound?.title }),
      ...(sound ?? {}),
      site: site.error ?? site.status,
      matches,
    },
  };
}
