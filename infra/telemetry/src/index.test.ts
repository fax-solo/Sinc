import { beforeEach, expect, it } from 'vitest';
import { LOCKOUT_MS, MAX_FAILURES, hasSession, signIn } from './adminSession';
import type { D1Database, D1PreparedStatement } from './d1';
import worker from './index';

const HOST = 'https://sinc-telemetry.example.workers.dev';
const TOKEN = 'a-long-random-token';

/** Holds the admin_attempts table; every other query answers with nothing. */
class FakeDb implements D1Database {
  attempts = new Map<string, { failures: number; since: number }>();
  prepare(query: string): D1PreparedStatement {
    let args: unknown[] = [];
    const statement: D1PreparedStatement = {
      bind: (...values) => {
        args = values;
        return statement;
      },
      run: async () => {
        if (query.startsWith('DELETE FROM admin_attempts')) this.attempts.delete(String(args[0]));
      },
      all: async () => ({ results: [] }),
      first: async <T>() => {
        if (!query.includes('admin_attempts')) return null;
        const row = this.attempts.get(String(args[0]));
        if (query.startsWith('SELECT')) {
          return (row && row.since > Number(args[1]) ? row : null) as T | null;
        }
        const recent = row && row.since > Number(args[2]);
        const next = { failures: recent ? row.failures + 1 : 1, since: Number(args[1]) };
        this.attempts.set(String(args[0]), next);
        return next as T;
      },
    };
    return statement;
  }
  async batch() {}
}

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
});

const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
  worker.fetch(
    new Request(HOST + path, {
      method,
      headers: { 'cf-connecting-ip': '1.2.3.4', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { DB: db, ADMIN_TOKEN: TOKEN }
  );
const login = (token: string, ip = '1.2.3.4') =>
  call('POST', '/admin/login', { origin: HOST, 'cf-connecting-ip': ip }, { token });

it('signs in with a cookie scripts cannot read, and only that opens the data', async () => {
  expect((await call('GET', '/admin/installs')).status).toBe(401);
  expect((await call('GET', '/admin/installs', { authorization: `Bearer ${TOKEN}` })).status).toBe(
    401
  );
  const response = await login(TOKEN);
  const cookie = response.headers.get('set-cookie') ?? '';
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(cookie).toContain(part);
  expect(cookie).not.toContain(TOKEN);
  const session = { cookie: cookie.split(';')[0] };
  expect((await call('GET', '/admin/installs', session)).status).toBe(200);
  const forged = { cookie: session.cookie.replace(/.$/, (c) => (c === '0' ? '1' : '0')) };
  expect((await call('GET', '/admin/installs', forged)).status).toBe(401);
});

it('ends sessions after a week or when the token changes', async () => {
  const result = await signIn(new Request(HOST), db, TOKEN, TOKEN, 1_800_000_000_000);
  const headers = { cookie: result.ok ? result.cookie.split(';')[0] : '' };
  const request = new Request(HOST, { headers });
  const week = 7 * 24 * 60 * 60 * 1000;
  expect(await hasSession(request, TOKEN, undefined, 1_800_000_000_000 + week - 1)).toBe(true);
  expect(await hasSession(request, TOKEN, undefined, 1_800_000_000_000 + week)).toBe(false);
  expect(await hasSession(request, 'new-token', undefined, 1_800_000_000_000)).toBe(false);
  expect(await hasSession(request, undefined, undefined, 1_800_000_000_000)).toBe(false);
});

it('locks out an address that keeps guessing, even with the right token', async () => {
  for (let index = 0; index < MAX_FAILURES; index += 1) {
    expect((await login(`guess-${index}`)).status).toBe(401);
  }
  expect((await login(TOKEN)).status).toBe(429);
  expect((await login(TOKEN, '5.6.7.8')).status).toBe(200);
  const later = Date.now() + LOCKOUT_MS + 1000;
  const request = new Request(HOST, { headers: { 'cf-connecting-ip': '1.2.3.4' } });
  expect((await signIn(request, db, TOKEN, TOKEN, later)).ok).toBe(true);
});

it('refuses actions from other sites', async () => {
  const cookie = ((await login(TOKEN)).headers.get('set-cookie') ?? '').split(';')[0];
  const body = { installId: 'sinc-12345678', blocked: true };
  expect(
    (await call('POST', '/admin/block', { cookie, origin: 'https://evil.test' }, body)).status
  ).toBe(403);
  expect((await call('POST', '/admin/block', { cookie, origin: HOST }, body)).status).toBe(200);
});

it('serves the page with a fresh nonce', async () => {
  const response = await call('GET', '/admin');
  const nonce = /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];
  const html = await response.text();
  expect(html).toContain(`<script nonce="${nonce}">`);
  expect(html).not.toContain('__NONCE__');
});
