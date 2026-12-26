import { useState } from 'react';
import type { CanonicalTrack } from '@sinc/shared';
import { QuickTile } from '../components/QuickTile';
import { ConfirmDialog, toast } from '../components/Overlays';
import { playerService } from '../../services/player/PlayerService';
import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { AddToPlaylistSheet } from './AddToPlaylistSheet';
import { TrackSelectionBar } from './TrackSelectionBar';
import type { TrackSelection } from './useTrackSelection';

interface TrackSelectionFooterProps {
  selection: TrackSelection;
  /** All tracks currently represented by the list, used to resolve selected IDs. */
  tracks: CanonicalTrack[];
  showDownload?: boolean;
  onRemoveSelected?: (tracks: CanonicalTrack[]) => void;
  removeLabel?: string;
  bottomInset?: number;
}

/** What can be done with several songs at once, as the tiles of the song menu. */
export function TrackSelectionFooter({
  selection,
  tracks,
  showDownload = true,
  onRemoveSelected,
  removeLabel = 'Remove',
  bottomInset,
}: TrackSelectionFooterProps) {
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const selectedTracks = tracks.filter((track) => selection.selectedIds.has(track.id));
  const count = selectedTracks.length;
  const allSelected = tracks.length > 0 && count === tracks.length;

  const download = async () => {
    if (count === 0 || downloading) return;
    setDownloading(true);
    try {
      const result = await queueTracksForDownload(selectedTracks);
      if (result.queued > 0) {
        toast(
          `Downloading ${result.queued} song${result.queued === 1 ? '' : 's'}${
            result.skipped > 0 ? ` · ${result.skipped} already offline` : ''
          }`,
          'success'
        );
      } else {
        toast('Selected songs are already downloaded or downloading', 'default');
      }
    } catch {
      toast('Could not start those downloads', 'error');
    } finally {
      setDownloading(false);
    }
  };

  const play = () => {
    void playerService.playQueue(selectedTracks, 0);
    selection.cancel();
  };

  const queue = async () => {
    const added = await playerService.addTracksToQueue(selectedTracks);
    toast(
      added > 0 ? `Added ${added} song${added === 1 ? '' : 's'} to queue` : 'Already in your queue',
      added > 0 ? 'success' : 'default'
    );
    selection.cancel();
  };

  const remove = () => {
    if (count === 0) return;
    setConfirmRemoveOpen(false);
    onRemoveSelected?.(selectedTracks);
    toast(`Removed ${count} song${count === 1 ? '' : 's'} from this playlist`, 'success');
    selection.cancel();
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
          <QuickTile
            icon="arrow-down"
            label={downloading ? 'Starting' : 'Download'}
            disabled={count === 0 || downloading}
            onPress={() => void download()}
          />
        ) : null}
        {onRemoveSelected ? (
          <QuickTile
            icon="trash-outline"
            label={removeLabel}
            danger
            disabled={count === 0}
            onPress={() => setConfirmRemoveOpen(true)}
          />
        ) : null}
      </TrackSelectionBar>

      <AddToPlaylistSheet
        visible={playlistOpen}
        tracks={selectedTracks}
        onClose={() => setPlaylistOpen(false)}
        onDone={selection.cancel}
      />

      <ConfirmDialog
        visible={confirmRemoveOpen}
        title={`Remove ${count} song${count === 1 ? '' : 's'}?`}
        message="They will be removed from this playlist. The songs and any downloads stay in your library."
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmRemoveOpen(false)}
        onConfirm={remove}
      />
    </>
  );
}
