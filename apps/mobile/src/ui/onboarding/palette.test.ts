import { describe, expect, it } from 'vitest';
import { STARTER_GENRES } from '../../features/onboarding/genres';
import { MAX_ARTIST_SUGGESTIONS, genreColor, suggestedArtists } from './palette';

describe('onboarding palette', () => {
  it('gives every starter genre its own colour', () => {
    expect(new Set(STARTER_GENRES.map(genreColor)).size).toBe(STARTER_GENRES.length);
  });

  it('suggests artists from every picked genre', () => {
    for (const genre of STARTER_GENRES) expect(suggestedArtists([genre])).toHaveLength(3);
    const mixed = suggestedArtists(['Jazz', 'Metal', 'K-Pop', 'Pop', 'Rock']);
    expect(mixed).toHaveLength(MAX_ARTIST_SUGGESTIONS);
    expect(mixed.slice(0, 5)).toEqual(['Miles Davis', 'Metallica', 'BTS', 'Taylor Swift', 'Queen']);
  });

  it('still suggests artists when no genre was picked', () => {
    expect(suggestedArtists([]).length).toBeGreaterThan(0);
  });
});
