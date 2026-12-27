/** Decides when to sync, and does it with the real library and server. */
import { AppState } from 'react-native';
import { useProfileStore } from '../../features/profile/profileStore';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useBackupStore } from '../backup/backupService';
import { useLibraryStore } from '../library/libraryStore';
import { accountDocs, isApplying, playlistKey } from './accountDocs';
import { setSession, setSyncedAt, useAccountStore } from './accountStore';
import { deletedPlaylists, forgetDeletedPlaylists } from './deletedPlaylists';
import { hashText } from './hashText';
import { onlineJson, OnlineError, onlineRequest } from './onlineApi';
import {
  emptySyncState,
  runSync,
  type RemoteDoc,
  type SyncApi,
  type SyncState,
} from './syncEngine';

/** Waits for a quiet moment, so building a playlist is one upload and not twenty. */
const QUIET_MS = 15_000;
const FOREGROUND_EVERY_MS = 5 * 60_000;

type StoredSync = SyncState & { accountId: string; username: string };

function loadState(accountId: string): SyncState {
  const saved = storage.getObject<StoredSync>(STORAGE_KEYS.ACCOUNT_SYNC);
  return saved?.accountId === accountId ? saved : emptySyncState();
}

function apiFor(token: string): SyncApi {
  const path = (key: string) => `docs/${encodeURIComponent(key)}`;
  const base = (rev: number) => ({ 'x-base-rev': String(rev) });
  return {
    list: async () => (await onlineJson<{ docs: RemoteDoc[] }>('docs', { token })).docs,
    get: (key) => onlineJson<{ rev: number; body: string }>(path(key), { token }),
    put: async (key, body, rev) =>
      (
        await onlineJson<{ rev: number }>(path(key), {
          method: 'PUT',
          token,
          body,
          headers: base(rev),
        })
      ).rev,
    remove: async (key, rev) =>
      (
        JSON.parse(
          await onlineRequest(path(key), { method: 'DELETE', token, headers: base(rev) })
        ) as { rev: number }
      ).rev,
  };
}

let running: Promise<boolean> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

async function sync(): Promise<boolean> {
  const { id, token, username } = useAccountStore.getState();
  clearTimeout(timer);
  if (!id || !token || !username || useBackupStore.getState().isRestoring) return false;
  useAccountStore.setState({ syncing: true, notice: null });
  try {
    const noted = deletedPlaylists();
    const problems = await runSync({
      api: apiFor(token),
      docs: accountDocs,
      state: loadState(id),
      deleted: new Set(noted.map(playlistKey)),
      hash: hashText,
      save: (state) => {
        // Signed out or switched meanwhile: this belongs to nobody anymore.
        if (useAccountStore.getState().id !== id) return;
        storage.setObject(STORAGE_KEYS.ACCOUNT_SYNC, { ...state, accountId: id, username });
      },
    });
    forgetDeletedPlaylists(noted);
    if (useAccountStore.getState().token !== token) return false;
    setSyncedAt(Date.now());
    useAccountStore.setState({ notice: problems[0] ?? null });
    return problems.length === 0;
  } catch (error) {
    if (useAccountStore.getState().token !== token) return false;
    const code = error instanceof OnlineError ? error.code : '';
    const message = error instanceof OnlineError ? error.message : 'Could not sync. Try again.';
    if (code === 'signed_out' || code === 'blocked') {
      setSession(null, code === 'blocked' ? message : 'You were signed out. Sign in again.');
    } else {
      useAccountStore.setState({ notice: message });
    }
    if (!(error instanceof OnlineError)) console.warn('Account sync failed', error);
    return false;
  } finally {
    useAccountStore.setState({ syncing: false });
  }
}

export function syncNow(): Promise<boolean> {
  running ??= sync().finally(() => {
    running = null;
  });
  return running;
}

/** Lets a running sync end before the session it uses goes away. */
export async function waitForSync(): Promise<void> {
  clearTimeout(timer);
  await running?.catch(() => undefined);
}

function syncSoon(): void {
  if (!useAccountStore.getState().token || isApplying()) return;
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), QUIET_MS);
}

/** Starts watching for changes. Returns a function that stops it. */
export function startAccountSync(): () => void {
  if (useAccountStore.getState().token) void syncNow();
  const stops = [
    useLibraryStore.subscribe((next, previous) => {
      if (
        next.playlists !== previous.playlists ||
        next.favoriteTracks !== previous.favoriteTracks ||
        next.followedArtists !== previous.followedArtists ||
        next.followedAlbums !== previous.followedAlbums
      ) {
        syncSoon();
      }
    }),
    useProfileStore.subscribe(syncSoon),
  ];
  const appState = AppState.addEventListener('change', (state) => {
    const { token, lastSyncAt } = useAccountStore.getState();
    if (state !== 'active' || !token) return;
    if (Date.now() - (lastSyncAt ?? 0) > FOREGROUND_EVERY_MS) void syncNow();
  });
  return () => {
    clearTimeout(timer);
    appState.remove();
    for (const stop of stops) stop();
  };
}
