import { readFileSync } from 'node:fs';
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
});
