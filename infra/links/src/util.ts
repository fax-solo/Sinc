import type { D1Database } from './d1';

export interface Env {
  DB: D1Database;
  /** A Gmail address and its app password. Without them, email features are off. */
  MAIL_USER?: string;
  MAIL_PASSWORD?: string;
  /** Where the dashboard lives; without it admins cannot open it from the app. */
  ADMIN_URL?: string;
  /** The database of infra/telemetry, to forget the name of a deleted account. */
  INSTALLS?: D1Database;
}

const encoder = new TextEncoder();

/** An answer the app can act on. `code` is stable, `message` is for people. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Trims and bounds a string; anything else becomes empty. */
export function text(value: unknown, max: number): string {
  return typeof value === 'string' ? Array.from(value.trim()).slice(0, max).join('') : '';
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256(value: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

export function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

// Read and typed by people: no 0/O, no 1/I/L.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomFrom(symbols: string, length: number): string {
  // Bytes past the last full round would favor the first symbols.
  const limit = 256 - (256 % symbols.length);
  let result = '';
  while (result.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
      if (byte < limit && result.length < length) result += symbols[byte % symbols.length];
    }
  }
  return result;
}

export const randomLetters = (length: number) => randomFrom(LETTERS, length);
export const randomDigits = (length: number) => randomFrom('0123456789', length);

export const byteLength = (value: string) => encoder.encode(value).length;

/** For two hex digests: takes the same time wherever they differ. */
export function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/** One home connection owns a whole IPv6 /64, so those count as one address. */
export function addressOf(request: Request): string {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

export async function readText(request: Request, maxBytes: number): Promise<string> {
  const tooLarge = new ApiError(413, 'too_large', 'That is too big to save.');
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw tooLarge;
  const body = await request.arrayBuffer();
  if (body.byteLength > maxBytes) throw tooLarge;
  return new TextDecoder().decode(body);
}

export async function readJson(
  request: Request,
  maxBytes: number
): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readText(request, maxBytes));
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
  }
  throw new ApiError(400, 'invalid', 'The request could not be read.');
}

/** Counts one use, or `cost` of them, and refuses past `max` within `windowMs`. */
export async function takeLimit(
  db: D1Database,
  key: string,
  max: number,
  windowMs: number,
  cost = 1
): Promise<void> {
  const now = Date.now();
  const busy = new ApiError(429, 'too_many', 'Too many tries. Wait a while and try again.');
  // Once full, only read: a flood must not use up the daily writes.
  const known = await db
    .prepare('SELECT count FROM limits WHERE key = ? AND since > ?')
    .bind(key, now - windowMs)
    .first<{ count: number }>();
  if ((known?.count ?? 0) + cost > max) throw busy;
  const row = await db
    .prepare(
      `INSERT INTO limits (key, count, since) VALUES (?1, ?4, ?2)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN since > ?3 THEN count + ?4 ELSE ?4 END,
         since = CASE WHEN since > ?3 THEN since ELSE ?2 END
       RETURNING count`
    )
    .bind(key, now, now - windowMs, cost)
    .first<{ count: number }>();
  if ((row?.count ?? max + 1) > max) throw busy;
}

const DAY = 24 * 60 * 60 * 1000;
/** A phone that stays away this long has to sign in again. */
export const SESSION_IDLE_MS = 90 * DAY;
/** The free database holds 500 MB. Room is left for signing in and deleting. */
export const MAX_DATABASE_BYTES = 450_000_000;
/** What one address may save in a day: 3,000 small changes, or 30 MB of new data. */
const SAVE_BUDGET = 30_000;
const COST_PER_SAVE = 10;

/** Before storing something: `growth` is how many bytes it adds. */
export async function reserveSpace(request: Request, env: Env, growth: number): Promise<void> {
  const added = Math.max(0, growth);
  const cost = COST_PER_SAVE + Math.ceil(added / 1000);
  await takeLimit(env.DB, `save:${addressOf(request)}`, SAVE_BUDGET, DAY, cost);
  if (added === 0) return;
  const { meta } = await env.DB.prepare('SELECT 1').all();
  if ((meta?.size_after ?? 0) + added > MAX_DATABASE_BYTES) {
    throw new ApiError(
      413,
      'account_full',
      "Sinc's online storage is full. Your music is still safe on this phone."
    );
  }
}

export async function clearLimit(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM limits WHERE key = ?').bind(key).run();
}
