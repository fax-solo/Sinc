import { ProviderError, providerFetchJson } from './http';

export const LYRICS_USER_AGENT = 'Sinc/1.0 (music player)';

const TRIES = 3;
const WAIT_MS = 1_500;
const MAX_WAIT_MS = 8_000;

/** Free services refuse (429) what comes too quickly: wait as told, then ask again. */
export async function askPatiently<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await providerFetchJson<T>(url, init, timeoutMs);
    } catch (error) {
      if (!(error instanceof ProviderError) || error.status !== 429 || attempt >= TRIES) {
        throw error;
      }
      const wait = Math.min(error.retryAfterMs ?? WAIT_MS * attempt, MAX_WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
