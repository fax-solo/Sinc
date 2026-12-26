/**
 * Canvases found since the app started. A page that is opened again, or a song
 * that comes back, shows its Canvas at once instead of looking for it anew.
 */
export interface FoundCanvas {
  uri: string;
  provider?: string;
}

const MAX_FOUND = 60;
const found = new Map<string, FoundCanvas>();
const listeners = new Set<(key: string) => void>();
/** Videos that have already been on screen: they need no introduction. */
const seen = new Set<string>();

/**
 * Tells every page when a Canvas was found or stopped working. The mini player
 * and the Player show the same one, so neither may hold on to a dead copy.
 */
export function onCanvasChanged(listener: (key: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function foundCanvas(key: string, onlineEnabled: boolean): FoundCanvas | null {
  const canvas = found.get(key);
  if (!canvas) return null;
  return onlineEnabled || canvas.uri.startsWith('file:') ? canvas : null;
}

export function rememberCanvas(key: string, canvas: FoundCanvas): void {
  if (!key) return;
  if (found.get(key)?.uri === canvas.uri) return;
  found.delete(key);
  found.set(key, canvas);
  for (const listener of listeners) listener(key);
  const oldest = found.keys().next().value;
  if (found.size > MAX_FOUND && oldest !== undefined) forgetCanvas(oldest);
}

export function forgetCanvas(key: string): void {
  const canvas = found.get(key);
  if (!canvas) return;
  seen.delete(canvas.uri);
  found.delete(key);
  for (const listener of listeners) listener(key);
}

export function forgetAllCanvases(): void {
  for (const key of [...found.keys()]) forgetCanvas(key);
}

export function markCanvasSeen(uri: string): void {
  seen.add(uri);
}

export function canvasSeen(uri: string | null): boolean {
  return uri !== null && seen.has(uri);
}
