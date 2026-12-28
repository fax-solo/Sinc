/**
 * PIN storage for the app lock (M7.3). PINs are hashed with PBKDF2-HMAC-SHA256
 * (600k iterations, 16-byte CSPRNG salt) — an actual password KDF — so an
 * offline brute force of a 4–6 digit PIN is not practical. Providers are tried
 * in order: the native SincCrypto module (Android keystore-backed CPU work),
 * then WebCrypto, then a pure-JS fallback so hashing never bricks the lock.
 * Failed attempts are throttled with an exponential backoff (see lockout keys)
 * so an on-device attacker is slowed down as well.
 */
import { NativeModules } from 'react-native';
import { storage } from '../../utils/storage';
import { deriveKey } from './deriveKey';
import { bytesToHex } from './pbkdf2';

const SALT_KEY = 'sinc.lock.salt';
const PIN_KEY = 'sinc.lock.pin';
const ATTEMPTS_KEY = 'sinc.lock.attempts';
/** Since when to wait, by the phone's running time, and for how long. */
const WAIT_KEY = 'sinc.lock.wait';
/** Up to 0.6.0 this was a time of day, which the phone's settings can change. */
const OLD_WAIT_KEY = 'sinc.lock.lockoutUntil';

const SALT_BYTES = 16;
const PBKDF2_ITERATIONS = 600_000;

/** Consecutive failures before the next attempt is blocked. */
export const MAX_ATTEMPTS = 5;
/** Backoff curve: lockout = min(BASE_MS * 2^(excess), CAP_MS). */
export const LOCKOUT_BASE_MS = 30_000;
export const LOCKOUT_CAP_MS = 15 * 60_000;

interface NativeCrypto {
  randomBytes?: unknown;
  uptimeMs?: () => number;
}

function nativeCrypto(): NativeCrypto | undefined {
  return (NativeModules as { SincCrypto?: unknown }).SincCrypto as NativeCrypto | undefined;
}

function uptimeMs(): number {
  return nativeCrypto()?.uptimeMs?.() ?? Date.now();
}

/** Cryptographically random salt from the native CSPRNG (or webcrypto). */
export async function generateSaltHex(): Promise<string> {
  const native = nativeCrypto();
  try {
    if (typeof native?.randomBytes === 'function') {
      const hex = await (native.randomBytes as (n: number) => Promise<string>)(SALT_BYTES);
      if (typeof hex === 'string' && hex.length === SALT_BYTES * 2) return hex;
    }
  } catch {
    // fall through
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint8Array(SALT_BYTES);
    globalThis.crypto.getRandomValues(buf);
    return bytesToHex(buf);
  }
  // Last resort: no CSPRNG available. Mix multiple entropy sources; still
  // better than a fixed salt.
  const parts: number[] = [];
  for (let i = 0; i < SALT_BYTES; i += 1) {
    parts.push(Math.floor(Math.random() * 256) ^ (Date.now() & 0xff));
  }
  return bytesToHex(new Uint8Array(parts));
}

/**
 * Memoized in-flight salt generation. The naive read-then-generate-then-write
 * raced: two concurrent hashPin() calls (double-tap Save on first setup) each
 * generated a different salt and both wrote — the stored PIN hash could then
 * be derived under a salt that no longer exists, rejecting the correct PIN
 * forever. Sharing one promise makes every caller derive under the same,
 * final salt.
 */
let saltGeneration: Promise<string> | null = null;

export async function getSalt(): Promise<string> {
  const existing = storage.getString(SALT_KEY);
  if (existing) return existing;
  saltGeneration ??= generateSaltHex()
    .then((next) => {
      storage.setString(SALT_KEY, next);
      return next;
    })
    .finally(() => {
      saltGeneration = null;
    });
  return saltGeneration;
}

/** PBKDF2 hash of `pin` under the stored per-install salt, returned as hex. */
export async function hashPin(pin: string): Promise<string> {
  const salt = await getSalt();
  return deriveKey(pin, salt, PBKDF2_ITERATIONS);
}

export function savePinHash(hash: string): void {
  storage.setString(PIN_KEY, hash);
}

export function clearPinHash(): void {
  storage.remove(PIN_KEY);
}

export function getPinHash(): string | null {
  return storage.getString(PIN_KEY);
}

/** A valid lock PIN is 4–6 digits. */
export function isValidPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin);
}

// --- Failed-attempt throttling -------------------------------------------------

export function getFailedAttempts(): number {
  const raw = storage.getString(ATTEMPTS_KEY);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export function recordFailedAttempt(): number {
  const next = getFailedAttempts() + 1;
  storage.setString(ATTEMPTS_KEY, String(next));
  if (next >= MAX_ATTEMPTS) {
    const excess = next - MAX_ATTEMPTS;
    const ms = Math.min(LOCKOUT_BASE_MS * Math.pow(2, excess), LOCKOUT_CAP_MS);
    storage.setObject(WAIT_KEY, { from: uptimeMs(), ms });
  }
  return next;
}

export function resetFailedAttempts(): void {
  storage.remove(ATTEMPTS_KEY);
  storage.remove(WAIT_KEY);
  storage.remove(OLD_WAIT_KEY);
}

export function getLockoutRemainingMs(): number {
  const wait = storage.getObject<{ from: number; ms: number }>(WAIT_KEY);
  if (!wait) return 0;
  const now = uptimeMs();
  if (now < wait.from) {
    // The phone was restarted: its running time began again, so the wait does.
    storage.setObject(WAIT_KEY, { from: now, ms: wait.ms });
    return wait.ms;
  }
  return Math.max(0, wait.from + wait.ms - now);
}

/** True while the lock is in a temporary backoff window. */
export function isLockedOut(): boolean {
  return getLockoutRemainingMs() > 0;
}
