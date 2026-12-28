import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRateLimiter, type QueueOptions, type RateLimiterOptions } from './rateLimit';

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => vi.useRealTimers());

/** Requests that take `takesMs`, and when each of them was sent. */
function setUp(options: RateLimiterOptions, takesMs = 1_000) {
  const limiter = createRateLimiter(options);
  const t0 = Date.now();
  const sent: Array<[string, number]> = [];
  const ask = (name: string, queue?: QueueOptions) => {
    const answer = limiter.schedule(async () => {
      sent.push([name, Date.now() - t0]);
      await new Promise((resolve) => setTimeout(resolve, takesMs));
      return name;
    }, queue);
    answer.catch(() => undefined);
    return answer;
  };
  return { ask, sent };
}

describe('createRateLimiter', () => {
  it('sends requests side by side, up to the limit', async () => {
    const { ask, sent } = setUp({ maxConcurrent: 2 });
    for (const name of ['a', 'b', 'c']) void ask(name);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent).toEqual([
      ['a', 0],
      ['b', 0],
      ['c', 1_000],
    ]);
  });

  it('sends one at a time unless told otherwise, and spaces the starts', async () => {
    const { ask, sent } = setUp({ minIntervalMs: 300 }, 100);
    for (const name of ['a', 'b', 'c']) void ask(name);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent.map(([, at]) => at)).toEqual([0, 300, 600]);
  });

  it('keeps going after a failure', async () => {
    const limiter = createRateLimiter({});
    await expect(limiter.schedule(() => Promise.reject(new Error('down')))).rejects.toThrow('down');
    await expect(limiter.schedule(async () => 'up')).resolves.toBe('up');
  });

  it('lets a search pass the background work, inside the window', async () => {
    const { ask, sent } = setUp({
      maxPerWindow: { count: 3, windowMs: 5_000 },
      maxConcurrent: 2,
      urgentReserve: 1,
    });
    for (const name of ['home1', 'home2', 'home3']) void ask(name);
    void ask('search1', { urgent: true });
    void ask('search2', { urgent: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toEqual([
      ['home1', 0],
      ['home2', 0],
      ['search1', 0],
      ['search2', 5_000],
      ['home3', 5_000],
    ]);
  });

  it('never sends what nobody waits for any more', async () => {
    const { ask, sent } = setUp({ minIntervalMs: 3_000 });
    const old = new AbortController();
    void ask('first');
    const typed = ask('esp', { urgent: true, signal: old.signal });
    void ask('espresso', { urgent: true });
    old.abort();
    await expect(typed).rejects.toMatchObject({ kind: 'aborted' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent.map(([name]) => name)).toEqual(['first', 'espresso']);
  });

  it('tells a search at once when the wait would be too long', async () => {
    const { ask } = setUp({ maxPerWindow: { count: 1, windowMs: 60_000 }, maxWaitMs: 7_000 });
    void ask('a');
    const search = ask('b', { urgent: true });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(search).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
