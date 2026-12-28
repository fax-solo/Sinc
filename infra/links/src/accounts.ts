/**
 * Accounts: a username and a password.
 *
 * The password never arrives here. The phone turns it into a key with a slow
 * hash (PBKDF2, see accountKey.ts in the app); this side stores only a salted
 * hash of that key. Every account gets a recovery code, shown once. An email is
 * optional: once confirmed, it can also receive a code to set a new password.
 */
import { mailReady, sendMail } from './mail';
import {
  ApiError,
  addressOf,
  clearLimit,
  json,
  randomDigits,
  randomHex,
  randomLetters,
  readJson,
  sameDigest,
  sha256,
  takeLimit,
  text,
  SESSION_IDLE_MS,
  type Env,
} from './util';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SMALL_BODY = 4096;
/** More phones than anyone uses; the one unused for longest is signed out. */
const MAX_SESSIONS = 20;
const RESERVED = new Set(['admin', 'administrator', 'sinc', 'support', 'official', 'moderator']);

export interface Account {
  id: string;
  username: string;
  email: string | null;
  tokenHash: string;
}

interface AccountRow {
  id: string;
  username: string;
  salt: string;
  verifier: string;
  recovery_hash: string;
  email: string | null;
  blocked: number;
  block_reason: string | null;
}

function readUsername(value: unknown): string {
  const username = text(value, 40);
  if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) {
    throw new ApiError(400, 'bad_username', 'Use 3 to 32 letters, numbers or underscores.');
  }
  return username;
}

function readKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new ApiError(400, 'invalid', 'The request could not be read.');
  }
  return value;
}

function readInstall(value: unknown): string | null {
  const id = text(value, 128);
  return id.length >= 8 ? id : null;
}

/** People type codes with spaces, dashes and small letters. */
function normalizeCode(value: unknown): string {
  return text(value, 80)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function newRecoveryCode(): string {
  return (randomLetters(20).match(/.{5}/g) ?? []).join('-');
}

function blockedError(reason: string | null): ApiError {
  return new ApiError(
    403,
    'blocked',
    reason ? `This account is blocked: ${reason}` : 'This account is blocked.'
  );
}

async function openSession(env: Env, accountId: string, installId: string | null) {
  const token = randomHex(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO sessions (token_hash, account_id, install_id, created_at, last_used) VALUES (?, ?, ?, ?, ?)'
    ).bind(await sha256(token), accountId, installId, now, now),
    env.DB.prepare('UPDATE accounts SET last_seen = ? WHERE id = ?').bind(now, accountId),
    env.DB.prepare(
      `DELETE FROM sessions WHERE account_id = ?1 AND (last_used < ?2 OR token_hash NOT IN (
         SELECT token_hash FROM sessions WHERE account_id = ?1
         ORDER BY last_used DESC, rowid DESC LIMIT ?3))`
    ).bind(accountId, now - SESSION_IDLE_MS, MAX_SESSIONS),
  ]);
  return token;
}

function findAccount(env: Env, username: string): Promise<AccountRow | null> {
  return env.DB.prepare('SELECT * FROM accounts WHERE username_key = ?')
    .bind(username.toLowerCase())
    .first<AccountRow>();
}

export async function register(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  const username = readUsername(body.username);
  const key = readKey(body.key);
  const taken = new ApiError(409, 'taken', 'That username is taken.');
  if (RESERVED.has(username.toLowerCase()) || (await findAccount(env, username))) throw taken;
  await takeLimit(env.DB, `register:${addressOf(request)}`, 10, DAY);
  await takeLimit(env.DB, 'register:all', 2000, DAY);

  const id = randomHex(16);
  const salt = randomHex(16);
  const recoveryCode = newRecoveryCode();
  const now = Date.now();
  const created = await env.DB.prepare(
    `INSERT INTO accounts (id, username, username_key, salt, verifier, recovery_hash, created_at, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`
  )
    .bind(
      id,
      username,
      username.toLowerCase(),
      salt,
      await sha256(salt + key),
      await sha256(id + normalizeCode(recoveryCode)),
      now,
      now
    )
    .first();
  if (!created) throw taken;
  await env.DB.prepare('DELETE FROM limits WHERE since < ?')
    .bind(now - 2 * DAY)
    .run();
  const token = await openSession(env, id, readInstall(body.installId));
  return json({ id, username, token, recoveryCode }, 201);
}

/** Slows guessing per account and address, without letting others lock the owner out. */
async function guard(request: Request, env: Env, username: string): Promise<() => Promise<void>> {
  const mine = `login:${username.toLowerCase()}:${addressOf(request)}`;
  await takeLimit(env.DB, mine, 10, 15 * MINUTE);
  await takeLimit(env.DB, `login:${addressOf(request)}`, 100, 60 * MINUTE);
  return () => clearLimit(env.DB, mine);
}

