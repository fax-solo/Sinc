/**
 * PBKDF2-HMAC-SHA256 with the fastest provider at hand: the native SincCrypto
 * module, then WebCrypto, then plain JS so a missing module never locks anyone out.
 */
import { NativeModules } from 'react-native';
import { bytesToHex, pbkdf2Js } from './pbkdf2';

const KEY_BYTES = 32;

type NativePbkdf2 = (
  password: string,
  saltHex: string,
  iterations: number,
  keyBytes: number
) => Promise<string>;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function deriveKey(
  password: string,
  saltHex: string,
  iterations: number
): Promise<string> {
  const native = (NativeModules as { SincCrypto?: { pbkdf2?: unknown } }).SincCrypto;
  try {
    if (typeof native?.pbkdf2 === 'function') {
      const pbkdf2 = native.pbkdf2 as NativePbkdf2;
      const hex = await pbkdf2(password, saltHex, iterations, KEY_BYTES);
      if (typeof hex === 'string' && hex.length === KEY_BYTES * 2) return hex;
    }
  } catch {
    // fall through
  }
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.importKey === 'function' && typeof subtle.deriveBits === 'function') {
    const material = await subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations, hash: 'SHA-256' },
      material,
      KEY_BYTES * 8
    );
    return bytesToHex(new Uint8Array(bits));
  }
  return bytesToHex(pbkdf2Js(password, hexToBytes(saltHex), iterations, KEY_BYTES));
}
