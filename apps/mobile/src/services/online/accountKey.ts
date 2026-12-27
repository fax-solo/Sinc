import { deriveKey } from '../security/deriveKey';

/** Slow on purpose: this is what makes a leaked database hard to use. */
const ITERATIONS = 300_000;

export const MIN_PASSWORD_LENGTH = 8;

/**
 * What the server gets instead of the password. Changing anything here locks
 * every existing account out.
 */
export function accountKey(username: string, password: string): Promise<string> {
  const salt = Array.from(`sinc-account:${username.toLowerCase()}`, (char) =>
    char.charCodeAt(0).toString(16).padStart(2, '0')
  ).join('');
  // Plain letters only, so every phone turns the password into the same bytes.
  return deriveKey(encodeURIComponent(password.normalize('NFC')), salt, ITERATIONS);
}
