/**
 * Realistic search fixtures captured from the live provider responses for
 * the regression query `mamasota` (December 2026).
 *
 * Deezer returned `MamaZota` by `Arlene MC` at positions 1, 2 and 5 with the
 * ranks below; iTunes returned only literal `Mamasota` tracks by other
 * artists, and Audius returned none. The pool keeps the real popularity
 * values so ranking decisions are exercised with actual data shapes.
 */
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '@sinc/shared';

let counter = 0;

export function fixtureArtist(name: string, provider = 'deezer'): CanonicalArtist {
  counter += 1;
  return {
    id: `${provider}:artist-${counter}`,
    name,
    providerIds: { [provider]: String(counter) },
    genres: [],
  };
}

export function fixtureTrack(input: {
  title: string;
  artist: string;
  providers?: Array<'itunes' | 'deezer' | 'audius'>;
  deezerRank?: number;
  audiusPlayCount?: number;
  audiusFavoriteCount?: number;
  isrc?: string;
  album?: string;
  durationMs?: number;
  /** Position in the provider's own relevance order (from the live response). */
  position?: number;
}): CanonicalTrack {
  const providers = input.providers ?? ['deezer'];
  const providerIds: Record<string, string> = {};
  for (const provider of providers) {
    counter += 1;
    providerIds[provider] = String(counter);
  }
  const artist = fixtureArtist(input.artist, providers[0]);
  const album: CanonicalAlbum | undefined = input.album
    ? {
        id: `deezer:album-${counter}`,
        title: input.album,
        artist,
        trackCount: 1,
        providerIds: { deezer: String(counter) },
        type: 'single',
      }
    : undefined;
  const providerMetadata: Record<string, unknown> = {};
  if (input.deezerRank !== undefined) providerMetadata.deezerRank = input.deezerRank;
  if (input.audiusPlayCount !== undefined) {
    providerMetadata.audiusPlayCount = input.audiusPlayCount;
  }
  if (input.audiusFavoriteCount !== undefined) {
    providerMetadata.audiusFavoriteCount = input.audiusFavoriteCount;
  }
  // Kept as metadata only so tests can mirror the per-provider ordering
  // without depending on the array order of the fixture itself.
  if (input.position !== undefined) providerMetadata.searchPosition = input.position;
  return {
    id: `${providers[0]}:${counter}`,
    title: input.title,
    artists: [artist],
    album,
    durationMs: input.durationMs ?? 180_000,
    providerIds,
    explicit: false,
    isrc: input.isrc,
    ...(Object.keys(providerMetadata).length > 0 ? { providerMetadata } : {}),
  };
}

/**
 * The intended song plus the misleading literal matches a real `mamasota`
 * search returns. Values are from the live Deezer/iTunes responses.
 */
export function mamasotaPool(): CanonicalTrack[] {
  return [
    // The intended result: MamaZota / Arlene MC (Deezer #1/#2, same ISRC).
    fixtureTrack({
      title: 'MamaZota',
      artist: 'Arlene MC',
      deezerRank: 672_117,
      isrc: 'QZTLA2512369',
      album: 'MamaZota',
      position: 1,
    }),
    fixtureTrack({
      title: 'MamaZota',
      artist: 'Arlene MC',
      deezerRank: 527_831,
      isrc: 'QZTLA2512369',
      album: 'MamaZota',
      position: 2,
    }),
    // Same artist/title, different ISRC: a separate recording by identity rules.
    fixtureTrack({
      title: 'MamaZota',
      artist: 'Arlene MC',
      deezerRank: 242_548,
      isrc: 'QZNWR2540287',
      album: 'MamaZota',
      position: 5,
    }),
    // Literal "Mamasota" matches from iTunes + Deezer.
    fixtureTrack({
      title: 'Mamasota',
      artist: 'Manuel Turizo',
      providers: ['itunes', 'deezer'],
      deezerRank: 362_408,
      album: 'Mamasota',
      position: 3,
    }),
    fixtureTrack({
      title: 'Mamasota',
      artist: 'Pitbull',
      providers: ['itunes', 'deezer'],
      deezerRank: 211_691,
      album: 'Mamasota',
      position: 5,
    }),
    fixtureTrack({
      title: 'Mamasota',
      artist: 'Manybeat',
      providers: ['itunes', 'deezer'],
      deezerRank: 232_205,
      position: 4,
    }),
    fixtureTrack({
      title: 'Mamasota',
      artist: 'El Wasa',
      deezerRank: 107_176,
      position: 4,
    }),
    fixtureTrack({
      title: 'Mamasota',
      artist: 'Suzi',
      providers: ['itunes', 'deezer'],
      deezerRank: 62_176,
      position: 2,
    }),
    fixtureTrack({
      title: 'Mamasota (Bachata Version)',
      artist: 'DerekVinci',
      providers: ['itunes', 'deezer'],
      deezerRank: 221_037,
      position: 8,
    }),
    // Near-miss "Mamasita": one substitution away, but buried at #22.
    fixtureTrack({
      title: 'Mamasita',
      artist: 'Jul',
      providers: ['itunes', 'deezer'],
      deezerRank: 696_168,
      position: 22,
    }),
    fixtureTrack({
      title: 'MAMASOTA INSTRUMENTAL',
      artist: 'Potencia Studio',
      deezerRank: 100_000,
      position: 14,
    }),
  ];
}

export function fixtureAlbum(title: string, artist: string): CanonicalAlbum {
  return {
    id: `deezer:album-${++counter}`,
    title,
    artist: fixtureArtist(artist),
    trackCount: 10,
    providerIds: { deezer: String(counter) },
    type: 'album',
  };
}

export function fixturePlaylist(name: string, owner: string): CanonicalPlaylist {
  return {
    id: `deezer:playlist-${++counter}`,
    name,
    owner: { id: `deezer:user-${counter}`, name: owner },
    isCollaborative: false,
    trackCount: 20,
    providerIds: { deezer: String(counter) },
    createdAt: '',
    updatedAt: '',
  };
}
