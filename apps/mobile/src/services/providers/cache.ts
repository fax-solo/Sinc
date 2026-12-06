/**
 * Provider-scoped TTL cache.
 *
 * Two layers:
 * - a bounded in-memory map for the current app session;
 * - an MMKV-backed index so repeat searches survive app restarts without
 *   network calls.
 *
 * Entries are namespaced per provider and versioned, so a provider response
 * shape change can be invalidated by bumping CACHE_VERSION without touching
 * unrelated providers.
 */
import { storage } from '../../utils/storage';

export const CACHE_VERSION = 'v1';
const KEY_PREFIX = `sinc.cache.provider:${CACHE_VERSION}`;
const INDEX_PREFIX = `sinc.cache.providerIndex:${CACHE_VERSION}`;

interface CacheEnvelope<T> {
  at: number;
  expiresAt: number;
  data: T;
}

export interface CacheHit<T> {
  data: T;
  at: number;
}

const MEMORY_LIMIT = 200;
const memory = new Map<string, CacheEnvelope<unknown>>();

function storageKey(namespace: string, key: string): string {
  return `${KEY_PREFIX}:${namespace}:${key}`;
}

function indexKey(namespace: string): string {
  return `${INDEX_PREFIX}:${namespace}`;
}

function readIndex(namespace: string): string[] {
  const raw = storage.getString(indexKey(namespace));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

function writeIndex(namespace: string, keys: string[]): void {
  storage.setString(indexKey(namespace), JSON.stringify(keys));
}

function readEnvelope<T>(key: string): CacheEnvelope<T> | null {
  const raw = storage.getString(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CacheEnvelope<T>;
    if (!parsed || typeof parsed.expiresAt !== 'number' || !('data' in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getProviderCache<T>(namespace: string, key: string): CacheHit<T> | null {
  const memoryKey = `${namespace}:${key}`;
  const inMemory = memory.get(memoryKey) as CacheEnvelope<T> | undefined;
  if (inMemory) {
    if (Date.now() > inMemory.expiresAt) {
      memory.delete(memoryKey);
    } else {
      return { data: inMemory.data, at: inMemory.at };
    }
  }

  const envelope = readEnvelope<T>(storageKey(namespace, key));
  if (!envelope) return null;
  if (Date.now() > envelope.expiresAt) {
    storage.remove(storageKey(namespace, key));
    return null;
  }
  // Rehydrate the memory layer on a disk hit.
  memory.set(memoryKey, envelope);
  if (memory.size > MEMORY_LIMIT) {
    const oldest = memory.keys().next().value;
    if (oldest) memory.delete(oldest);
  }
  return { data: envelope.data, at: envelope.at };
}

export function setProviderCache<T>(
  namespace: string,
  key: string,
  data: T,
  ttlMs: number,
  maxEntries = 40
): void {
  const envelope: CacheEnvelope<T> = { at: Date.now(), expiresAt: Date.now() + ttlMs, data };
  const memoryKey = `${namespace}:${key}`;
  memory.set(memoryKey, envelope);
  if (memory.size > MEMORY_LIMIT) {
    const oldest = memory.keys().next().value;
    if (oldest) memory.delete(oldest);
  }

  try {
    storage.setString(storageKey(namespace, key), JSON.stringify(envelope));
    const index = readIndex(namespace);
    const next = [key, ...index.filter((entry) => entry !== key)].slice(0, maxEntries);
    for (const evicted of index) {
      if (!next.includes(evicted)) storage.remove(storageKey(namespace, evicted));
    }
    writeIndex(namespace, next);
  } catch {
    // Caching is best-effort; a full disk must never break search.
  }
}

export function clearProviderCache(namespace: string): void {
  for (const key of [...memory.keys()]) {
    if (key.startsWith(`${namespace}:`)) memory.delete(key);
  }
  const index = readIndex(namespace);
  for (const key of index) storage.remove(storageKey(namespace, key));
  writeIndex(namespace, []);
}

const CACHE_NAMESPACES = [
  'itunes',
  'deezer',
  'audius',
  'musicbrainz',
  'listenbrainz',
  'youtube',
] as const;

/** Clears every provider namespace (used between tests). */
export function clearAllProviderCaches(): void {
  for (const namespace of CACHE_NAMESPACES) clearProviderCache(namespace);
}

/** TTLs chosen per provider based on how quickly their catalogs change. */
export const PROVIDER_CACHE_TTL_MS = {
  itunes: 30 * 60_000,
  deezer: 30 * 60_000,
  audius: 30 * 60_000,
  musicbrainz: 7 * 24 * 60 * 60_000,
  listenbrainz: 6 * 60 * 60_000,
  youtube: 24 * 60 * 60_000,
} as const;
