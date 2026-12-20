/**
 * Station contact tests: ingest, validation, rate limit, the admin
 * list and "handled" endpoints, retention. D1 is the in-memory FakeD1;
 * GoatCounter is a `globalThis.fetch` stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import type { Env } from './index';
import { CONTACT_RETENTION_DAYS, HANDLED_RETENTION_DAYS, MESSAGE_MAX, cleanUrl, purgeExpiredContacts } from './contact';
import { FakeD1 } from './test-d1';

let db: FakeD1;
let env: Env;

beforeEach(() => {
  db = new FakeD1();
  env = {
    GOATCOUNTER_SITE: 'test.goatcounter.com',
    GOATCOUNTER_TOKEN: 'gc-token',
    ADMIN_TOKEN: 'admin-token',
    ALLOWED_ORIGIN: 'https://rrradio.org',
    DB: db.asD1(),
  };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`https://worker.test${path}`, init), env);
}

function send(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return call('/api/public/station-contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const admin = { Authorization: 'Bearer admin-token' };

describe('station contact ingest (POST /api/public/station-contact)', () => {
  it('stores a message with its optional fields', async () => {
    const res = await send({
      stationId: 'ch-radio-x',
      stationName: 'Radio X',
      message: 'Our stream moved.\n\nNew logo attached.',
      contact: 'office@radiox.example',
      logoUrl: 'https://radiox.example/logo.svg',
      titlesUrl: 'https://radiox.example/now.json',
      programUrl: 'not a url',
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(db.contacts).toHaveLength(1);
    expect(db.contacts[0]).toMatchObject({
      station_id: 'ch-radio-x',
      station_name: 'Radio X',
      message: 'Our stream moved.\n\nNew logo attached.',
      contact: 'office@radiox.example',
      logo_url: 'https://radiox.example/logo.svg',
      titles_url: 'https://radiox.example/now.json',
      program_url: '',
      status: 'new',
    });
  });

  it('accepts a link alone and caps a long message', async () => {
    expect((await send({ stationId: 'a', logoUrl: 'https://a.example/l.png' })).status).toBe(202);
    expect((await send({ stationId: 'a', message: 'x'.repeat(MESSAGE_MAX + 50) })).status).toBe(202);
    expect(db.contacts[1].message).toHaveLength(MESSAGE_MAX);
  });

  it('rejects a request with nothing in it, no station, bad json, or too much', async () => {
    expect((await send({ stationId: 'a' })).status).toBe(400);
    expect((await send({ stationId: 'a', message: '   ', logoUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await send({ message: 'hello' })).status).toBe(400);
    expect((await send('{not json')).status).toBe(400);
    expect((await send({ stationId: 'a', message: 'x'.repeat(9000) })).status).toBe(413);
    expect(db.contacts).toHaveLength(0);
  });

  it('is POST only and open to any origin', async () => {
    const get = await call('/api/public/station-contact');
    expect(get.status).toBe(405);
    const res = await send({ stationId: 'a', message: 'hi' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('sends the station to analytics, never what the sender typed', async () => {
    await send({ stationId: 'a', stationName: 'Alpha', message: 'secret words', contact: 'me@a.example' });
    const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const sent = JSON.stringify(calls.map((c) => [String(c[0]), (c[1] as RequestInit | undefined)?.body]));
    expect(sent).toContain('station-contact: Alpha');
    expect(sent).not.toContain('secret words');
    expect(sent).not.toContain('me@a.example');
  });

  it('still answers 202 when analytics fails, and 502 when the row is not stored', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })));
    expect((await send({ stationId: 'a', message: 'hi' })).status).toBe(202);
    db.failInserts = true;
    expect((await send({ stationId: 'a', message: 'hi' })).status).toBe(502);
  });

  it('limits one address to a few messages a day', async () => {
    const ip = { 'CF-Connecting-IP': '203.0.113.9' };
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await send({ stationId: 'a', message: `m${i}` }, ip)).status);
    expect(codes.filter((c) => c === 202)).toHaveLength(8);
    expect(codes.slice(8)).toEqual([429, 429]);
  });
});

describe('cleanUrl', () => {
  it('keeps http(s) addresses and drops the rest', () => {
    expect(cleanUrl(' https://a.example/x ')).toBe('https://a.example/x');
    expect(cleanUrl('http://a.example')).toBe('http://a.example/');
    expect(cleanUrl('ftp://a.example')).toBe('');
    expect(cleanUrl('data:text/html,x')).toBe('');
    expect(cleanUrl(42)).toBe('');
  });
});

describe('maintainer endpoints', () => {
  it('lists messages only with the admin token', async () => {
    await send({ stationId: 'a', message: 'one' });
    await send({ stationId: 'b', message: 'two' });
    expect((await call('/api/station-contacts')).status).toBe(401);
    const res = await call('/api/station-contacts?status=new', { headers: admin });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { contacts: Array<{ station_id: string }> };
    expect(body.contacts.map((c) => c.station_id).sort()).toEqual(['a', 'b']);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('marks messages handled once', async () => {
    await send({ stationId: 'a', message: 'one' });
    const id = db.contacts[0].id;
    const post = (body: unknown, headers: Record<string, string> = admin) =>
      call('/api/admin/station-contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    expect((await post({ ids: [id] }, {})).status).toBe(401);
    expect((await post({ ids: ['nope'] })).status).toBe(400);
    expect(await (await post({ ids: [id] })).json()).toEqual({ ok: true, handled: 1 });
    expect(await (await post({ ids: [id] })).json()).toEqual({ ok: true, handled: 0 });
    const left = (await (await call('/api/station-contacts?status=new', { headers: admin })).json()) as {
      contacts: unknown[];
    };
    expect(left.contacts).toHaveLength(0);
  });
});

describe('retention', () => {
  it('deletes handled messages after 90 days and any message after a year', async () => {
    const now = Date.parse('2027-06-01T00:00:00Z');
    const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const row = (id: string, created: number, handled: number | null) => ({
      id,
      station_id: 's',
      station_name: 'S',
      message: 'm',
      contact: '',
      logo_url: '',
      titles_url: '',
      program_url: '',
      status: handled === null ? 'new' : 'handled',
      created_at: ago(created),
      handled_at: handled === null ? null : ago(handled),
    });
    db.contacts = [
      row('keep-new', 30, null),
      row('keep-handled', 100, HANDLED_RETENTION_DAYS - 1),
      row('drop-handled', 120, HANDLED_RETENTION_DAYS + 1),
      row('drop-old', CONTACT_RETENTION_DAYS + 1, null),
    ];
    expect(await purgeExpiredContacts(env, now)).toEqual({ handled: 1, old: 1 });
    expect(db.contacts.map((r) => r.id)).toEqual(['keep-new', 'keep-handled']);
  });
});
