/**
 * Artist search for onboarding.
 *
 * Reuses the existing provider clients (iTunes first because it enriches
 * artists with artwork, Deezer as the fallback). Every provider call has a hard
 * deadline and can be aborted, so a slow rate limiter or an offline network can
 * never hold the onboarding step hostage: the UI always offers "continue
 * without artists".
 */
import type { CanonicalArtist } from '@sinc/shared';
import { deezer } from '../../services/providers/deezer';
import { itunes } from '../../services/providers/itunes';

export interface OnboardingArtist {
  id: string;
  name: string;
  artworkUrl?: string;
}

export const ARTIST_SEARCH_TIMEOUT_MS = 6000;
export const MAX_ARTIST_RESULTS = 20;

interface ArtistSearchProvider {
  searchArtists(
    query: string,
    limit?: number,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<CanonicalArtist[]>;
}

/** Case-insensitive by name; keeps the first entry but fills in artwork. */
export function toOnboardingArtists(artists: readonly CanonicalArtist[]): OnboardingArtist[] {
  const byName = new Map<string, OnboardingArtist>();
  for (const artist of artists) {
    const name = artist?.name?.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const existing = byName.get(key);
    if (existing) {
      if (!existing.artworkUrl && artist.artworkUrl) existing.artworkUrl = artist.artworkUrl;
      continue;
    }
    byName.set(key, {
      id: artist.id || key,
      name,
      ...(artist.artworkUrl ? { artworkUrl: artist.artworkUrl } : {}),
    });
  }
  return [...byName.values()];
}

export interface ArtistSearchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  limit?: number;
}

/**
 * Runs one provider with a hard deadline. The provider gets an abort signal so
 * an in-flight request is cancelled, and the returned promise rejects at the
 * deadline even if the provider (for example its rate limiter) ignores it.
 */
async function searchProvider(
  provider: ArtistSearchProvider,
  query: string,
  limit: number,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<CanonicalArtist[]> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', forwardAbort);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Artist search timed out'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      provider.searchArtists(query, limit, { signal: controller.signal, timeoutMs }),
      deadline,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Resolves artist suggestions for a query. Returns [] when providers answered
 * but had no matches; rejects only when every provider failed (the caller
 * shows a retryable error and can still continue).
 */
export async function searchOnboardingArtists(
  query: string,
  options: ArtistSearchOptions = {}
): Promise<OnboardingArtist[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const { signal, timeoutMs = ARTIST_SEARCH_TIMEOUT_MS, limit = MAX_ARTIST_RESULTS } = options;
  const providers: ArtistSearchProvider[] = [itunes, deezer];
  const failures: unknown[] = [];

  for (const provider of providers) {
    try {
      const results = await searchProvider(provider, trimmed, limit, signal, timeoutMs);
      const mapped = toOnboardingArtists(results);
      if (mapped.length > 0) return mapped;
    } catch (error) {
      // An abort is a deliberate cancellation, not a provider outage: stop
      // immediately instead of trying the next provider.
      if (signal?.aborted) throw error;
      failures.push(error);
    }
  }

  if (failures.length === providers.length) {
    throw failures[failures.length - 1];
  }
  return [];
}
