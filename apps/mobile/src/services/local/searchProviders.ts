/**
 * Provider request plumbing for catalog search.
 *
 * Extracted from searchEngine: shared in-flight requests, per-caller
 * cancellation, two-layer provider caching, outcomes and status summaries.
 */
import {
  isSuccessStatus,
  type MusicProviderId,
  type ProviderOutcome,
  type ProviderOutcomeStatus,
} from '@sinc/shared';
import { PROVIDER_CACHE_TTL_MS, getProviderCache, setProviderCache } from '../providers/cache';
import { ProviderError } from '../providers/http';
import type { ProviderStatusSummary } from './searchTypes';

const inFlight = new Map<string, Promise<unknown>>();

function shared<T>(key: string, task: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = task().finally(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

/**
 * Races a shared promise against the caller's signal. Aborting one caller
 * rejects only that caller; the shared request keeps running and still fills
 * the cache for the next query.
 */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new ProviderError('Provider request aborted', 0, 'aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new ProviderError('Provider request aborted', 0, 'aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

async function cachedCall<T>(
  provider: MusicProviderId,
  key: string,
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<{ data: T; fromCache: boolean }> {
  const cached = getProviderCache<T>(provider, key);
  if (cached) return { data: cached.data, fromCache: true };
  const data = await abortable(shared(`${provider}:${key}`, task), signal);
  setProviderCache(provider, key, data, PROVIDER_CACHE_TTL_MS[provider]);
  return { data, fromCache: false };
}

function statusFor(error: ProviderError): ProviderOutcomeStatus {
  switch (error.kind) {
    case 'rate_limited':
      return 'RATE_LIMITED';
    case 'timeout':
    case 'aborted':
      return 'TIMEOUT';
    case 'auth_required':
      return 'AUTH_REQUIRED';
    case 'invalid_response':
      return 'INVALID_RESPONSE';
    case 'unavailable':
      return 'UNAVAILABLE';
    default:
      return 'NETWORK_ERROR';
  }
}

export function callList<T>(
  provider: MusicProviderId,
  key: string,
  task: () => Promise<T[]>,
  signal?: AbortSignal
): Promise<ProviderOutcome<T[]>> {
  const started = Date.now();
  return cachedCall(provider, key, task, signal)
    .then<ProviderOutcome<T[]>>(({ data, fromCache }) => ({
      provider,
      status: data.length > 0 ? 'SUCCESS_WITH_RESULTS' : 'SUCCESS_EMPTY',
      data,
      fromCache,
      latencyMs: Date.now() - started,
    }))
    .catch<ProviderOutcome<T[]>>((error: unknown) => {
      const err =
        error instanceof ProviderError
          ? error
          : new ProviderError(
              error instanceof Error ? error.message : 'Provider request failed',
              0,
              'network'
            );
      return {
        provider,
        status: statusFor(err),
        data: [],
        error: {
          message: err.message,
          retryable: err.retryable,
          status: err.status,
          retryAfterMs: err.retryAfterMs,
        },
        latencyMs: Date.now() - started,
      };
    });
}

const STATUS_SEVERITY: ProviderOutcomeStatus[] = [
  'AUTH_REQUIRED',
  'RATE_LIMITED',
  'TIMEOUT',
  'NETWORK_ERROR',
  'UNAVAILABLE',
  'INVALID_RESPONSE',
];

export function summarizeOutcomes(
  outcomes: ReadonlyArray<ProviderOutcome<unknown>>
): Record<string, ProviderStatusSummary> {
  const byProvider = new Map<MusicProviderId, ProviderOutcome<unknown>[]>();
  for (const outcome of outcomes) {
    const list = byProvider.get(outcome.provider) ?? [];
    list.push(outcome);
    byProvider.set(outcome.provider, list);
  }

  const summary: Record<string, ProviderStatusSummary> = {};
  for (const [provider, list] of byProvider) {
    const successes = list.filter((outcome) => isSuccessStatus(outcome.status));
    const failures = list.filter((outcome) => !isSuccessStatus(outcome.status));
    if (successes.length > 0) {
      const hasResults = successes.some((outcome) => outcome.status === 'SUCCESS_WITH_RESULTS');
      summary[provider] = {
        status: hasResults ? 'SUCCESS_WITH_RESULTS' : 'SUCCESS_EMPTY',
        error: failures[0]?.error?.message,
        fromCache: successes.every((outcome) => outcome.fromCache),
      };
    } else {
      const status =
        [...failures]
          .map((outcome) => outcome.status)
          .sort((a, b) => STATUS_SEVERITY.indexOf(a) - STATUS_SEVERITY.indexOf(b))[0] ??
        'UNAVAILABLE';
      summary[provider] = { status, error: failures[0]?.error?.message };
    }
  }
  return summary;
}

/** Clears the in-flight map; used by tests between search cases. */
export function resetSearchProviderInFlight(): void {
  inFlight.clear();
}