export async function login(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  const username = readUsername(body.username);
  const key = readKey(body.key);
  const passed = await guard(request, env, username);
  const account = await findAccount(env, username);
  if (!account || !sameDigest(await sha256(account.salt + key), account.verifier)) {
    throw new ApiError(401, 'wrong_login', 'Wrong username or password.');
  }
  await passed();
  if (account.blocked) throw blockedError(account.block_reason);
  const token = await openSession(env, account.id, readInstall(body.installId));
  return json({ id: account.id, username: account.username, token });
}

/** Sets a new password with the recovery code, which is replaced by a new one. */
export async function recover(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  const username = readUsername(body.username);
  const key = readKey(body.key);
  const passed = await guard(request, env, username);
  const account = await findAccount(env, username);
  const code = normalizeCode(body.code);
  if (!account || !sameDigest(await sha256(account.id + code), account.recovery_hash)) {
    throw new ApiError(401, 'wrong_code', 'Wrong username or recovery code.');
  }
  await passed();
  if (account.blocked) throw blockedError(account.block_reason);
  const recoveryCode = newRecoveryCode();
  await setPassword(env, account.id, key, await sha256(account.id + normalizeCode(recoveryCode)));
  const token = await openSession(env, account.id, readInstall(body.installId));
  return json({ id: account.id, username: account.username, token, recoveryCode });
}

/** Also signs out every phone. */
async function setPassword(env: Env, id: string, key: string, recoveryHash?: string) {
  const salt = randomHex(16);
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE accounts SET salt = ?, verifier = ?, recovery_hash = COALESCE(?, recovery_hash) WHERE id = ?'
    ).bind(salt, await sha256(salt + key), recoveryHash ?? null, id),
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(id),
  ]);
}

const CODE_LIFETIME = 15 * MINUTE;
const CODE_TRIES = 5;

type Purpose = 'confirm' | 'reset';

async function sendCode(env: Env, accountId: string, purpose: Purpose, email: string) {
  await takeLimit(env.DB, `mail:${accountId}`, 5, DAY);
  // Below what Gmail allows in a day.
  await takeLimit(env.DB, 'mail:all', 400, DAY);
  const code = randomDigits(6);
  await env.DB.prepare(
    `INSERT INTO email_codes (account_id, purpose, email, code_hash, expires, tries)
     VALUES (?1, ?2, ?3, ?4, ?5, 0)
     ON CONFLICT(account_id, purpose) DO UPDATE SET
       email = ?3, code_hash = ?4, expires = ?5, tries = 0`
  )
    .bind(accountId, purpose, email, await sha256(accountId + code), Date.now() + CODE_LIFETIME)
    .run();
  await sendMail(env, {
    to: email,
    subject: purpose === 'reset' ? 'Your Sinc password code' : 'Confirm your email for Sinc',
    text:
      `Your code is ${code}\n\n` +
      (purpose === 'reset'
        ? 'Type it in Sinc to set a new password.'
        : 'Type it in Sinc to confirm this email.') +
      ' It works for 15 minutes.\n\nIf you did not ask for this, ignore this email.',
  });
}

/** Returns the address the code was sent to. A code works once. */
async function redeemCode(env: Env, accountId: string, purpose: Purpose, code: unknown) {
  // Counted in the same step, so parallel guesses cannot slip past the limit.
  const row = await env.DB.prepare(
    `UPDATE email_codes SET tries = tries + 1
     WHERE account_id = ? AND purpose = ? AND expires > ? AND tries < ? RETURNING email, code_hash`
  )
    .bind(accountId, purpose, Date.now(), CODE_TRIES)
    .first<{ email: string; code_hash: string }>();
  const typed = text(code, 20).replace(/\D/g, '');
  if (!row || !sameDigest(await sha256(accountId + typed), row.code_hash)) {
    throw new ApiError(401, 'wrong_code', 'That code is wrong or too old.');
  }
  await env.DB.prepare('DELETE FROM email_codes WHERE account_id = ? AND purpose = ?')
    .bind(accountId, purpose)
    .run();
  return row.email;
}

/** Sends a code to a new address. It only counts once that code is typed. */
export async function startEmail(request: Request, env: Env, account: Account): Promise<Response> {
  if (!mailReady(env)) throw new ApiError(503, 'no_mail', 'Email is not available yet.');
  const body = await readJson(request, SMALL_BODY);
  const email = text(body.email, 254);
  if (!/^[^\s@<>",;:\\]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email)) {
    throw new ApiError(400, 'bad_email', 'Enter a valid email address.');
  }
  // Someone holding an unlocked phone must not be able to take the account over.
  if (account.email) await confirmPassword(request, env, account, readKey(body.key));
  await sendCode(env, account.id, 'confirm', email);
  return json({ ok: true });
}

export async function confirmEmail(
  request: Request,
  env: Env,
  account: Account
): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  const email = await redeemCode(env, account.id, 'confirm', body.code);
  await env.DB.prepare('UPDATE accounts SET email = ? WHERE id = ?').bind(email, account.id).run();
  return json({ email });
}

