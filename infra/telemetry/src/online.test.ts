import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from './d1';
import worker from './index';

const HOST = 'https://sinc-telemetry.example.workers.dev';
const TOKEN = 'a-long-random-token';

interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...values: unknown[]): unknown;
    all(...values: unknown[]): unknown[];
    get(...values: unknown[]): unknown;
  };
}

/** SQLite ships with newer Node versions only; older ones skip this test. */
function open(schema: string): Sqlite | null {
  try {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
      DatabaseSync: new (path: string) => Sqlite;
    };
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(fileURLToPath(new URL(schema, import.meta.url).href), 'utf8'));
    return db;
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_UNKNOWN_BUILTIN_MODULE') return null;
    throw error;
  }
}

function d1(sqlite: Sqlite): D1Database {
  return {
    prepare(query) {
      let args: unknown[] = [];
      const statement: D1PreparedStatement = {
        bind: (...values) => {
          args = values;
          return statement;
        },
        run: async () => sqlite.prepare(query).run(...args),
        all: async <T>() => ({ results: sqlite.prepare(query).all(...args) as T[] }),
        first: async <T>() => (sqlite.prepare(query).get(...args) as T | undefined) ?? null,
      };
      return statement;
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
    },
  };
}

const installs = open('../schema.sql');
const online = open('../../links/schema.sql');

const hashOf = (value: string) => createHash('sha256').update(value).digest('hex');

