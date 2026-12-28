/**
 * Admin sign-in.
 *
 * The admin token is typed once and exchanged for a signed cookie that page
 * scripts cannot read. Repeated wrong tokens lock that address out for a while.
 * Changing ADMIN_TOKEN signs everyone out.
 *
 * An admin's app shows the dashboard itself, with the session its account already
 * has. Older apps open the page with a one-time ticket (infra/links) instead.
 * Both end as soon as the account is no longer an admin.
 */
import type { D1Database } from './d1';

const COOKIE = 'sinc_admin';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_FAILURES = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

const encoder = new TextEncoder();

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

/** Compares digests, so timing tells nothing about the token. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all(
    [a, b].map((value) => crypto.subtle.digest('SHA-256', encoder.encode(value)))
  );
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  let difference = 0;
  for (let index = 0; index < x.length; index += 1) difference |= x[index] ^ y[index];
  return difference === 0;
}

function cookie(value: string, maxAgeSeconds: number): string {
  return `${COOKIE}=${value}; Path=/admin; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

export const signedOutCookie = cookie('', 0);

async function createSession(token: string, now: number, accountId = ''): Promise<string> {
  const content = `${now + SESSION_MS}${accountId && `-${accountId}`}`;
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(token), encoder.encode(content));
  return cookie(`${content}.${toHex(signature)}`, SESSION_MS / 1000);
}

async function isAdmin(online: D1Database, accountId: string): Promise<boolean> {
  const row = await online
    .prepare(
      `SELECT 1 AS yes FROM admins d JOIN accounts a ON a.id = d.account_id
       WHERE d.account_id = ? AND a.blocked = 0`
    )
    .bind(accountId)
    .first();
  return row !== null;
}

/**
 * Whether the request comes from the app of an admin. Asked again every time, so
 * signing out, a block or losing the role works at once. Browsers never add this
 * header by themselves, so other sites cannot act through it.
 */
export async function hasAppSession(request: Request, online?: D1Database): Promise<boolean> {
  const token = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token || !online) return false;
  const hash = toHex(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
  const row = await online
    .prepare('SELECT account_id FROM sessions WHERE token_hash = ?')
    .bind(hash)
    .first<{ account_id: string }>();
  return row !== null && isAdmin(online, row.account_id);
}

/** Takes the ticket, so it works once. Returns the session cookie. */
export async function redeemTicket(
  online: D1Database,
  token: string | undefined,
  ticket: string,
  now = Date.now()
): Promise<string | null> {
  if (!token || !/^[0-9a-f]{64}$/.test(ticket)) return null;
  const hash = toHex(await crypto.subtle.digest('SHA-256', encoder.encode(ticket)));
  const row = await online
    .prepare('DELETE FROM admin_tickets WHERE ticket_hash = ? RETURNING account_id, expires')
    .bind(hash)
    .first<{ account_id: string; expires: number }>();
  if (!row || row.expires <= now || !(await isAdmin(online, row.account_id))) return null;
  return createSession(token, now, row.account_id);
}

export async function hasSession(
  request: Request,
  token: string | undefined,
  online?: D1Database,
  now = Date.now()
): Promise<boolean> {
  if (!token) return false;
  const match = /(?:^|;\s*)sinc_admin=((\d{13})(?:-([0-9a-f]{32}))?)\.([0-9a-f]{64})(?:;|$)/.exec(
    request.headers.get('cookie') ?? ''
  );
  if (!match || Number(match[2]) <= now) return false;
  const [, content, , accountId, signature] = match;
  const genuine = await crypto.subtle.verify(
    'HMAC',
    await hmacKey(token),
    fromHex(signature),
    encoder.encode(content)
  );
  if (!genuine || !accountId) return genuine;
  return online ? isAdmin(online, accountId) : false;
}

/** One home connection owns a whole IPv6 /64, so those count as one address. */
export function addressOf(request: Request): string {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

export type SignInResult = { ok: true; cookie: string } | { ok: false; status: 401 | 429 };

export async function signIn(
  request: Request,
  db: D1Database,
  token: string | undefined,
  attempt: string,
  now = Date.now()
): Promise<SignInResult> {
  if (!token) return { ok: false, status: 401 };
  const address = addressOf(request);
  const known = await db
    .prepare('SELECT failures FROM admin_attempts WHERE address = ? AND since > ?')
    .bind(address, now - LOCKOUT_MS)
    .first<{ failures: number }>();
  if ((known?.failures ?? 0) >= MAX_FAILURES) return { ok: false, status: 429 };

  // Counted before the check, so parallel guesses cannot slip past the limit.
  const counted = await db
    .prepare(
      `INSERT INTO admin_attempts (address, failures, since) VALUES (?1, 1, ?2)
       ON CONFLICT(address) DO UPDATE SET
         failures = CASE WHEN since > ?3 THEN failures + 1 ELSE 1 END,
         since = ?2
       RETURNING failures`
    )
    .bind(address, now, now - LOCKOUT_MS)
    .first<{ failures: number }>();
  if ((counted?.failures ?? MAX_FAILURES + 1) > MAX_FAILURES) return { ok: false, status: 429 };

  if (!(await sameSecret(attempt, token))) return { ok: false, status: 401 };
  await db.prepare('DELETE FROM admin_attempts WHERE address = ?').bind(address).run();
  return { ok: true, cookie: await createSession(token, now) };
}
