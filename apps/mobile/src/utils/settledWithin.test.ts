import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hasFailed, settledWithin } from './settledWithin';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('ends with the work, also when it fails', async () => {
  await settledWithin(Promise.resolve(1), 1000);
  await settledWithin(Promise.reject(new Error('offline')), 1000);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not wait forever', async () => {
  const done = vi.fn();
  void settledWithin(new Promise(() => undefined), 1000).then(done);
  await vi.advanceTimersByTimeAsync(999);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toHaveBeenCalled();
});

it('sees a failure in a result as well as a thrown one', async () => {
  expect(await hasFailed(Promise.reject(new Error('offline')))).toBe(true);
  expect(await hasFailed(Promise.resolve({ isError: true }))).toBe(true);
  expect(await hasFailed(Promise.resolve([{ isError: false }, { isError: true }]))).toBe(true);
  expect(await hasFailed(Promise.resolve([{ isError: false }, undefined]))).toBe(false);
});
