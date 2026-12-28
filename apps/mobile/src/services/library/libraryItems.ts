/**
 * Checks for saved library items. Backups and account documents can be damaged
 * or edited, and one bad item would crash every screen that shows it.
 */
import type { CanonicalAlbum, CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import type { LocalPlaylist } from './libraryStore';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keeps what `clean` accepts. An item that is fine stays the same object. */
function listOf<T>(value: unknown, clean: (item: Json) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const kept = isObject(item) ? clean(item) : null;
    return kept ? [kept] : [];
  });
}

const isNamed = (value: unknown) => isObject(value) && typeof value.name === 'string';

/** A song from an old library may lack its ids. Dropping it would lose the song. */
export function trackOf(item: Json): CanonicalTrack | null {
  if (typeof item.id !== 'string' || !item.id || typeof item.title !== 'string') return null;
  if (!Array.isArray(item.artists)) return null;
  const fixes: Json = {};
  if (!item.artists.every(isNamed)) fixes.artists = item.artists.filter(isNamed);
  if (!isObject(item.providerIds)) fixes.providerIds = {};
  if (item.album != null && !(isObject(item.album) && typeof item.album.title === 'string')) {
    fixes.album = undefined;
  }
  return (Object.keys(fixes).length > 0
    ? { ...item, ...fixes }
    : item) as unknown as CanonicalTrack;
}

export const tracksOf = (value: unknown): CanonicalTrack[] => listOf(value, trackOf);

export const artistsOf = (value: unknown): CanonicalArtist[] =>
  listOf(value, (item) =>
    typeof item.id === 'string' && isNamed(item) ? (item as unknown as CanonicalArtist) : null
  );

export const albumsOf = (value: unknown): CanonicalAlbum[] =>
  listOf(value, (item) =>
    typeof item.id === 'string' && typeof item.title === 'string' && isNamed(item.artist)
      ? (item as unknown as CanonicalAlbum)
      : null
  );

const time = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : Date.now();

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

export function playlistOf(item: Json): LocalPlaylist | null {
  if (typeof item.id !== 'string' || !item.id || typeof item.name !== 'string') return null;
  const share = item.share;
  return {
    ...(item as unknown as LocalPlaylist),
    description: text(item.description),
    coverArtworkUrl: text(item.coverArtworkUrl),
    tracks: tracksOf(item.tracks),
    createdAt: time(item.createdAt),
    updatedAt: time(item.updatedAt),
    share:
      isObject(share) && typeof share.id === 'string' && typeof share.key === 'string'
        ? (share as unknown as LocalPlaylist['share'])
        : undefined,
  };
}

export const playlistsOf = (value: unknown): LocalPlaylist[] => listOf(value, playlistOf);