/** Answers the same whether or not the account exists or has an email. */
export async function startReset(
  request: Request,
  env: Env,
  later: (work: Promise<unknown>) => void
): Promise<Response> {
  if (!mailReady(env)) throw new ApiError(503, 'no_mail', 'Email is not available yet.');
  const body = await readJson(request, SMALL_BODY);
  const username = readUsername(body.username);
  await takeLimit(env.DB, `reset:${addressOf(request)}`, 10, DAY);
  const account = await findAccount(env, username);
  if (account?.email && !account.blocked) {
    // Not awaited: the time it takes would tell the two cases apart.
    later(sendCode(env, account.id, 'reset', account.email).catch((error) => console.error(error)));
  }
  return json({ ok: true });
}

export async function finishReset(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  const username = readUsername(body.username);
  const key = readKey(body.key);
  const passed = await guard(request, env, username);
  const account = await findAccount(env, username);
  if (!account) throw new ApiError(401, 'wrong_code', 'That code is wrong or too old.');
  await redeemCode(env, account.id, 'reset', body.code);
  await passed();
  if (account.blocked) throw blockedError(account.block_reason);
  await setPassword(env, account.id, key);
  const token = await openSession(env, account.id, readInstall(body.installId));
  return json({ id: account.id, username: account.username, token });
}

export async function authenticate(request: Request, env: Env): Promise<Account> {
  const signedOut = new ApiError(401, 'signed_out', 'Sign in again.');
  const token = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) throw signedOut;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT a.id, a.username, a.email, a.blocked, a.block_reason, s.last_used
     FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<AccountRow & { last_used: number }>();
  const now = Date.now();
  if (!row || now - row.last_used > SESSION_IDLE_MS) throw signedOut;
  if (row.blocked) throw blockedError(row.block_reason);
  if (now - row.last_used > DAY) {
    await env.DB.batch([
      env.DB.prepare('UPDATE sessions SET last_used = ? WHERE token_hash = ?').bind(now, tokenHash),
      env.DB.prepare('UPDATE accounts SET last_seen = ? WHERE id = ?').bind(now, row.id),
    ]);
  }
  return { id: row.id, username: row.username, email: row.email, tokenHash };
}

export async function logout(env: Env, account: Account): Promise<Response> {
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(account.tokenHash).run();
  return json({ ok: true });
}

/** For a phone that was lost or sold, without a new password. */
export async function logoutOthers(env: Env, account: Account): Promise<Response> {
  await env.DB.prepare('DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?')
    .bind(account.id, account.tokenHash)
    .run();
  return json({ ok: true });
}

/** Asks for the password again before something that cannot be undone. */
async function confirmPassword(request: Request, env: Env, account: Account, key: string) {
  const passed = await guard(request, env, account.username);
  const row = await findAccount(env, account.username);
  if (!row || !sameDigest(await sha256(row.salt + key), row.verifier)) {
    throw new ApiError(403, 'wrong_password', 'Wrong password.');
  }
  await passed();
}

export async function changePassword(
  request: Request,
  env: Env,
  account: Account
): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  const next = readKey(body.newKey);
  await confirmPassword(request, env, account, readKey(body.key));
  await setPassword(env, account.id, next);
  return json({ token: await openSession(env, account.id, readInstall(body.installId)) });
}

/** For someone who lost the code while still signed in. */
export async function renewRecoveryCode(
  request: Request,
  env: Env,
  account: Account
): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  await confirmPassword(request, env, account, readKey(body.key));
  const recoveryCode = newRecoveryCode();
  await env.DB.prepare('UPDATE accounts SET recovery_hash = ? WHERE id = ?')
    .bind(await sha256(account.id + normalizeCode(recoveryCode)), account.id)
    .run();
  return json({ recoveryCode });
}

export async function deleteAccount(
  request: Request,
  env: Env,
  account: Account
): Promise<Response> {
  const body = await readJson(request, SMALL_BODY);
  await confirmPassword(request, env, account, readKey(body.key));
  await env.DB.batch(
    ['docs', 'links', 'sessions', 'email_codes', 'admins', 'admin_tickets']
      .map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE account_id = ?`).bind(account.id))
      .concat(env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(account.id))
  );
  // The install list is somebody else's work: failing there must not undo this.
  await env.INSTALLS?.prepare(
    'UPDATE installs SET username = NULL WHERE username = ? COLLATE NOCASE'
  )
    .bind(account.username)
    .run()
    .catch((error) => console.error(error));
  return json({ ok: true });
}
