import { beforeEach, describe, expect, it } from 'vitest';
import type { CanonicalArtist } from '@sinc/shared';
import { useLibraryStore } from './libraryStore';

function artist(id: string, name: string): CanonicalArtist {
  return { id, name, providerIds: {}, genres: [] };
}

describe('artist follows', () => {
  beforeEach(() => {
    useLibraryStore.setState({ followedArtists: [], followedArtistIds: new Set() });
  });

  it('follows an artist and exposes it through the lookup set', () => {
    useLibraryStore.getState().toggleFollowArtist(artist('deezer:27', 'Daft Punk'));
    const state = useLibraryStore.getState();
    expect(state.followedArtists).toHaveLength(1);
    expect(state.isFollowedArtist('deezer:27')).toBe(true);
  });

  it('does not duplicate the same artist reached through another provider id', () => {
    useLibraryStore.getState().toggleFollowArtist(artist('deezer:27', 'Daft Punk'));
    // Same artist from iTunes: because it is already followed, this unfollows
    // instead of adding a second row.
    useLibraryStore.getState().toggleFollowArtist(artist('itunes:42', 'daft punk'));
    expect(useLibraryStore.getState().followedArtists).toHaveLength(0);
  });

  it('keeps distinct artists separate and allows unfollow by id', () => {
    useLibraryStore.getState().toggleFollowArtist(artist('deezer:27', 'Daft Punk'));
    useLibraryStore.getState().toggleFollowArtist(artist('deezer:88', 'Justice'));
    expect(useLibraryStore.getState().followedArtists).toHaveLength(2);

    useLibraryStore.getState().toggleFollowArtist(artist('deezer:27', 'Daft Punk'));
    const remaining = useLibraryStore.getState().followedArtists;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.name).toBe('Justice');
  });
});
