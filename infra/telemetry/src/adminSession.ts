/**
 * Admin sign-in.
 *
 * The admin token is typed once and exchanged for a signed cookie that page
 * scripts cannot read. Repeated wrong tokens lock that address out for a while.
 * Changing ADMIN_TOKEN signs everyone out.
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

async function createSession(token: string, now: number): Promise<string> {
  const expires = String(now + SESSION_MS);
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(token), encoder.encode(expires));
  return cookie(`${expires}.${toHex(signature)}`, SESSION_MS / 1000);
}

export async function hasSession(
  request: Request,
  token: string | undefined,
  now = Date.now()
): Promise<boolean> {
  if (!token) return false;
  const match = /(?:^|;\s*)sinc_admin=(\d{13})\.([0-9a-f]{64})(?:;|$)/.exec(
    request.headers.get('cookie') ?? ''
  );
  if (!match || Number(match[1]) <= now) return false;
  return crypto.subtle.verify(
    'HMAC',
    await hmacKey(token),
    fromHex(match[2]),
    encoder.encode(match[1])
  );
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