it.skipIf(!installs || !online)('manages accounts and shared playlists', async () => {
  if (!installs || !online) return;
  const env = { DB: d1(installs), ONLINE: d1(online), ADMIN_TOKEN: TOKEN };
  installs.exec(
    `INSERT INTO installs (install_id, username, first_seen, last_seen, blocked)
     VALUES ('install-1', 'spam', 1, 1, 0), ('install-2', 'nice', 1, 1, 0)`
  );
  online.exec(`
    INSERT INTO accounts (id, username, username_key, salt, verifier, recovery_hash, email, created_at, last_seen)
    VALUES ('a1', 'Spam', 'spam', 'salt', 'secret-hash', 'r', 'me@mail.test', 1, 2);
    INSERT INTO sessions VALUES ('t', 'a1', 'install-1', 1, 1);
    INSERT INTO docs VALUES ('a1', 'playlist:x', 1, '{"private":1}', 13, 1), ('a1', 'playlist:y', 2, NULL, 0, 1);
    INSERT INTO links VALUES ('L1', 'k', 'a1', 'install-1', 'Bad name', 3, '{}', 1, 1), ('L2', 'k', NULL, NULL, 'Fine', 1, '{}', 1, 2);
  `);
  const call = (method: string, path: string, cookie = '', body?: unknown) =>
    worker.fetch(
      new Request(HOST + path, {
        method,
        headers: { origin: HOST, cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );
  expect((await call('GET', '/admin/online')).status).toBe(401);
  expect((await call('POST', '/admin/account/delete', '', { id: 'a1' })).status).toBe(401);
  const signIn = await call('POST', '/admin/login', '', { token: TOKEN });
  const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];

  const raw = await (await call('GET', '/admin/online', cookie)).text();
  for (const secret of ['secret-hash', 'me@mail.test', 'private'])
    expect(raw).not.toContain(secret);
  const list = JSON.parse(raw) as { accounts: object[]; links: object[] };
  expect(list.accounts).toMatchObject([
    { username: 'Spam', has_email: 1, playlists: 1, bytes: 13 },
  ]);
  expect(list.links).toHaveLength(2);

  const phones = () => installs.prepare('SELECT blocked FROM installs ORDER BY install_id').all();
  const block = { id: 'a1', blocked: true, reason: 'spam' };
  expect((await call('POST', '/admin/account/block', cookie, block)).status).toBe(200);
  expect(phones()).toEqual([{ blocked: 1 }, { blocked: 0 }]);
  expect(online.prepare('SELECT blocked, block_reason FROM accounts').get()).toEqual({
    blocked: 1,
    block_reason: 'spam',
  });
  await call('POST', '/admin/account/block', cookie, { id: 'a1', blocked: false });
  expect(phones()).toEqual([{ blocked: 0 }, { blocked: 0 }]);

  await call('POST', '/admin/link/delete', cookie, { id: 'L2' });
  await call('POST', '/admin/account/delete', cookie, { id: 'a1' });
  for (const table of ['accounts', 'sessions', 'docs', 'links']) {
    expect(online.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
  }
  const named = installs.prepare("SELECT * FROM installs WHERE username = 'Spam'").all();
  expect(named).toEqual([]);
});

it.skipIf(!installs || !online)('lets an admin in with a ticket, once', async () => {
  if (!installs || !online) return;
  const env = { DB: d1(installs), ONLINE: d1(online), ADMIN_TOKEN: TOKEN };
  const id = 'c'.repeat(32);
  const other = 'd'.repeat(32);
  const account = (key: string, name: string) =>
    online.exec(`INSERT INTO accounts (id, username, username_key, salt, verifier, recovery_hash, created_at, last_seen)
      VALUES ('${key}', '${name}', '${name}', 's', 'v', 'r', 1, 1)`);
  account(id, 'boss');
  account(other, 'guest');
  online.exec(`INSERT INTO admins VALUES ('${id}', 1)`);
  const ticket = (value: string, owner: string, expires = Date.now() + 60_000) => {
    online.exec(
      `INSERT INTO admin_tickets VALUES ('${hashOf(value.repeat(64))}', '${owner}', ${expires})`
    );
    return value.repeat(64);
  };
  const call = (method: string, path: string, cookie = '', body?: unknown, origin = HOST) =>
    worker.fetch(
      new Request(HOST + path, {
        method,
        headers: { origin, cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );
  const redeem = (value: string, origin?: string) =>
    call('POST', '/admin/ticket', '', { ticket: value }, origin);

  expect((await redeem('f'.repeat(64))).status).toBe(401);
  expect((await redeem(ticket('1', id, Date.now() - 1))).status).toBe(401);
  expect((await redeem(ticket('2', other))).status).toBe(401);
  const good = ticket('3', id);
  expect((await redeem(good, 'https://evil.test')).status).toBe(403);
  const entered = await redeem(good);
  expect(entered.status).toBe(200);
  expect((await redeem(good)).status).toBe(401);

  const cookie = (entered.headers.get('set-cookie') ?? '').split(';')[0];
  const list = (await (await call('GET', '/admin/online', cookie)).json()) as {
    accounts: Array<{ username: string; admin: number }>;
  };
  expect(list.accounts.find((item) => item.username === 'boss')?.admin).toBe(1);
  expect(list.accounts.find((item) => item.username === 'guest')?.admin).toBe(0);
  // The signature covers whose session it is.
  expect((await call('GET', '/admin/online', cookie.replace(id, other))).status).toBe(401);
  // Nobody locks an admin out by accident.
  for (const action of ['block', 'delete']) {
    const response = await call('POST', `/admin/account/${action}`, cookie, { id, blocked: true });
    expect(response.status).toBe(409);
  }
  online.exec('DELETE FROM admins');
  expect((await call('GET', '/admin/online', cookie)).status).toBe(401);
});

it.skipIf(!installs || !online)('serves the app of an admin, with its own session', async () => {
  const installDb = open('../schema.sql')!;
  const onlineDb = open('../../links/schema.sql')!;
  const env = { DB: d1(installDb), ONLINE: d1(onlineDb), ADMIN_TOKEN: TOKEN };
  const token = { boss: 'a'.repeat(64), guest: 'b'.repeat(64) };
  for (const name of ['boss', 'guest'] as const) {
    onlineDb.exec(`
      INSERT INTO accounts (id, username, username_key, salt, verifier, recovery_hash, created_at, last_seen)
      VALUES ('${name}', '${name}', '${name}', 's', 'v', 'r', 1, 1);
      INSERT INTO sessions VALUES ('${hashOf(token[name])}', '${name}', NULL, 1, ${Date.now()})`);
  }
  onlineDb.exec(`INSERT INTO admins VALUES ('boss', 1)`);
  const call = async (method: string, path: string, bearer: string, body?: unknown) =>
    (
      await worker.fetch(
        new Request(HOST + path, {
          method,
          headers: { authorization: `Bearer ${bearer}` },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env
      )
    ).status;
  const block = { id: 'guest', blocked: true };

  expect(await call('GET', '/admin/stats', token.guest)).toBe(401);
  expect(await call('POST', '/admin/account/block', token.guest, block)).toBe(403);
  expect(await call('GET', '/admin/stats', hashOf(token.boss))).toBe(401);
  expect(await call('GET', '/admin/stats', token.boss)).toBe(200);
  expect(await call('POST', '/admin/account/block', token.boss, block)).toBe(200);
  expect(onlineDb.prepare(`SELECT blocked FROM accounts WHERE id = 'guest'`).get()).toEqual({
    blocked: 1,
  });
  onlineDb.exec('DELETE FROM admins');
  expect(await call('GET', '/admin/stats', token.boss)).toBe(401);
});

it('shows phones, days and songs to an admin only', async () => {
  const installDb = open('../schema.sql');
  const onlineDb = open('../../links/schema.sql');
  if (!installDb || !onlineDb) return;
  const env = { DB: d1(installDb), ONLINE: d1(onlineDb), ADMIN_TOKEN: TOKEN };
  const call = (method: string, path: string, cookie = '', body?: unknown) =>
    worker.fetch(
      new Request(HOST + path, {
        method,
        headers: { origin: HOST, cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );
  const id = `sinc-${'a'.repeat(32)}`;
  const now = Date.now();
  const report = (device: unknown, kind: string) =>
    call('POST', '/events', '', {
      installId: id,
      username: 'Nora',
      appVersion: '0.5.8',
      device,
      events: [{ id: `event-${kind}`, kind, appVersion: '0.5.8', at: now }],
    });
  expect((await report({ model: 'samsung SM-A055F', os: '14' }, 'install')).status).toBe(200);
  // Older apps send no phone; what is known stays.
  expect((await report(undefined, 'open')).status).toBe(200);
  onlineDb.exec(`
    INSERT INTO accounts (id, username, username_key, salt, verifier, recovery_hash, created_at, last_seen)
    VALUES ('a1', 'Nora', 'nora', 's', 'v', 'r', ${now}, ${now});
    INSERT INTO sessions VALUES ('t', 'a1', '${id}', 1, 1);
    INSERT INTO links VALUES ('L1', 'k', 'a1', '${id}', 'Mix', 1,
      '{"name":"Mix","tracks":[{"id":"1","title":"One","artists":["A","B"]}]}', 1, 1);
  `);

  for (const path of ['/admin/stats', `/admin/install?id=${id}`, '/admin/link?id=L1']) {
    expect((await call('GET', path)).status, path).toBe(401);
  }
  const signedIn = await call('POST', '/admin/login', '', { token: TOKEN });
  const cookie = (signedIn.headers.get('set-cookie') ?? '').split(';')[0];
  const read = async (path: string) => (await call('GET', path, cookie)).json();

  const local = new Date(now + 180 * 60_000).toISOString().slice(0, 10);
  expect(await read('/admin/stats?tz=180')).toMatchObject({
    totals: { installs: 1, activeDay: 1, newWeek: 1, older: 0 },
    installsByDay: [{ day: local, count: 1 }],
    activeByDay: [{ day: local, count: 1 }],
    models: [{ label: 'samsung SM-A055F', count: 1 }],
    systems: [{ label: '14', count: 1 }],
  });
  expect(await read(`/admin/install?id=${id}`)).toMatchObject({ opens: 1, accounts: ['Nora'] });
  expect(await read('/admin/online?tz=180')).toMatchObject({
    totals: { accounts: 1, links: 1 },
    accountsByDay: [{ day: local, count: 1 }],
  });
  expect(await read('/admin/link?id=L1')).toEqual({
    description: '',
    songs: [{ title: 'One', artist: 'A, B' }],
  });
  expect((await call('GET', '/admin/link?id=nope', cookie)).status).toBe(404);
});

it.skipIf(!installs)('stops a flood of made-up phones', async () => {
  const db = open('../schema.sql');
  if (!db) return;
  const env = { DB: d1(db) };
  const send = (index: number, ip: string, extra: object = {}) =>
    worker.fetch(
      new Request(`${HOST}/events`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': ip },
        body: JSON.stringify({
          installId: `made-up-${index}`,
          events: Array.from({ length: 50 }, (_, k) => ({ id: `${index}-${k}`, kind: 'open' })),
          ...extra,
        }),
      }),
      env
    );
  const statuses: number[] = [];
  for (let index = 0; index < 20; index += 1) statuses.push((await send(index, '1.1.1.1')).status);
  expect(statuses.filter((status) => status === 200)).toHaveLength(11);
  expect(statuses.at(-1)).toBe(429);
  expect((await send(100, '2.2.2.2')).status).toBe(200);
  for (let index = 200; index < 400; index += 1) await send(index, `3.3.3.${index}`);
  const stored = db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number };
  expect(stored.n).toBeLessThanOrEqual(8000);
  expect((await send(500, '4.4.4.4', { username: 'x'.repeat(40_000) })).status).toBe(400);
});
