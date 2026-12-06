/**
 * Provider capability model shared by every Sinc catalog, metadata,
 * recommendation and video source.
 *
 * A provider advertises only the capabilities it really implements. There are
 * no placeholder methods that return empty arrays: callers check
 * `hasCapability()` before invoking an adapter.
 */

export type MusicProviderId =
  'itunes' | 'deezer' | 'audius' | 'musicbrainz' | 'listenbrainz' | 'youtube';

/** What a provider contributes to the app. */
export type ProviderRole = 'catalog' | 'metadata' | 'recommendation' | 'video';

/** Authentication requirements. */
export type ProviderAuth =
  'none' | 'optional-api-key' | 'required-api-key' | 'optional-user-account';

/** Operations an adapter can actually perform. */
export type ProviderCapability =
  | 'searchTracks'
  | 'searchArtists'
  | 'searchAlbums'
  | 'searchPlaylists'
  | 'getTrack'
  | 'getArtist'
  | 'getAlbum'
  | 'getPlaylist'
  | 'getRecommendations'
  | 'searchVideos';

export interface ProviderRateLimits {
  /** Documented or conservative requests per second. */
  requestsPerSecond?: number;
  /** Sliding-window limit, e.g. Deezer's 50 requests / 5 seconds. */
  requestsPerWindow?: { count: number; windowMs: number };
  /** Daily quota, e.g. YouTube Data API search.list. */
  dailyQuota?: number;
  /** Human-readable note about the source of the limit. */
  notes?: string;
}

export interface ProviderDescriptor {
  id: MusicProviderId;
  displayName: string;
  role: ProviderRole;
  capabilities: readonly ProviderCapability[];
  auth: ProviderAuth;
  limits: ProviderRateLimits;
}

/**
 * Outcome of one provider call. These values are reported to the UI so a
 * failed provider can never masquerade as an empty result set.
 */
export type ProviderOutcomeStatus =
  | 'SUCCESS_WITH_RESULTS'
  | 'SUCCESS_EMPTY'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'UNAVAILABLE'
  | 'AUTH_REQUIRED'
  | 'INVALID_RESPONSE';

export interface ProviderErrorInfo {
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
  status?: number;
}

export interface ProviderOutcome<T> {
  provider: MusicProviderId;
  status: ProviderOutcomeStatus;
  data: T;
  error?: ProviderErrorInfo;
  fromCache?: boolean;
  latencyMs?: number;
}

export function hasCapability(
  descriptor: ProviderDescriptor,
  capability: ProviderCapability
): boolean {
  return descriptor.capabilities.includes(capability);
}

export function isSuccessStatus(status: ProviderOutcomeStatus): boolean {
  return status === 'SUCCESS_WITH_RESULTS' || status === 'SUCCESS_EMPTY';
}

/** True when every provider outcome is a failure (never treat that as "no results"). */
export function allProvidersFailed(outcomes: ReadonlyArray<ProviderOutcome<unknown>>): boolean {
  return outcomes.length > 0 && outcomes.every((outcome) => !isSuccessStatus(outcome.status));
}

/** True when at least one provider succeeded and at least one failed. */
export function hasPartialFailure(outcomes: ReadonlyArray<ProviderOutcome<unknown>>): boolean {
  const succeeded = outcomes.some((outcome) => isSuccessStatus(outcome.status));
  const failed = outcomes.some((outcome) => !isSuccessStatus(outcome.status));
  return succeeded && failed;
}
