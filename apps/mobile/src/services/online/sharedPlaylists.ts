/**
 * Sharing a playlist made in Sinc. The server gets its name and song details,
 * never audio. The key that can change or remove the link stays with the
 * playlist, so it also works without an account.
 */
import { useProfileStore } from '../../features/profile/profileStore';
import { useLibraryStore, type LocalPlaylist, type PlaylistShare } from '../library/libraryStore';
import { isOwnPicture } from '../library/playlistCovers';
import { useAccountStore } from './accountStore';
import { onlineJson, OnlineError } from './onlineApi';
import { useTelemetryStore } from '../telemetry/installLedger';
import { SHARED_PREFIX, type SharedTrack } from './sharedLookup';

export const MAX_SHARED_TRACKS = 500;

export function toShared(playlist: LocalPlaylist, by: string) {
  return {
    name: playlist.name,
    description: playlist.description,
    by: by || undefined,
    cover: isOwnPicture(playlist.coverArtworkUrl) ? undefined : playlist.coverArtworkUrl,
    tracks: playlist.tracks.slice(0, MAX_SHARED_TRACKS).map((track): SharedTrack => ({
      id: track.id,
      title: track.title,
      artists: track.artists.map((artist) => artist.name),
      album: track.album?.title,
      durationMs: track.durationMs,
      artwork: track.artworkUrl ?? track.album?.artworkUrl,
      isrc: track.isrc,
      explicit: track.explicit,
    })),
  };
}

/** Creates the link, or brings it up to date, and returns the id to share. */
export async function sharePlaylist(playlistId: string): Promise<string> {
  const { playlists, setPlaylistShare } = useLibraryStore.getState();
  const playlist = playlists.find((item) => item.id === playlistId);
  if (!playlist) throw new Error('Playlist not found');
  const { share } = playlist;

  const profile = useProfileStore.getState();
  const body = {
    ...toShared(playlist, profile.displayName.trim() || profile.username.trim()),
    installId: useTelemetryStore.getState().installId,
  };
  if (share) {
    try {
      const headers = { 'x-link-key': share.key };
      await onlineJson(`links/${share.id}`, { method: 'PUT', headers, body });
      return SHARED_PREFIX + share.id;
    } catch (error) {
      // Removed meanwhile, for example with its account: make a new link.
      if (!(error instanceof OnlineError) || error.code !== 'not_found') throw error;
    }
  }
  const { token } = useAccountStore.getState();
  const created = await onlineJson<{ id: string; key: string }>('links', {
    method: 'POST',
    token,
    body,
  });
  setPlaylistShare(playlistId, created);
  return SHARED_PREFIX + created.id;
}

export async function removeSharedLink(share: PlaylistShare): Promise<void> {
  try {
    await onlineJson(`links/${share.id}`, {
      method: 'DELETE',
      headers: { 'x-link-key': share.key },
    });
  } catch (error) {
    if (!(error instanceof OnlineError) || error.code !== 'not_found') throw error;
  }
}

export async function stopSharingPlaylist(playlistId: string): Promise<void> {
  const { playlists, setPlaylistShare } = useLibraryStore.getState();
  const share = playlists.find((item) => item.id === playlistId)?.share;
  if (!share) return;
  await removeSharedLink(share);
  setPlaylistShare(playlistId, undefined);
}
