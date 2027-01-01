/**
 * Playlist pictures chosen from the phone. They are files of the app, so they
 * stay out of shared links and the account, and travel inside a backup.
 */
import { nativeBridge } from '../native';
import { useLibraryStore, type LocalPlaylist } from './libraryStore';

/** All pictures of a backup together, as base64 text. */
const MAX_BACKUP_LENGTH = 8_000_000;

export const isOwnPicture = (uri: string | undefined): uri is string =>
  Boolean(uri) && !/^https?:\/\//i.test(uri ?? '');

/** The address of the chosen picture, or null when nothing was chosen. */
export const pickPlaylistCover = (): Promise<string | null> =>
  nativeBridge.backup.pickPlaylistCover?.() ?? Promise.resolve(null);

export const canPickPlaylistCover = (): boolean =>
  nativeBridge.backup.pickPlaylistCover !== undefined;

/** The pictures by playlist, for a backup. */
export async function readPlaylistCovers(
  playlists: LocalPlaylist[]
): Promise<Record<string, string>> {
  const covers: Record<string, string> = {};
  let length = 0;
  for (const { id, coverArtworkUrl } of playlists) {
    if (!isOwnPicture(coverArtworkUrl)) continue;
    const base64 = await nativeBridge.backup.readPlaylistCover?.(coverArtworkUrl).catch(() => null);
    if (!base64 || length + base64.length > MAX_BACKUP_LENGTH) continue;
    length += base64.length;
    covers[id] = base64;
  }
  return covers;
}

/** The playlists of a backup with their pictures stored on this phone. */
export async function restorePlaylistCovers(
  playlists: LocalPlaylist[],
  covers: Record<string, string>
): Promise<LocalPlaylist[]> {
  const restored: LocalPlaylist[] = [];
  for (const playlist of playlists) {
    if (!isOwnPicture(playlist.coverArtworkUrl)) {
      restored.push(playlist);
      continue;
    }
    const base64 = covers[playlist.id];
    // The file named in the backup was on another installation.
    const uri = base64
      ? await nativeBridge.backup.restorePlaylistCover?.(base64).catch(() => null)
      : null;
    restored.push({ ...playlist, coverArtworkUrl: uri ?? undefined });
  }
  return restored;
}

/** Deletes the pictures no playlist uses any more. */
export function tidyPlaylistCovers(): void {
  const used = useLibraryStore
    .getState()
    .playlists.map((playlist) => playlist.coverArtworkUrl)
    .filter(isOwnPicture);
  void nativeBridge.backup.keepPlaylistCovers?.(used).catch(() => undefined);
}
