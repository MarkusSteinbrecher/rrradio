/** The review page. Local only: listens on this machine, writes the intake list. */
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECISIONS, patchStation, readStore, ROOT } from './store.mjs';

const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'page');
const VENDOR = join(ROOT, 'public/vendor');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
};
const MAX_BODY = 20_000;

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function sendFile(res, root, rel) {
  const file = normalize(join(root, rel));
  if (!file.startsWith(root + sep) || !existsSync(file)) return send(res, 404, { error: 'not found' });
  return send(res, 200, readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream');
}

/** Only the decision and the note can be changed from the page. */
export function cleanPatch(body) {
  const patch = {};
  if (DECISIONS.includes(body?.decision)) Object.assign(patch, { decision: body.decision, decidedAt: body.decision ? new Date().toISOString() : '' });
  if (typeof body?.note === 'string') patch.note = body.note.slice(0, 1000);
  return patch;
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > MAX_BODY) throw new Error('too large');
  }
  return JSON.parse(text);
}

export function serve(port) {
  createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const station = /^\/api\/stations\/([a-z0-9-]+)$/.exec(path);
      if (station && req.method === 'PUT') {
        const saved = patchStation(station[1], cleanPatch(await readBody(req)));
        return saved ? send(res, 200, saved) : send(res, 404, { error: 'unknown station' });
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
      if (path === '/api/stations') return send(res, 200, readStore());
      if (path === '/hls.js') return sendFile(res, join(ROOT, 'node_modules/hls.js/dist'), 'hls.min.js');
      if (path.startsWith('/vendor/')) return sendFile(res, VENDOR, path.slice('/vendor/'.length));
      return sendFile(res, PAGE, path === '/' ? 'index.html' : path.slice(1));
    } catch (err) {
      return send(res, 400, { error: String(err.message ?? err) });
    }
  }).listen(port, '127.0.0.1', () => console.log(`station intake on http://127.0.0.1:${port}`));
}
