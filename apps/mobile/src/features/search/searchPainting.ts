/**
 * When the search page may repaint. Every provider answers at its own moment,
 * and showing each answer made one search look like three: the same songs came
 * up again and again in another order.
 */
import type { SearchResults } from '../../api/music';
import { countSearchRows } from './searchCachePolicy';

/** Most searches are complete by now, and then paint exactly once. */
export const EARLY_PAINT_MS = 900;

/** Shows at most one unfinished answer, and only when the search takes long. */
export function createEarlyPaint(
  paint: (partial: SearchResults) => void,
  delayMs = EARLY_PAINT_MS
): { offer: (partial: SearchResults) => void; stop: () => void } {
  let latest: SearchResults | null = null;
  let due = false;
  let done = false;
  const tryPaint = (): void => {
    if (!due || done || !latest) return;
    done = true;
    paint(latest);
  };
  const timer = setTimeout(() => {
    due = true;
    tryPaint();
  }, delayMs);
  return {
    offer: (partial) => {
      latest = partial;
      tryPaint();
    },
    stop: () => {
      done = true;
      clearTimeout(timer);
    },
  };
}

/**
 * Results of the previous search that may stay up while this one loads: the
 * same words searched in full, or words that were typed on or partly deleted.
 */
export function resultsToKeep<T extends { pages: SearchResults[] }>(
  previous: T | undefined,
  previousKey: readonly unknown[] | undefined,
  query: string,
  type: string
): T | undefined {
  const [, before, beforeType] = previousKey ?? [];
  if (!previous || typeof before !== 'string' || beforeType !== type) return undefined;
  if (!before.startsWith(query) && !query.startsWith(before)) return undefined;
  return countSearchRows(previous.pages[0]) > 0 ? previous : undefined;
}
