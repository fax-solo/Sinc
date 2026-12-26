/**
 * Short-lived memory of Canvas failures.
 *
 * A permanently unavailable video must not be resolved on every screen open,
 * and a decode error must not be retried in a tight loop. Shared by the
 * playback hook (resolution/decode failures) and the download pipeline (so a
 * freshly downloaded Canvas clears the memory immediately).
 */
export const CANVAS_FAILURE_TTL_MS = 5 * 60 * 1000;

const failedAt = new Map<string, number>();
const forgottenListeners = new Set<(key: string) => void>();

export function canvasRecentlyFailed(key: string, now = Date.now()): boolean {
  const at = failedAt.get(key);
  if (at === undefined) return false;
  if (now - at >= CANVAS_FAILURE_TTL_MS) {
    failedAt.delete(key);
    return false;
  }
  return true;
}

export function markCanvasFailed(key: string, now = Date.now()): void {
  if (key) failedAt.set(key, now);
}

export function forgetCanvasFailure(key: string): void {
  if (!failedAt.delete(key)) return;
  for (const listener of [...forgottenListeners]) listener(key);
}

/** Tells an open screen that a song it gave up on has a Canvas after all. */
export function onCanvasFailureForgotten(listener: (key: string) => void): () => void {
  forgottenListeners.add(listener);
  return () => {
    forgottenListeners.delete(listener);
  };
}

export function resetCanvasFailureCacheForTests(): void {
  failedAt.clear();
}
