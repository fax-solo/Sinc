/**
 * Per-provider request scheduler.
 *
 * Enforces either a minimum spacing between requests (MusicBrainz/ListenBrainz
 * 1 req/s, iTunes ~20/min) or a sliding-window cap (Deezer 50 req/5s), and
 * serializes calls so a burst of search categories cannot exceed the limit.
 *
 * When the queue wait would exceed `maxWaitMs` the call fails fast with a
 * RATE_LIMITED provider error instead of blocking the UI for seconds. Callers
 * can then show partial results.
 */
import { ProviderError } from './http';

export interface RateLimiterOptions {
  minIntervalMs?: number;
  maxPerWindow?: { count: number; windowMs: number };
  /** Fail fast instead of waiting longer than this. */
  maxWaitMs?: number;
  /** Injectable for deterministic tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RateLimiter {
  schedule<T>(task: () => Promise<T>): Promise<T>;
  /** Clears queued timestamps (used between tests). */
  reset(): void;
}

const registry: RateLimiter[] = [];

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const timestamps: number[] = [];
  let lastStart = 0;
  let tail: Promise<void> = Promise.resolve();

  function prune(current: number): void {
    if (!options.maxPerWindow) return;
    const cutoff = current - options.maxPerWindow.windowMs;
    while (timestamps.length > 0 && (timestamps[0] ?? 0) <= cutoff) timestamps.shift();
  }

  function requiredWait(current: number): number {
    let wait = 0;
    if (options.minIntervalMs && lastStart > 0) {
      wait = Math.max(wait, lastStart + options.minIntervalMs - current);
    }
    if (options.maxPerWindow) {
      prune(current);
      if (timestamps.length >= options.maxPerWindow.count) {
        const oldest = timestamps[0] ?? current;
        wait = Math.max(wait, oldest + options.maxPerWindow.windowMs - current);
      }
    }
    return Math.max(0, wait);
  }

  async function run<T>(task: () => Promise<T>): Promise<T> {
    const wait = requiredWait(now());
    if (wait > 0) {
      if (options.maxWaitMs !== undefined && wait > options.maxWaitMs) {
        throw new ProviderError('Provider rate limit queue is full', 429, 'rate_limited', wait);
      }
      await sleep(wait);
    }
    const startedAt = now();
    lastStart = startedAt;
    if (options.maxPerWindow) timestamps.push(startedAt);
    return task();
  }

  const limiter: RateLimiter = {
    schedule<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(
        () => run(task),
        () => run(task)
      );
      tail = result.then(
        () => undefined,
        () => undefined
      );
      return result;
    },
    reset(): void {
      timestamps.length = 0;
      lastStart = 0;
      tail = Promise.resolve();
    },
  };
  registry.push(limiter);
  return limiter;
}

/** Resets every limiter created in this process (tests only). */
export function resetAllRateLimiters(): void {
  for (const limiter of registry) limiter.reset();
}
