import { colors } from '../theme';

/** One colour per starter genre: the groove it cuts and the light it casts. */
const GENRE_COLORS: Record<string, string> = {
  Pop: '#FF6FAE',
  Rock: '#FF5A3C',
  'Hip-Hop': '#F5B83D',
  Electronic: '#3DD9F5',
  'R&B': '#B27BFF',
  Indie: '#A6E05A',
  Alternative: '#6F8FFF',
  Jazz: '#E3A869',
  Classical: '#EFE3CB',
  Metal: '#AEB8C2',
  Folk: '#D8894A',
  Dance: '#FF5FD2',
  Latin: '#FF8B42',
  'K-Pop': '#7FEBC9',
};

/** Tiles on the welcome wall before their covers have loaded. */
export const WALL_TINTS = Object.values(GENRE_COLORS);

export function genreColor(genre: string): string {
  return GENRE_COLORS[genre] ?? colors.accent;
}

/** Well-known names offered before anyone has to type. Not a ranking. */
const GENRE_ARTISTS: Record<string, string[]> = {
  Pop: ['Taylor Swift', 'Dua Lipa', 'Billie Eilish'],
  Rock: ['Queen', 'Foo Fighters', 'Arctic Monkeys'],
  'Hip-Hop': ['Kendrick Lamar', 'Drake', 'Tyler, The Creator'],
  Electronic: ['Daft Punk', 'Fred again..', 'Disclosure'],
  'R&B': ['SZA', 'The Weeknd', 'Frank Ocean'],
  Indie: ['Tame Impala', 'Phoebe Bridgers', 'The Strokes'],
  Alternative: ['Radiohead', 'Gorillaz', 'Twenty One Pilots'],
  Jazz: ['Miles Davis', 'Nina Simone', 'Norah Jones'],
  Classical: ['Ludovico Einaudi', 'Max Richter', 'Yo-Yo Ma'],
  Metal: ['Metallica', 'Slipknot', 'Iron Maiden'],
  Folk: ['Bon Iver', 'Noah Kahan', 'Fleet Foxes'],
  Dance: ['Calvin Harris', 'David Guetta', 'Robyn'],
  Latin: ['Bad Bunny', 'Karol G', 'Rosalía'],
  'K-Pop': ['BTS', 'BLACKPINK', 'Stray Kids'],
};

export const MAX_ARTIST_SUGGESTIONS = 9;

/** Takes turns between the picked genres so each one is represented. */
export function suggestedArtists(genres: readonly string[]): string[] {
  const sources = (genres.length > 0 ? genres : ['Pop', 'Hip-Hop', 'Rock']).map(
    (genre) => GENRE_ARTISTS[genre] ?? []
  );
  const names: string[] = [];
  for (let round = 0; round < 3; round += 1) {
    for (const source of sources) {
      const name = source[round];
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names.slice(0, MAX_ARTIST_SUGGESTIONS);
}

/** A steady colour for someone without a photo. */
export function initialColor(name: string): string {
  const tints = Object.values(GENRE_COLORS);
  let sum = 0;
  for (let i = 0; i < name.length; i += 1) sum = (sum * 31 + name.charCodeAt(i)) >>> 0;
  return tints[sum % tints.length];
}
