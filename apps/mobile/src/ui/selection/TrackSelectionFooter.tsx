import { useState } from 'react';
import type { CanonicalTrack } from '@sinc/shared';
import { QuickTile, RemoveTile } from '../components/QuickTile';
import { ConfirmDialog, toast } from '../components/Overlays';
import { playerService } from '../../services/player/PlayerService';
import { deleteDownloads, queueTracksForDownload } from '../../services/library/downloadQueue';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { AddToPlaylistSheet } from './AddToPlaylistSheet';
import { TrackSelectionBar } from './TrackSelectionBar';
import type { TrackSelection } from './useTrackSelection';

interface TrackSelectionFooterProps {
  selection: TrackSelection;
  /** All tracks currently represented by the list, used to resolve selected IDs. */
  tracks: CanonicalTrack[];
  showDownload?: boolean;
  onRemoveSelected?: (tracks: CanonicalTrack[]) => void;
  /** What `onRemoveSelected` takes them out of: "this playlist". */
  removeFrom?: string;
  bottomInset?: number;
}

const songs = (count: number) => `${count} song${count === 1 ? '' : 's'}`;

/**
 * What can be done with several songs at once, as the tiles of the song menu.
 * Every command closes it: what happens next is told by a toast.
 */
export function TrackSelectionFooter({
  selection,
  tracks,
  showDownload = true,
  onRemoveSelected,
  removeFrom = 'this playlist',
  bottomInset,
}: TrackSelectionFooterProps) {
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [confirm, setConfirm] = useState<'remove' | 'delete' | null>(null);
  const downloads = useDownloadsStore((state) => state.downloads);

  const selectedTracks = tracks.filter((track) => selection.selectedIds.has(track.id));
  const count = selectedTracks.length;
  const allSelected = tracks.length > 0 && count === tracks.length;

  const onPhone = new Set(downloads.map((record) => record.track.id));
  // Stays while songs are picked, so the tray does not grow under the finger.
  const canDelete = tracks.some((track) => onPhone.has(track.id));
  const toDelete = selectedTracks.filter((track) => onPhone.has(track.id));

  const download = () => {
    selection.cancel();
    queueTracksForDownload(selectedTracks).then(
      ({ queued, skipped }) =>
        queued > 0
          ? toast(
              `Downloading ${songs(queued)}${skipped > 0 ? ` · ${skipped} already offline` : ''}`,
              'success'
            )
          : toast('Selected songs are already downloaded or downloading', 'default'),
      () => toast('Could not start those downloads', 'error')
    );
  };

  const play = () => {
    void playerService.playQueue(selectedTracks, 0);
    selection.cancel();
  };

  const queue = async () => {
    selection.cancel();
    const added = await playerService.addTracksToQueue(selectedTracks);
    toast(
      added > 0 ? `Added ${songs(added)} to queue` : 'Already in your queue',
      added > 0 ? 'success' : 'default'
    );
  };

  const remove = () => {
    setConfirm(null);
    selection.cancel();
    onRemoveSelected?.(selectedTracks);
    toast(`Removed ${songs(count)} from ${removeFrom}`, 'success');
  };

  const deleteFiles = () => {
    setConfirm(null);
    selection.cancel();
    void deleteDownloads(toDelete.map((track) => track.id)).then(({ deleted, failed }) =>
      failed > 0
        ? toast(`Could not delete ${songs(failed)}`, 'error')
        : toast(`Deleted ${songs(deleted)} from this phone`, 'success')
    );
  };

  return (
    <>
      <TrackSelectionBar
        tracks={selectedTracks}
        totalCount={tracks.length}
        allSelected={allSelected}
        onCancel={selection.cancel}
        onSelectAll={() => selection.selectAll(tracks.map((track) => track.id))}
        onDeselectAll={selection.deselectAll}
        bottomInset={bottomInset}
        removal={
          onRemoveSelected || canDelete ? (
            <>
              {onRemoveSelected ? (
                <RemoveTile
                  icon="remove-circle-outline"
                  label="Remove"
                  detail={`from ${removeFrom}`}
                  disabled={count === 0}
                  onPress={() => setConfirm('remove')}
                />
              ) : null}
              {canDelete ? (
                <RemoveTile
                  icon="trash-outline"
                  label="Delete"
                  detail="from this phone"
                  disabled={toDelete.length === 0}
                  onPress={() => setConfirm('delete')}
                />
              ) : null}
            </>
          ) : null
        }
      >
        <QuickTile icon="play" label="Play" primary disabled={count === 0} onPress={play} />
        <QuickTile
          icon="list"
          label="Queue"
          accessibilityLabel="Add to queue"
          disabled={count === 0}
          onPress={() => void queue()}
        />
        <QuickTile
          icon="add"
          label="Playlist"
          accessibilityLabel="Add to playlist"
          disabled={count === 0}
          onPress={() => setPlaylistOpen(true)}
        />
        {showDownload ? (
          <QuickTile icon="arrow-down" label="Download" disabled={count === 0} onPress={download} />
        ) : null}
      </TrackSelectionBar>

      <AddToPlaylistSheet
        visible={playlistOpen}
        tracks={selectedTracks}
        onClose={() => setPlaylistOpen(false)}
        onDone={selection.cancel}
      />

      <ConfirmDialog
        visible={confirm === 'remove'}
        title={`Remove ${songs(count)}?`}
        message={`They leave ${removeFrom}. Downloads stay on this phone.`}
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirm(null)}
        onConfirm={remove}
      />
      <ConfirmDialog
        visible={confirm === 'delete'}
        title={`Delete ${songs(toDelete.length)} from this phone?`}
        message="Their audio, saved lyrics and Canvas are deleted. They stay in your playlists and likes, and you can download them again."
        confirmLabel="Delete"
        destructive
        onCancel={() => setConfirm(null)}
        onConfirm={deleteFiles}
      />
    </>
  );
}
