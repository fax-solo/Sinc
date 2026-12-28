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
import type { QueueOptions } from '../providers/rateLimit';
import type { ProviderStatusSummary } from './searchTypes';

interface SharedRequest {
  answer: Promise<unknown>;
  waiting: number;
  abandoned: AbortController;
}

const inFlight = new Map<string, SharedRequest>();

/** The request under way for this key, or a new one that fills the cache. */
function shared<T>(
  provider: MusicProviderId,
  key: string,
  task: (queue: QueueOptions) => Promise<T>
): SharedRequest {
  const id = `${provider}:${key}`;
  const existing = inFlight.get(id);
  if (existing) return existing;
  const abandoned = new AbortController();
  const answer = task({ urgent: true, signal: abandoned.signal })
    .then((data) => {
      // Kept even when the search was replaced meanwhile: the next one with
      // the same words has it at once.
      setProviderCache(provider, key, data, PROVIDER_CACHE_TTL_MS[provider]);
      return data;
    })
    .finally(() => {
      if (inFlight.get(id) === request) inFlight.delete(id);
    });
  // Callers may all have left by the time it fails.
  answer.catch(() => undefined);
  const request: SharedRequest = { answer, waiting: 0, abandoned };
  inFlight.set(id, request);
  return request;
}

/** A request still in line is not sent once its last caller has left. */
function leave(request: SharedRequest): void {
  request.waiting -= 1;
  if (request.waiting > 0) return;
  // Typing on replaces one search with the next in the same moment, and that
  // one may want this very answer.
  setTimeout(() => {
    if (request.waiting === 0) request.abandoned.abort();
  }, 0);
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
  task: (queue: QueueOptions) => Promise<T>,
  signal?: AbortSignal
): Promise<{ data: T; fromCache: boolean }> {
  const cached = getProviderCache<T>(provider, key);
  if (cached) return { data: cached.data, fromCache: true };
  const request = shared(provider, key, task);
  request.waiting += 1;
  try {
    const data = await abortable(request.answer as Promise<T>, signal);
    return { data, fromCache: false };
  } finally {
    leave(request);
  }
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
  task: (queue: QueueOptions) => Promise<T[]>,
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
