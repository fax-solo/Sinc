/**
 * A callback that keeps its identity and always runs the latest version of
 * itself. Lists pass a new closure for every row on every render; with this a
 * memoized row can ignore that and still never act on old data.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';

export function useStableCallback<Args extends unknown[]>(
  callback: (...args: Args) => void
): (...args: Args) => void;
export function useStableCallback<Args extends unknown[]>(
  callback: ((...args: Args) => void) | undefined
): ((...args: Args) => void) | undefined;
export function useStableCallback<Args extends unknown[]>(
  callback: ((...args: Args) => void) | undefined
): ((...args: Args) => void) | undefined {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  });
  const stable = useCallback((...args: Args) => latest.current?.(...args), []);
  return callback ? stable : undefined;
}
