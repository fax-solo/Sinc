import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Http from './http';

const { fetchJsonMock } = vi.hoisted(() => ({ fetchJsonMock: vi.fn() }));

vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof Http>();
  return { ...actual, providerFetchJson: fetchJsonMock };
});

import { audius } from './audius';
import { ProviderError } from './http';
import { resetAllRateLimiters } from './rateLimit';

const user = {
  user_id: 42,
  id: 'userPublic',
  name: 'Nova',
  handle: 'nova',
  follower_count: 12,
  profile_picture: { '480x480': 'https://cdn/nova.jpg' },
};

function trackPayload(overrides: Record<string, unknown> = {}) {
  return {
    data: [
      {
        track_id: 9001,
        id: 'trackPublic',
        title: 'Night Drive',
        duration: 214,
        isrc: 'USABC2600001',
        license: 'All rights reserved',
        permalink: '/nova/night-drive',
        artwork: { '480x480': 'https://cdn/art.jpg' },
        user,
        artists: null,
        is_streamable: true,
        is_downloadable: false,
        access: { stream: true, download: false },
        genre: 'Electronic',
        mood: 'Cool',
        play_count: 10,
        favorite_count: 2,
        ...overrides,
      },
    ],
  };
}

describe('audius adapter', () => {
  beforeEach(() => {
    fetchJsonMock.mockReset();
    resetAllRateLimiters();
  });

  it('normalizes a track while preserving its Audius id, URL and availability metadata', async () => {
    fetchJsonMock.mockResolvedValue(trackPayload());

    const [track] = await audius.searchTracks('night drive', 25);

    expect(track?.id).toBe('audius:9001');
    expect(track?.providerIds.audius).toBe('9001');
    expect(track?.providerIds.audiusPublicId).toBe('trackPublic');
    expect(track?.providerIds.audiusUrl).toBe('https://audius.co/nova/night-drive');
    expect(track?.durationMs).toBe(214_000);
    expect(track?.isrc).toBe('USABC2600001');
    expect(track?.artworkUrl).toBe('https://cdn/art.jpg');
    expect(track?.providerMetadata?.audiusStreamable).toBe(true);
    expect(track?.providerMetadata?.audiusDownloadable).toBe(false);
    expect(track?.providerMetadata?.audiusLicense).toBe('All rights reserved');
    expect(track?.artists[0]?.name).toBe('Nova');
  });

  it('only marks a track streamable when both is_streamable and access.stream agree', async () => {
    fetchJsonMock.mockResolvedValue(
      trackPayload({ is_streamable: true, access: { stream: false, download: false } })
    );

    const [track] = await audius.searchTracks('night drive');
    expect(track?.providerMetadata?.audiusStreamable).toBe(false);
  });

  it('normalizes artists and paginates with an offset', async () => {
    fetchJsonMock.mockResolvedValue({ data: [user] });

    const [artist] = await audius.searchArtists('nova', 10, { offset: 25 });
    expect(artist?.id).toBe('audius:42');
    expect(artist?.providerIds.audius).toBe('42');
    expect(String(fetchJsonMock.mock.calls[0]?.[0])).toContain('offset=25');
  });

  it('never relabels Audius albums as playlists', async () => {
    fetchJsonMock.mockResolvedValue({
      data: [
        {
          playlist_id: 1,
          id: 'plPublic',
          playlist_name: 'Real Playlist',
          user,
          track_count: 5,
          is_album: false,
          artwork: { '480x480': 'https://cdn/pl.jpg' },
        },
        {
          playlist_id: 2,
          id: 'albumPublic',
          playlist_name: 'An Album',
          user,
          track_count: 8,
          is_album: true,
        },
      ],
    });

    const playlists = await audius.searchPlaylists('nova');
    expect(playlists).toHaveLength(1);
    expect(playlists[0]?.name).toBe('Real Playlist');
    expect(playlists[0]?.providerIds.audius).toBe('1');
  });

  it('rejects an unexpected payload instead of returning empty results', async () => {
    fetchJsonMock.mockResolvedValue({ wrong: true });
    await expect(audius.searchTracks('nova')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'invalid_response',
    });
  });

  it('propagates provider failures', async () => {
    fetchJsonMock.mockRejectedValue(new ProviderError('rate limited', 429, 'rate_limited'));
    await expect(audius.searchTracks('nova')).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
