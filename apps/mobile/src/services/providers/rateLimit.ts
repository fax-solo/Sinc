/**
 * Per-provider request scheduler.
 *
 * Enforces either a minimum spacing between requests (MusicBrainz/ListenBrainz
 * 1 req/s, iTunes ~20/min) or a sliding-window cap (Deezer 50 req/5s).
 *
 * Only the starts are spaced. Waiting for every answer before sending the next
 * request made one slow connection hold up the whole app: a search stood in
 * line behind the forty requests of Home. `maxConcurrent` says how many may be
 * on their way at once.
 *
 * Something the listener is looking at (`urgent`) goes before work in the
 * background, and what nobody waits for any more is never sent.
 */
import { ProviderError } from './http';

export interface QueueOptions {
  /** The listener is waiting for this right now. */
  urgent?: boolean;
  /** Aborted when nobody wants the answer; a request already sent goes on. */
  signal?: AbortSignal;
}

export interface RateLimiterOptions {
  minIntervalMs?: number;
  maxPerWindow?: { count: number; windowMs: number };
  /** Requests on their way at once; one unless set. */
  maxConcurrent?: number;
  /**
   * Lets urgent requests skip the spacing and `maxConcurrent`, and keeps this
   * many places of every window free for them.
   */
  urgentReserve?: number;
  /** Urgent requests fail instead of waiting longer than this. */
  maxWaitMs?: number;
  /** Injectable for deterministic tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RateLimiter {
  schedule<T>(task: () => Promise<T>, queue?: QueueOptions): Promise<T>;
  /** Forgets earlier requests (used between tests). */
  reset(): void;
}

interface Job {
  urgent: boolean;
  start: () => Promise<void>;
  fail: (error: ProviderError) => void;
}

const registry: RateLimiter[] = [];

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const maxConcurrent = options.maxConcurrent ?? 1;
  const hasFastLane = options.urgentReserve !== undefined;
  const starts: number[] = [];
  let lastStart: number | null = null;
  let running = 0;
  let queue: Job[] = [];
  let wakeAt = Number.POSITIVE_INFINITY;
  let generation = 0;

  function waitFor(urgent: boolean, current: number): number {
    const fast = urgent && hasFastLane;
    let wait = 0;
    if (options.minIntervalMs && lastStart !== null && !fast) {
      wait = lastStart + options.minIntervalMs - current;
    }
    if (options.maxPerWindow) {
      const { count, windowMs } = options.maxPerWindow;
      while (starts.length > 0 && (starts[0] ?? 0) <= current - windowMs) starts.shift();
      const allowed = Math.max(1, urgent ? count : count - (options.urgentReserve ?? 0));
      if (starts.length >= allowed) {
        const blocking = starts[starts.length - allowed] ?? current;
        wait = Math.max(wait, blocking + windowMs - current);
      }
    }
    return Math.max(0, wait);
  }

  function wakeIn(ms: number): void {
    const at = now() + ms;
    // An earlier wake-up looks at the whole queue anyway.
    if (at >= wakeAt) return;
    wakeAt = at;
    const mine = generation;
    void sleep(ms).then(() => {
      if (mine !== generation) return;
      if (wakeAt === at) wakeAt = Number.POSITIVE_INFINITY;
      pump();
    });
  }

  function start(job: Job): void {
    queue = queue.filter((other) => other !== job);
    const startedAt = now();
    lastStart = startedAt;
    if (options.maxPerWindow) starts.push(startedAt);
    running += 1;
    const mine = generation;
    void job.start().then(() => {
      if (mine !== generation) return;
      running -= 1;
      pump();
    });
  }

  /** Sends everything that may go now, urgent requests first. */
  function pump(): void {
    for (;;) {
      const job = queue.find((other) => other.urgent) ?? queue[0];
      if (!job) return;
      if (running >= maxConcurrent && !(job.urgent && hasFastLane)) return;
      const wait = waitFor(job.urgent, now());
      if (wait <= 0) {
        start(job);
      } else if (job.urgent && options.maxWaitMs !== undefined && wait > options.maxWaitMs) {
        queue = queue.filter((other) => other !== job);
        job.fail(new ProviderError('Provider rate limit queue is full', 429, 'rate_limited', wait));
      } else {
        wakeIn(wait);
        return;
      }
    }
  }

  const limiter: RateLimiter = {
    schedule<T>(task: () => Promise<T>, wanted: QueueOptions = {}): Promise<T> {
      const { urgent = false, signal } = wanted;
      return new Promise<T>((resolve, reject) => {
        const drop = (): void => {
          queue = queue.filter((other) => other !== job);
          reject(new ProviderError('Provider request aborted', 0, 'aborted'));
        };
        const job: Job = {
          urgent,
          start: async () => {
            signal?.removeEventListener('abort', drop);
            try {
              resolve(await task());
            } catch (error) {
              reject(error);
            }
          },
          fail: (error) => {
            signal?.removeEventListener('abort', drop);
            reject(error);
          },
        };
        if (signal?.aborted) {
          drop();
          return;
        }
        signal?.addEventListener('abort', drop, { once: true });
        queue.push(job);
        pump();
      });
    },
    reset(): void {
      generation += 1;
      starts.length = 0;
      lastStart = null;
      running = 0;
      queue = [];
      wakeAt = Number.POSITIVE_INFINITY;
    },
  };
  registry.push(limiter);
  return limiter;
}

/** Resets every limiter created in this process (tests only). */
export function resetAllRateLimiters(): void {
  for (const limiter of registry) limiter.reset();
}
