import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database, D1PreparedStatement } from './d1';
import worker from './index';
import { deliver, sendMail, type MailSocket } from './mail';
import type { Env } from './util';

vi.mock('./mail', async (original) => ({
  ...(await original<object>()),
  sendMail: vi.fn(async () => undefined),
}));

interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...values: unknown[]): unknown;
    all(...values: unknown[]): unknown[];
    get(...values: unknown[]): unknown;
  };
}

/** SQLite ships with newer Node versions only; older ones skip the database tests. */
function openSqlite(): Sqlite | null {
  try {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
      DatabaseSync: new (path: string) => Sqlite;
    };
    return new DatabaseSync(':memory:');
  } catch {
    return null;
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

const HOST = 'https://sinc.example.workers.dev';
const KEY = 'a'.repeat(64);
const OTHER_KEY = 'b'.repeat(64);
const mails = vi.mocked(sendMail);

describe.skipIf(!openSqlite())('online api', () => {
  let sqlite: Sqlite;
  let env: Env;
  let pending: Array<Promise<unknown>>;

  beforeEach(() => {
    sqlite = openSqlite() as Sqlite;
    sqlite.exec(
      readFileSync(fileURLToPath(new URL('../schema.sql', import.meta.url).href), 'utf8')
    );
    env = { DB: d1(sqlite), MAIL_USER: 'sinc@gmail.test', MAIL_PASSWORD: 'x' };
    pending = [];
    mails.mockClear();
  });

  async function call(
    method: string,
    path: string,
    options: { body?: unknown; token?: string; headers?: Record<string, string>; ip?: string } = {}
  ) {
    const response = await worker.fetch(
      new Request(`${HOST}/api/${path}`, {
        method,
        headers: {
          'cf-connecting-ip': options.ip ?? '1.1.1.1',
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          ...options.headers,
        },
        body:
          options.body === undefined
            ? undefined
            : typeof options.body === 'string'
              ? options.body
              : JSON.stringify(options.body),
      }),
      env,
      { waitUntil: (work) => pending.push(work) }
    );
    await Promise.all(pending);
    const raw = await response.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, headers: response.headers, data: JSON.parse(raw) as any };
  }

  const register = (username = 'Tester', key = KEY) =>
    call('POST', 'register', { body: { username, key, installId: 'sinc-install-1' } });
  const login = (username: string, key: string, ip?: string) =>
    call('POST', 'login', { body: { username, key }, ip });
  const lastCode = () => /\d{6}/.exec(mails.mock.calls.at(-1)?.[1].text ?? '')?.[0];

  it('creates an account, signs in whatever the capitals, and stores no secret as is', async () => {
    const created = await register();
    expect(created.status).toBe(201);
    expect(created.data.recoveryCode).toMatch(/^([A-Z2-9]{5}-){3}[A-Z2-9]{5}$/);
    expect((await register('TESTER', OTHER_KEY)).data.code).toBe('taken');
    expect((await register('admin')).data.code).toBe('taken');
    expect((await register('no spaces')).data.code).toBe('bad_username');
    expect((await login('tester', KEY)).data.username).toBe('Tester');
    expect((await login('tester', OTHER_KEY)).status).toBe(401);
    expect((await login('nobody', KEY)).data).toEqual((await login('tester', OTHER_KEY)).data);
    const stored = JSON.stringify([
      sqlite.prepare('SELECT * FROM accounts').all(),
      sqlite.prepare('SELECT * FROM sessions').all(),
    ]);
    for (const secret of [KEY, created.data.token, created.data.recoveryCode]) {
      expect(stored).not.toContain(secret);
    }
  });

  it('opens the dashboard for admins, and tells nobody else that it exists', async () => {
    env.ADMIN_URL = 'https://dash.test/admin';
    const { id, token } = (await register()).data;
    const ask = () => call('POST', 'dashboard', { token });
    expect((await call('GET', 'me', { token })).data).toEqual({ username: 'Tester', email: null });
    const refused = await ask();
    expect(refused).toMatchObject({ status: 404, data: { code: 'not_found' } });
    expect(refused.data).toEqual((await call('POST', 'nothing', { token })).data);
    expect((await call('POST', 'dashboard')).status).toBe(401);

    sqlite.exec(`INSERT INTO admins VALUES ('${id}', 1)`);
    expect((await call('GET', 'me', { token })).data.admin).toBe(true);
    const ticket = /^https:\/\/dash\.test\/admin#([0-9a-f]{64})$/.exec((await ask()).data.url)?.[1];
    expect(ticket).toBeTruthy();
    await ask();
    const tickets = sqlite.prepare('SELECT * FROM admin_tickets').all();
    expect(tickets).toHaveLength(1);
    expect(JSON.stringify(tickets)).not.toContain(ticket);

    await call('POST', 'delete', { token, body: { key: KEY } });
    for (const table of ['admins', 'admin_tickets']) {
      expect(sqlite.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
    }
  });

  it('stops guessing from one address without locking the owner out elsewhere', async () => {
    await register();
    for (let index = 0; index < 10; index += 1) {
      expect((await login('Tester', OTHER_KEY)).status).toBe(401);
    }
    expect((await login('Tester', KEY)).status).toBe(429);
    expect((await login('Tester', KEY, '2.2.2.2')).status).toBe(200);
  });

  it('sets a new password with the recovery code, once, and signs other phones out', async () => {
    const { data } = await register();
    const body = { username: 'tester', key: OTHER_KEY, code: data.recoveryCode.toLowerCase() };
    const recovered = await call('POST', 'recover', { body });
    expect(recovered.status).toBe(200);
    expect(recovered.data.recoveryCode).not.toBe(data.recoveryCode);
    expect((await call('GET', 'docs', { token: data.token })).status).toBe(401);
    expect((await call('GET', 'docs', { token: recovered.data.token })).status).toBe(200);
    expect((await call('POST', 'recover', { body })).status).toBe(401);
    expect((await login('tester', KEY)).status).toBe(401);
    expect((await login('tester', OTHER_KEY)).status).toBe(200);
  });

  it('resets by email only after that email was confirmed', async () => {
    const { data } = await register();
    const start = () => call('POST', 'reset/start', { body: { username: 'tester' } });
    await call('POST', 'email', { token: data.token, body: { email: 'me@mail.test' } });
    const confirmCode = lastCode();
    expect((await start()).data).toEqual({ ok: true });
    expect(mails).toHaveBeenCalledTimes(1);

    expect(
      (await call('POST', 'email/confirm', { token: data.token, body: { code: confirmCode } })).data
    ).toEqual({ email: 'me@mail.test' });
    expect((await start()).data).toEqual({ ok: true });
    expect(mails.mock.calls[1][1].to).toBe('me@mail.test');
    const body = { username: 'tester', key: OTHER_KEY, code: lastCode() };
    expect((await call('POST', 'reset/finish', { body })).status).toBe(200);
    expect((await call('POST', 'reset/finish', { body })).status).toBe(401);
    expect((await login('tester', OTHER_KEY)).status).toBe(200);
  });

  it('gives an email code five tries', async () => {
    const { data } = await register();
    await call('POST', 'email', { token: data.token, body: { email: 'me@mail.test' } });
    const code = lastCode();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let index = 0; index < 5; index += 1) {
      await call('POST', 'email/confirm', { token: data.token, body: { code: wrong } });
    }
    expect(
      (await call('POST', 'email/confirm', { token: data.token, body: { code } })).status
    ).toBe(401);
  });

  it('says nothing about which accounts exist, and needs the password to change an email', async () => {
    const { data } = await register();
    expect((await call('POST', 'reset/start', { body: { username: 'nobody' } })).data).toEqual({
      ok: true,
    });
    const change = (body: object) => call('POST', 'email', { token: data.token, body });
    await change({ email: 'me@mail.test' });
    await call('POST', 'email/confirm', { token: data.token, body: { code: lastCode() } });
    expect((await change({ email: 'thief@mail.test' })).status).toBe(400);
    expect((await change({ email: 'thief@mail.test', key: OTHER_KEY })).status).toBe(403);
    expect((await change({ email: 'new@mail.test', key: KEY })).status).toBe(200);
    expect((await change({ email: 'a@b.c\r\nBcc: x@y.z', key: KEY })).data.code).toBe('bad_email');
  });

  it('keeps versions apart, so a phone cannot overwrite what it has not seen', async () => {
    const { data } = await register();
    const put = (body: string, rev: number) =>
      call('PUT', 'docs/playlist:a-1', {
        token: data.token,
        body,
        headers: { 'x-base-rev': String(rev) },
      });
    expect((await put('{"a":1}', 0)).data).toEqual({ rev: 1 });
    expect((await put('{"a":2}', 0)).status).toBe(409);
    expect((await put('{"a":2}', 1)).data).toEqual({ rev: 2 });
    expect((await put('{"a":3}', 1)).status).toBe(409);
    const read = await call('GET', 'docs/playlist:a-1', { token: data.token });
    expect(read.data).toEqual({ rev: 2, body: '{"a":2}' });

    const other = await register('someone');
    expect((await call('GET', 'docs', { token: other.data.token })).data.docs).toEqual([]);
    expect((await call('GET', 'docs/playlist:a-1', { token: other.data.token })).status).toBe(404);

    const remove = await call('DELETE', 'docs/playlist:a-1', {
      token: data.token,
      headers: { 'x-base-rev': '2' },
    });
    expect(remove.data).toEqual({ rev: 3 });
    expect((await call('GET', 'docs', { token: data.token })).data.docs).toEqual([
      { key: 'playlist:a-1', rev: 3, deleted: true },
    ]);
    expect((await put('{"a":4}', 3)).data).toEqual({ rev: 4 });
    expect((await put('x'.repeat(1_600_000), 4)).status).toBe(413);
  });

  it('shares a playlist that only its owner can change', async () => {
    const song = {
      id: 'deezer:1',
      title: 'Song <b>',
      artists: ['A'],
      durationMs: 1000,
      artwork: 'https://cdn-images.dzcdn.net/x.jpg',
      providerIds: { youtube: 'https://evil.test' },
    };
    const spy = { ...song, id: 'deezer:2', artwork: 'https://tracker.test/x.jpg' };
    const created = await call('POST', 'links', {
      body: { name: 'Mine', by: 'me', tracks: [song, spy, { id: 'broken' }] },
    });
    expect(created.status).toBe(201);
    const { id, key } = created.data;
    const list = (await call('GET', `links/${id}`)).data;
    expect(list.tracks).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain('.test');
    const page = await (
      await worker.fetch(new Request(`${HOST}/playlist/shared%3A${id}`), env)
    ).text();
    expect(page).toContain('Playlist by me · 2 songs');

    const update = (linkKey: string) =>
      call('PUT', `links/${id}`, {
        headers: { 'x-link-key': linkKey },
        body: { name: 'New', tracks: [song] },
      });
    expect((await update('nope')).status).toBe(403);
    expect((await update(key)).status).toBe(200);
    expect((await call('GET', `links/${id}`)).data.name).toBe('New');
    expect((await call('DELETE', `links/${id}`)).status).toBe(403);
    expect((await call('DELETE', `links/${id}`, { headers: { 'x-link-key': key } })).status).toBe(
      200
    );
    expect((await call('GET', `links/${id}`)).status).toBe(404);
    expect((await call('POST', 'links', { body: { name: 'x', tracks: [] } })).data.code).toBe(
      'empty'
    );
  });

  it('replaces the recovery code only with the password', async () => {
    const { data } = await register();
    const renew = (key: string) => call('POST', 'recovery', { token: data.token, body: { key } });
    expect((await renew(OTHER_KEY)).data.code).toBe('wrong_password');
    const { recoveryCode } = (await renew(KEY)).data;
    const use = (code: string) =>
      call('POST', 'recover', { body: { username: 'tester', key: OTHER_KEY, code } });
    expect((await use(data.recoveryCode)).status).toBe(401);
    expect((await use(recoveryCode)).status).toBe(200);
  });

  it('blocks an account everywhere and hides its shared playlists', async () => {
    const { data } = await register();
    const tracks = [{ id: 'deezer:1', title: 'S', artists: ['A'], durationMs: 1 }];
    const link = await call('POST', 'links', { token: data.token, body: { name: 'x', tracks } });
    sqlite.exec("UPDATE accounts SET blocked = 1, block_reason = 'spam'");
    const refused = await call('GET', 'docs', { token: data.token });
    expect([refused.status, refused.data.code]).toEqual([403, 'blocked']);
    expect(refused.data.message).toContain('spam');
    expect((await login('tester', KEY)).data.code).toBe('blocked');
    expect((await call('GET', `links/${link.data.id}`)).status).toBe(404);
  });

  const save = (token: string, key: string, body: string, rev = 0, ip?: string) =>
    call('PUT', `docs/${key}`, { token, body, headers: { 'x-base-rev': String(rev) }, ip });

  it('limits what one address can store in a day, also with several accounts', async () => {
    const tokens = [];
    for (const name of ['one', 'two', 'three', 'four']) {
      tokens.push((await register(name)).data.token as string);
    }
    const big = 'x'.repeat(1_400_000);
    const answers: number[] = [];
    for (const token of tokens) {
      for (let index = 0; index < 7; index += 1) {
        answers.push((await save(token, `playlist:p${index}`, big)).status);
      }
    }
    expect(answers.filter((status) => status === 200)).toHaveLength(21);
    expect(answers.at(-1)).toBe(429);
    // Others are not affected.
    expect((await save(tokens[3], 'likes', big, 0, '2.2.2.2')).status).toBe(200);
  });

  it('stops before the database is full, but still takes smaller versions', async () => {
    const { token } = (await register()).data;
    await save(token, 'likes', 'x'.repeat(100));
    const real = env.DB;
    env.DB = {
      ...real,
      prepare: (query) =>
        query === 'SELECT 1'
          ? { ...real.prepare(query), all: async () => ({ meta: { size_after: 449_999_990 } }) }
          : real.prepare(query),
    };
    expect((await save(token, 'follows', 'x'.repeat(100))).data.code).toBe('account_full');
    expect((await save(token, 'likes', 'x'.repeat(50), 1)).status).toBe(200);
  });

  it('forgets the oldest deletions of an account that keeps making playlists', async () => {
    const { id, token } = (await register()).data;
    const add = sqlite.prepare('INSERT INTO docs VALUES (?, ?, 2, NULL, 0, ?)');
    for (let index = 0; index < 2000; index += 1) add.run(id, `playlist:d${index}`, index);
    expect((await save(token, 'playlist:new', '{}')).status).toBe(200);
    const left = sqlite.prepare('SELECT COUNT(*) AS n, MIN(updated_at) AS first FROM docs').get();
    expect(left).toMatchObject({ n: 1501, first: 500 });
    const headers = { 'x-base-rev': '0' };
    expect((await call('DELETE', 'docs/playlist:never', { token, headers })).status).toBe(409);
    expect((await call('GET', 'docs/%E0%A4%A', { token })).status).toBe(404);
  });

  it('signs out phones that stay away, and the others when asked', async () => {
    const first = (await register()).data.token as string;
    const second = (await login('Tester', KEY)).data.token as string;
    const status = async (token: string) => (await call('GET', 'me', { token })).status;
    expect((await call('POST', 'logout/others', { token: second })).status).toBe(200);
    expect([await status(first), await status(second)]).toEqual([401, 200]);
    sqlite.prepare('UPDATE sessions SET last_used = ?').run(Date.now() - 91 * 86_400_000);
    expect(await status(second)).toBe(401);
    for (let index = 0; index < 25; index += 1) await login('Tester', KEY);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toMatchObject({ n: 20 });
  });

  it('changes the password and deletes everything only with the current one', async () => {
    const installs = openSqlite() as Sqlite;
    installs.exec(
      `CREATE TABLE installs (install_id TEXT, username TEXT);
       INSERT INTO installs VALUES ('a', 'tester'), ('b', 'Someone');`
    );
    env.INSTALLS = d1(installs);
    const { data } = await register();
    await call('PUT', 'docs/likes', {
      token: data.token,
      body: '{}',
      headers: { 'x-base-rev': '0' },
    });
    const change = (key: string) =>
      call('POST', 'password', { token: data.token, body: { key, newKey: OTHER_KEY } });
    expect((await change(OTHER_KEY)).data.code).toBe('wrong_password');
    const { token } = (await change(KEY)).data;
    expect((await call('GET', 'docs', { token: data.token })).status).toBe(401);
    expect((await call('POST', 'delete', { token, body: { key: KEY } })).status).toBe(403);
    expect((await call('POST', 'delete', { token, body: { key: OTHER_KEY } })).status).toBe(200);
    expect(installs.prepare('SELECT username FROM installs').all()).toEqual([
      { username: null },
      { username: 'Someone' },
    ]);
    for (const table of ['accounts', 'sessions', 'docs', 'links', 'email_codes']) {
      expect(sqlite.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
    }
  });
});

describe('deliver', () => {
  function fakeServer(answers: string[]) {
    const lines: string[] = [];
    let push: (text: string) => void = () => undefined;
    const socket: MailSocket = {
      readable: new ReadableStream({
        start(controller) {
          push = (text) => controller.enqueue(new TextEncoder().encode(text));
          push('220 hello\r\n');
        },
      }),
      writable: new WritableStream({
        write(chunk) {
          lines.push(new TextDecoder().decode(chunk));
          const answer = answers.shift();
          if (answer) push(answer);
        },
      }),
      close: async () => undefined,
    };
    return { socket, lines };
  }
  const mail = { to: 'me@mail.test', subject: 'Code', text: 'Your code is 123456' };

  it('speaks SMTP, also when an answer comes in several lines', async () => {
    const { socket, lines } = fakeServer([
      '250-hi\r\n250 OK\r\n',
      '235 in\r\n',
      '250 ok\r\n',
      '250 ok\r\n',
      '354 go\r\n',
      '250 sent\r\n',
    ]);
    await deliver(socket, 'sinc@gmail.test', 'pw', mail);
    expect(lines.map((line) => line.split(/[ \r]/)[0]).join(' ')).toBe(
      'EHLO AUTH MAIL RCPT DATA From: QUIT'
    );
    expect(lines[5]).toContain(btoa(mail.text));
  });

  it('reports a refused sign-in and refuses unsafe addresses', async () => {
    const { socket } = fakeServer(['250 ok\r\n', '535 no\r\n']);
    await expect(deliver(socket, 'sinc@gmail.test', 'pw', mail)).rejects.toThrow('535');
    const unsafe = { ...mail, to: 'a@b.c>\r\nDATA' };
    await expect(deliver(fakeServer([]).socket, 'u@g.t', 'pw', unsafe)).rejects.toThrow('Unsafe');
  });
});
