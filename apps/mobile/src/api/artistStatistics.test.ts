import { afterEach, describe, expect, it } from 'vitest';
import type { ArtistFollowState, ArtistStatisticsResponse } from '@sinc/shared';
import {
  getArtistStatisticsClient,
  setArtistStatisticsClient,
  type ArtistStatisticsClient,
} from './artistStatistics';

const stats: ArtistStatisticsResponse = {
  artistId: 'deezer:27',
  metrics: [],
  updatedAt: '2026-12-06T00:00:00.000Z',
};

const followState: ArtistFollowState = {
  artistId: 'deezer:27',
  following: true,
  followerCount: 3,
};

function fakeClient(): ArtistStatisticsClient {
  return {
    getStatistics: async () => stats,
    getFollowState: async () => followState,
    follow: async () => followState,
    unfollow: async () => ({ ...followState, following: false, followerCount: 2 }),
  };
}

describe('artistStatistics client registry', () => {
  afterEach(() => setArtistStatisticsClient(null));

  it('is unavailable in the local build by default', () => {
    expect(getArtistStatisticsClient()).toBeNull();
  });

  it('can be registered by a hosted build', async () => {
    const client = fakeClient();
    setArtistStatisticsClient(client);
    expect(getArtistStatisticsClient()).toBe(client);
    await expect(getArtistStatisticsClient()?.getStatistics('deezer:27')).resolves.toEqual(stats);
  });

  it('can be cleared again', () => {
    setArtistStatisticsClient(fakeClient());
    setArtistStatisticsClient(null);
    expect(getArtistStatisticsClient()).toBeNull();
  });
});
