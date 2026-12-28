/**
 * Sinc-native artist statistics client.
 *
 * The shipped mobile build is fully on-device and has no account session, so
 * no client is configured here (`getArtistStatisticsClient()` returns null).
 * The Artist Hub must then treat Sinc's own followers/monthly listeners as
 * unavailable and show only provider-reported metrics.
 *
 * When a hosted build is connected to the Sinc backend, implement this
 * interface against:
 *   GET    /artists/:artistId/statistics
 *   GET    /artists/:artistId/follow-state
 *   POST   /artists/:artistId/follow
 *   DELETE /artists/:artistId/follow
 *
 * Local library follows must never be presented as global follower counts.
 */
import type { ArtistFollowState, ArtistStatisticsResponse } from '@sinc/shared';

export interface ArtistStatisticsClient {
  getStatistics(
    artistId: string,
    options?: { signal?: AbortSignal }
  ): Promise<ArtistStatisticsResponse | null>;
  getFollowState(
    artistId: string,
    options?: { signal?: AbortSignal }
  ): Promise<ArtistFollowState | null>;
  follow(artistId: string, artistName?: string): Promise<ArtistFollowState>;
  unfollow(artistId: string): Promise<ArtistFollowState>;
}

let client: ArtistStatisticsClient | null = null;

/** Registers the backend client in hosted builds; local builds keep it null. */
export function setArtistStatisticsClient(next: ArtistStatisticsClient | null): void {
  client = next;
}

export function getArtistStatisticsClient(): ArtistStatisticsClient | null {
  return client;
}
