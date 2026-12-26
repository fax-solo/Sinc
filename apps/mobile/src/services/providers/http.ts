/**
 * Tiny HTTP helper for third-party provider calls. Every provider request uses
 * `providerFetch`/`providerFetchText` so timeouts and error handling stay
 * uniform. Results are never sent to our own servers.
 *
 * On Android the request goes through the `SincHttp` native bridge: React
 * Native's own networking always stamps `User-Agent: okhttp/4.x`, and
 * Cloudflare-fronted providers (LRCLIB) answer that with HTTP 520, which the
 * bridge avoids by sending the provider's real `User-Agent`. Elsewhere — and in
 * tests — it falls back to the global `fetch`.
 */
import { nativeBridge } from '../native';

const TIMEOUT_MS = 10_000;

/**
 * Machine-readable failure classes. The search engine maps these onto the
 * `ProviderOutcomeStatus` values shown to the UI; a provider failure is never
 * turned into an empty result list.
 */
export type ProviderErrorKind =
  | 'timeout'
  | 'network'
  | 'rate_limited'
  | 'unavailable'
  | 'auth_required'
  | 'invalid_response'
  | 'aborted';

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly kind: ProviderErrorKind = 'network',
    public readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'network' || this.kind === 'rate_limited';
  }
}

function kindForStatus(status: number): ProviderErrorKind {
  if (status === 401 || status === 403) return 'auth_required';
  if (status === 429) return 'rate_limited';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'unavailable';
  // Other 4xx responses are permanent for this request (bad id, gone, etc.).
  return 'unavailable';
}

function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  const date = Date.parse(trimmed);
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 60_000));
  return undefined;
}

export async function providerFetchJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs: number = TIMEOUT_MS
): Promise<T> {
  const response = await providerFetch(url, init, timeoutMs);
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new ProviderError(
      'Provider response could not be read',
      response.status,
      'invalid_response'
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderError(
      'Provider returned malformed JSON',
      response.status,
      'invalid_response'
    );
  }
}

export async function providerFetchText(
  url: string,
  init?: RequestInit,
  timeoutMs: number = TIMEOUT_MS
): Promise<string> {
  const response = await providerFetch(url, init, timeoutMs);
  return response.text();
}

function headerValue(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (!headers) return undefined;
  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return match?.[1];
  }
  const entry = Object.entries(headers as Record<string, string>).find(
    ([key]) => key.toLowerCase() === name.toLowerCase()
  );
  return entry?.[1];
}

/** Headers the bridge takes as arguments, or sets itself. */
const BRIDGE_OWNED_HEADERS = new Set(['user-agent', 'accept', 'accept-encoding']);

/** Every other header the caller set, or undefined when there is none. */
function extraHeaders(init: RequestInit | undefined): Record<string, string> | undefined {
  const headers = init?.headers;
  if (!headers) return undefined;
  const entries = (
    Array.isArray(headers) ? headers : Object.entries(headers as Record<string, string>)
  ).filter(([name]) => !BRIDGE_OWNED_HEADERS.has((name ?? '').toLowerCase()));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const DEFAULT_USER_AGENT = 'Sinc/1.0 (music player)';

async function nativeFetch(
  url: string,
  init?: RequestInit,
  timeoutMs: number = TIMEOUT_MS
): Promise<Response | null> {
  const http = nativeBridge.http;
  if (!http?.available()) return null;
  const isPost = init?.method?.toUpperCase() === 'POST';
  if (isPost && !http.post) {
    throw new ProviderError('This build cannot send this request', 0, 'unavailable');
  }
  // Route every provider request through the native bridge when linked, even
  // when the caller passed no User-Agent (iTunes/Deezer). Falling back to RN's
  // fetch stamps `okhttp/4.x`, which Cloudflare-fronted APIs answer with 520.
  const userAgent = headerValue(init, 'User-Agent') ?? DEFAULT_USER_AGENT;
  try {
    const accept = headerValue(init, 'Accept');
    const result =
      isPost && http.post
        ? await http.post(
            url,
            userAgent,
            accept,
            timeoutMs,
            extraHeaders(init),
            typeof init?.body === 'string' ? init.body : ''
          )
        : await http.get(url, userAgent, accept, timeoutMs, extraHeaders(init));
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => JSON.parse(result.body) as unknown,
      text: async () => result.body,
    } as Response;
  } catch {
    if (init?.signal?.aborted) {
      throw new ProviderError('Provider request aborted', 0, 'aborted');
    }
    // The native bridge reports timeouts as a rejected promise, but does not
    // expose a machine-readable reason. Treat it as a retryable network error.
    throw new ProviderError('Provider request failed', 0, 'network');
  }
}

async function providerFetch(
  url: string,
  init?: RequestInit,
  timeoutMs: number = TIMEOUT_MS
): Promise<Response> {
  if (init?.signal?.aborted) {
    throw new ProviderError('Provider request aborted', 0, 'aborted');
  }

  const native = await nativeFetch(url, init, timeoutMs);
  if (native) {
    if (!native.ok) {
      throw new ProviderError(
        `Provider request failed (${native.status})`,
        native.status,
        kindForStatus(native.status)
      );
    }
    return native;
  }

  const timeoutController = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);

  let combinedSignal: AbortSignal;
  let abortCleanup: (() => void) | undefined;

  if (init?.signal) {
    const signalAny = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal })
      .any;
    if (typeof signalAny === 'function') {
      combinedSignal = signalAny([init.signal, timeoutController.signal]);
    } else {
      const bridgeController = new AbortController();
      const onAbort = () => bridgeController.abort();
      init.signal.addEventListener('abort', onAbort, { once: true });
      timeoutController.signal.addEventListener('abort', onAbort, { once: true });
      abortCleanup = () => {
        init.signal?.removeEventListener('abort', onAbort);
        timeoutController.signal.removeEventListener('abort', onAbort);
      };
      combinedSignal = bridgeController.signal;
    }
  } else {
    combinedSignal = timeoutController.signal;
  }

  try {
    const response = await fetch(url, { ...init, signal: combinedSignal });
    if (!response.ok) {
      const retryAfter = parseRetryAfter(
        (response as Response & { headers?: Headers }).headers?.get?.('retry-after')
      );
      throw new ProviderError(
        `Provider request failed (${response.status})`,
        response.status,
        kindForStatus(response.status),
        retryAfter
      );
    }
    return response;
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if (init?.signal?.aborted) {
      throw new ProviderError('Provider request aborted', 0, 'aborted');
    }
    if (timedOut) {
      throw new ProviderError('Provider request timed out', 0, 'timeout');
    }
    throw new ProviderError('Provider request failed', 0, 'network');
  } finally {
    clearTimeout(timeout);
    abortCleanup?.();
  }
}
