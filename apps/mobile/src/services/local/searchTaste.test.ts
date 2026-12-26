import { beforeEach, describe, expect, it } from 'vitest';
import { useLibraryStore } from '../library/libraryStore';
import { usePersonalizationStore } from './personalizationStore';
import { resetSearchTaste, searchTaste } from './searchTaste';

describe('searchTaste', () => {
  beforeEach(() => {
    resetSearchTaste();
    usePersonalizationStore.setState({ enabled: true, initialFavoriteArtists: ['Arlene MC'] });
    useLibraryStore.setState({
      artistPlayStats: { Metallica: 80 },
      followedArtists: [{ id: 'deezer:119', name: 'Metallica', providerIds: {}, genres: [] }],
      hiddenArtistNames: [],
    });
  });

  it('ranks a much played artist above an onboarding pick, and strangers at zero', () => {
    const taste = searchTaste()!;
    expect(taste.of('metallica')).toBeGreaterThan(taste.of('Arlene MC'));
    expect(taste.of('Arlene MC')).toBeGreaterThan(0.2);
    expect(taste.of('Drake')).toBe(0);
    expect(taste.artists.map((artist) => artist.name)).toEqual(['Metallica']);
  });

  it('says nothing when personalization is off', () => {
    usePersonalizationStore.setState({ enabled: false });
    expect(searchTaste()).toBeUndefined();
  });

  it('forgets a hidden artist', () => {
    useLibraryStore.setState({ hiddenArtistNames: ['Metallica'] });
    expect(searchTaste()!.of('Metallica')).toBe(0);
  });
});
