/**
 * ListenBrainz discovery adapter (public, account-free).
 *
 * Uses the public similar-recordings dataset at labs.api.listenbrainz.org,
 * verified December 2026. No user token is required and no listening history
 * is uploaded. Personalized user recommendations are intentionally not
 * implemented yet.
 *
 * ListenBrainz asks clients to stay at or below one request per second and to
 * send a meaningful User-Agent.
 */
import { getProviderCache, setProviderCache, PROVIDER_CACHE_TTL_MS } from './cache';
import { ProviderError, providerFetchJson } from './http';
import { createRateLimiter } from './rateLimit';

const BASE_URL = 'https://labs.api.listenbrainz.org';
const USER_AGENT = 'Sinc/0.4.1 ( https://github.com/fax-solo/Sinc )';

/** Verified algorithm identifier from the public dataset hoster. */
export const DEFAULT_SIMILARITY_ALGORITHM =
  'session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30';

const limiter = createRateLimiter({ minIntervalMs: 1050 });

export interface ListenBrainzSimilarRecording {
  recordingMbid: string;
  recordingName: string;
  artistName: string;
  releaseName?: string;
  releaseMbid?: string;
  coverArtReleaseMbid?: string;
  score: number;
}

interface RawSimilarRecording {
  recording_mbid?: string;
  recording_name?: string;
  artist_credit_name?: string;
  release_name?: string;
  release_mbid?: string;
  caa_release_mbid?: string;
  score?: number;
  reference_mbid?: string;
}

const inFlight = new Map<string, Promise<unknown>>();

function normalize(row: RawSimilarRecording): ListenBrainzSimilarRecording | null {
  if (!row.recording_mbid) return null;
  return {
    recordingMbid: row.recording_mbid,
    recordingName: row.recording_name ?? 'Unknown Recording',
    artistName: row.artist_credit_name ?? 'Unknown Artist',
    releaseName: row.release_name,
    releaseMbid: row.release_mbid,
    coverArtReleaseMbid: row.caa_release_mbid,
    score: typeof row.score === 'number' ? row.score : 0,
  };
}

export const listenBrainz = {
  /**
   * Recordings similar to a MusicBrainz recording. Returns [] when the public
   * dataset has no neighbours; throws only when the request itself failed.
   */
  async getSimilarRecordings(
    recordingMbid: string,
    limit = 20,
    algorithm: string = DEFAULT_SIMILARITY_ALGORITHM
  ): Promise<ListenBrainzSimilarRecording[]> {
    const mbid = recordingMbid.trim();
    if (!mbid) return [];
    const key = `${algorithm}:${mbid}`;
    const cached = getProviderCache<ListenBrainzSimilarRecording[]>('listenbrainz', key);
    if (cached) return cached.data.slice(0, limit);

    let request = inFlight.get(key) as Promise<ListenBrainzSimilarRecording[]> | undefined;
    if (!request) {
      const url =
        `${BASE_URL}/similar-recordings/json?` +
        `recording_mbids=${encodeURIComponent(mbid)}` +
        `&algorithm=${encodeURIComponent(algorithm)}`;
      request = limiter
        .schedule(() =>
          providerFetchJson<RawSimilarRecording[]>(
            url,
            { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } },
            8000
          )
        )
        .then((rows) => {
          if (!Array.isArray(rows)) {
            throw new ProviderError(
              'ListenBrainz returned an unexpected payload',
              200,
              'invalid_response'
            );
          }
          const normalized = rows
            .map(normalize)
            .filter((row): row is ListenBrainzSimilarRecording => row !== null)
            .sort((a, b) => b.score - a.score);
          setProviderCache('listenbrainz', key, normalized, PROVIDER_CACHE_TTL_MS.listenbrainz, 40);
          return normalized;
        })
        .finally(() => {
          if (inFlight.get(key) === request) inFlight.delete(key);
        });
      inFlight.set(key, request);
    }
    const results = await request;
    return results.slice(0, limit);
  },
};

/** Cover Art Archive thumbnail for a similar-recording row, when known. */
export function coverArtUrl(entry: ListenBrainzSimilarRecording): string | undefined {
  if (!entry.coverArtReleaseMbid) return undefined;
  return `https://coverartarchive.org/release/${entry.coverArtReleaseMbid}/front-250`;
}

/** Resets in-flight deduplication (tests only). */
export function resetListenBrainzState(): void {
  inFlight.clear();
}
