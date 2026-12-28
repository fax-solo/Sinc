/**
 * Saved artist pages, for a second visit without waiting. They stay in memory
 * with the rest of the app's storage, so only the latest ones are kept.
 */
import { storage } from '../../utils/storage';

const PREFIX = 'hub:';
const INDEX = `${PREFIX}index`;
/** A page can be 150 KB, the numbers from Spotify and YouTube a few KB. */
export const MAX_PAGES = 30;
export const MAX_NUMBERS = 120;

let swept = false;

/** Keys from the oldest to the newest. */
function readIndex(): string[] {
  const saved = storage.getObject<unknown>(INDEX);
  return Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : [];
}

/** `kind` is what the key starts with; each kind has its own limit. */
export function savePage(kind: string, key: string, value: unknown, max: number): void {
  const id = kind + key;
  const index = [...readIndex().filter((saved) => saved !== id), id];
  const sameKind = index.filter((saved) => saved.startsWith(kind));
  const surplus = new Set(sameKind.slice(0, Math.max(0, sameKind.length - max)));
  const kept = index.filter((saved) => !surplus.has(saved));
  if (!swept) {
    swept = true;
    // Up to 0.6.0 nothing was ever removed, and there was no index.
    const known = new Set([...kept, INDEX]);
    for (const saved of storage.keys()) {
      if (saved.startsWith(PREFIX) && !known.has(saved)) surplus.add(saved);
    }
  }
  if (surplus.size > 0) storage.removeAll([...surplus]);
  storage.setObject(id, value);
  storage.setObject(INDEX, kept);
}

export function resetPageCacheForTests(): void {
  swept = false;
}
