/**
 * Playlists the listener deleted, until the account knows. Without this note a
 * missing playlist counts as lost and comes back from the account.
 */
import { storage, STORAGE_KEYS } from '../../utils/storage';

const MAX = 500;

export function deletedPlaylists(): string[] {
  const stored = storage.getObject<unknown>(STORAGE_KEYS.ACCOUNT_DELETED);
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
}

export function notePlaylistDeleted(id: string): void {
  // Nobody has signed in on this phone, so there is nothing to tell.
  if (!storage.getString(STORAGE_KEYS.ACCOUNT_SYNC)) return;
  storage.setObject(STORAGE_KEYS.ACCOUNT_DELETED, [...deletedPlaylists(), id].slice(-MAX));
}

export function forgetDeletedPlaylists(ids: Iterable<string>): void {
  const done = new Set(ids);
  storage.setObject(
    STORAGE_KEYS.ACCOUNT_DELETED,
    deletedPlaylists().filter((id) => !done.has(id))
  );
}
