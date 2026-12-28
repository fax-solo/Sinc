import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors, radii, spacing } from '../theme';
import { Text } from '../components/Text';
import { Artwork } from '../components/Artwork';
import { PrimaryButton } from '../components/Buttons';
import { QuickTile, RemoveTile } from '../components/QuickTile';
import { SettingsRow } from '../components/Settings';
import { BottomSheet, ConfirmDialog, SheetRow, toast } from '../components/Overlays';
import { useSongMenuStore } from './songMenuStore';
import { playerService } from '../../services/player/PlayerService';
import { useLibraryStore } from '../../services/library/libraryStore';
import { isDownloadInProgress, useDownloadsStore } from '../../services/library/downloadsStore';
import { deleteDownloads } from '../../services/library/downloadQueue';
import { useDownloadProgressStore } from '../../services/library/downloadProgressStore';
import { useLockStore } from '../../features/lock/lockStore';
import { navigateTo } from '../navigation/navigation';
import { shareEntity } from '../../utils/share';
import { formatDuration } from '../../utils/format';
import { nextPlaylistName } from '../../services/library/playlistNames';

type Mode = 'main' | 'playlists' | 'details';

const TILES = {
  flexDirection: 'row',
  gap: spacing.xs,
  paddingHorizontal: spacing.lg,
  marginBottom: spacing.xs,
} as const;

/** Rows that belong together, on one pane of glass. */
function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.sm }}>
      {title ? (
        <Text variant="bodyStrong" color="textSecondary" style={{ marginVertical: spacing.xs }}>
          {title}
        </Text>
      ) : null}
      <View
        style={{
          borderRadius: 22,
          backgroundColor: colors.glass,
          paddingVertical: 4,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
    </View>
  );
}

export function SongMenuHost() {
  const track = useSongMenuStore((state) => state.track);
  const context = useSongMenuStore((state) => state.context);
  const close = useSongMenuStore((state) => state.close);
  const favoriteIds = useLibraryStore((state) => state.favoriteIds);
  const toggleFavorite = useLibraryStore((state) => state.toggleFavorite);
  const playlists = useLibraryStore((state) => state.playlists);
  const addPlaylist = useLibraryStore((state) => state.addPlaylist);
  const addToPlaylist = useLibraryStore((state) => state.addToPlaylist);
  const thumbsUp = useLibraryStore((state) => state.thumbsUp);
  const thumbsDown = useLibraryStore((state) => state.thumbsDown);
  const hiddenTrackIds = useLibraryStore((state) => state.hiddenTrackIds);
  const hiddenArtistNames = useLibraryStore((state) => state.hiddenArtistNames);
  const setThumb = useLibraryStore((state) => state.setThumb);
  const hideTrack = useLibraryStore((state) => state.hideTrack);
  const hideArtist = useLibraryStore((state) => state.hideArtist);
  const unhideTrack = useLibraryStore((state) => state.unhideTrack);
  const unhideArtist = useLibraryStore((state) => state.unhideArtist);
  const downloads = useDownloadsStore((state) => state.downloads);
  const downloadTrack = useDownloadsStore((state) => state.downloadTrack);
  const retryDownload = useDownloadsStore((state) => state.retryDownload);
  const liveProgress = useDownloadProgressStore((state) => state.progress);
  const locked = useLockStore((state) => state.enabled && !state.unlocked);

  const [mode, setMode] = useState<Mode>('main');
  const [confirmRemoveDownload, setConfirmRemoveDownload] = useState(false);

  useEffect(() => {
    if (track) {
      // A new track should always reopen on the root menu.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMode('main');
      setConfirmRemoveDownload(false);
    }
  }, [track]);

  // Native modals float above the lock overlay, so armed lock closes the menu.
  useEffect(() => {
    if (locked) close();
  }, [locked, close]);

  if (!track) return null;

  const download = downloads.find((record) => record.track.id === track.id);
  const favorite = favoriteIds.has(track.id);
  const isDownloaded = download?.phase === 'completed' && Boolean(download.localUri);
  const isDownloading = download ? isDownloadInProgress(download.phase) : false;
  const canDownload = !isDownloaded && !isDownloading;
  const downloadPercent = download ? (liveProgress[download.jobId] ?? download.progress) : 0;
  const artist = track.artists[0];
  const thumb = thumbsUp[track.id] ? 'up' : thumbsDown[track.id] ? 'down' : undefined;
  const trackHidden = hiddenTrackIds.includes(track.id);
  const artistHidden = Boolean(artist && hiddenArtistNames.includes(artist.name));

  // What this list lets go of, if the song was opened from one that can.
  const leave = context.onRemoveFromPlaylist
    ? { detail: 'from this playlist', run: context.onRemoveFromPlaylist }
    : context.onRemoveFromQueue
      ? { detail: 'from the queue', run: context.onRemoveFromQueue }
      : context.onRemoveFromHistory
        ? { detail: 'from your history', run: context.onRemoveFromHistory }
        : null;

  // Downloads resolve only when the whole transfer finishes. Starting one is
  // synchronous, so acknowledge the queue immediately instead of leaving the
  // menu in a fake "loading" state for the length of the download.
  const startDownload = () => {
    if (!canDownload) return;
    const pending = downloadTrack(track);
    toast('Download started', 'success');
    close();
    void pending.catch((error: unknown) => {
      toast(error instanceof Error ? error.message : 'Download could not start', 'error');
    });
  };

  const retry = () => {
    if (!download) return;
    const pending = retryDownload(download.jobId);
    toast('Download retried', 'success');
    close();
    void pending.catch((error: unknown) => {
      toast(error instanceof Error ? error.message : 'Retry failed', 'error');
    });
  };

  return (
    <>
      <BottomSheet
        // A confirmation is its own native modal; presenting it over this
        // sheet is unsupported on iOS and brittle on Android.
        visible={!confirmRemoveDownload}
        onClose={close}
        title={
          mode === 'main' ? undefined : mode === 'playlists' ? 'Add to playlist' : 'Song details'
        }
        scroll
      >
        {mode === 'main' ? (
          <>
            <View
              style={{
                flexDirection: 'row',
                gap: spacing.md,
                alignItems: 'center',
                paddingHorizontal: spacing.lg,
                paddingTop: spacing.xs,
              }}
            >
              <Artwork uri={track.artworkUrl} size={76} radius={16} />
              <View style={{ flex: 1, gap: 1 }}>
                <Text
                  accessibilityRole="header"
                  numberOfLines={2}
                  style={{ fontSize: 21, lineHeight: 25, fontWeight: '900', letterSpacing: -0.6 }}
                >
                  {track.title}
                </Text>
                <Text variant="body" color="textSecondary" numberOfLines={1}>
                  {track.artists.map((item) => item.name).join(', ')}
                </Text>
                {context.sourceLabel ? (
                  <Text variant="caption" style={{ color: colors.accentBright }}>
                    {context.sourceLabel}
                  </Text>
                ) : null}
              </View>
            </View>

            <View style={[TILES, { marginTop: spacing.lg }]}>
              <QuickTile
                icon="play"
                label="Play now"
                primary
                onPress={() => {
                  void playerService.playTrack(track);
                  close();
                }}
              />
              <QuickTile
                icon="play-forward"
                label="Play next"
                onPress={() => {
                  void playerService.playNext(track).then((added) => {
                    toast(
                      added ? 'Added to play next' : 'Already in your queue',
                      added ? 'success' : 'default'
                    );
                  });
                  close();
                }}
              />
              <QuickTile
                icon="list"
                label="Queue"
                accessibilityLabel="Add to queue"
                onPress={() => {
                  void playerService.addToQueue(track).then((added) => {
                    toast(
                      added ? 'Added to queue' : 'Already in your queue',
                      added ? 'success' : 'default'
                    );
                  });
                  close();
                }}
              />
              <QuickTile
                icon={favorite ? 'heart' : 'heart-outline'}
                label={favorite ? 'Liked' : 'Like'}
                accessibilityLabel={favorite ? 'Remove from Liked Songs' : 'Like song'}
                active={favorite}
                onPress={() => {
                  toggleFavorite(track);
                  toast(favorite ? 'Removed from Liked Songs' : 'Added to Liked Songs', 'success');
                  close();
                }}
              />
            </View>
            <View style={TILES}>
              <QuickTile
                icon="add"
                label="Playlist"
                accessibilityLabel="Add to playlist"
                onPress={() => setMode('playlists')}
              />
              {isDownloading ? (
                <QuickTile
                  icon="cloud-download-outline"
                  label={`${Math.round(downloadPercent)}%`}
                  accessibilityLabel={`Downloading, ${Math.round(downloadPercent)}% complete`}
                  active
                  onPress={() => {
                    close();
                    navigateTo('Downloads');
                  }}
                />
              ) : isDownloaded ? (
                <QuickTile
                  icon="checkmark-circle"
                  label="Saved"
                  accessibilityLabel="Downloaded. Open Downloads"
                  active
                  onPress={() => {
                    close();
                    navigateTo('Downloads');
                  }}
                />
              ) : download?.phase === 'failed' ? (
                <QuickTile
                  icon="refresh"
                  label="Retry"
                  accessibilityLabel="Retry download"
                  onPress={retry}
                />
              ) : (
                <QuickTile icon="arrow-down" label="Download" onPress={startDownload} />
              )}
              <QuickTile
                icon="film-outline"
                label="Canvas"
                accessibilityLabel="Choose Canvas"
                onPress={() => {
                  close();
                  navigateTo('CanvasChooser', { track });
                }}
              />
              <QuickTile
                icon="share-social-outline"
                label="Share"
                onPress={() => {
                  close();
                  void shareEntity({
                    type: 'song',
                    id: track.id,
                    title: track.title,
                    subtitle: track.artists.map((item) => item.name).join(', '),
                  });
                }}
              />
            </View>

            {leave || download ? (
              <View style={TILES}>
                {leave ? (
                  <RemoveTile
                    icon="remove-circle-outline"
                    label="Remove"
                    detail={leave.detail}
                    onPress={() => {
                      close();
                      leave.run();
                    }}
                  />
                ) : null}
                {download ? (
                  <RemoveTile
                    icon="trash-outline"
                    label={isDownloaded ? 'Delete' : 'Cancel'}
                    detail={isDownloaded ? 'from this phone' : 'the download'}
                    onPress={() => setConfirmRemoveDownload(true)}
                  />
                ) : null}
              </View>
            ) : null}

            {context.onMoveUp || context.onMoveDown ? (
              <Group>
                {context.onMoveUp ? (
                  <SettingsRow
                    icon="arrow-up"
                    title="Move up"
                    onPress={() => {
                      context.onMoveUp?.();
                      close();
                    }}
                  />
                ) : null}
                {context.onMoveDown ? (
                  <SettingsRow
                    icon="arrow-down"
                    title="Move down"
                    onPress={() => {
                      context.onMoveDown?.();
                      close();
                    }}
                  />
                ) : null}
              </Group>
            ) : null}

            <Group>
              {artist ? (
                <SettingsRow
                  icon="person-outline"
                  title="Go to artist"
                  detail={artist.name}
                  onPress={() => {
                    close();
                    navigateTo('Artist', { id: artist.id, name: artist.name });
                  }}
                />
              ) : null}
              {track.album?.id ? (
                <SettingsRow
                  icon="disc-outline"
                  title="Go to album"
                  detail={track.album.title}
                  onPress={() => {
                    close();
                    navigateTo('Album', { id: track.album?.id ?? '', title: track.album?.title });
                  }}
                />
              ) : null}
              <SettingsRow
                icon="information-circle-outline"
                title="Song details"
                onPress={() => setMode('details')}
              />
            </Group>

            <Group title="Your recommendations">
              <SettingsRow
                icon={thumb === 'up' ? 'thumbs-up' : 'thumbs-up-outline'}
                title="More like this"
                selected={thumb === 'up'}
                onPress={() => {
                  setThumb(track.id, thumb === 'up' ? 'none' : 'up');
                  toast(
                    thumb === 'up'
                      ? 'Recommendation feedback removed'
                      : 'Sinc will recommend more like this',
                    'success'
                  );
                  close();
                }}
              />
              <SettingsRow
                icon={thumb === 'down' ? 'thumbs-down' : 'thumbs-down-outline'}
                title="Less like this"
                selected={thumb === 'down'}
                onPress={() => {
                  setThumb(track.id, thumb === 'down' ? 'none' : 'down');
                  toast(
                    thumb === 'down'
                      ? 'Recommendation feedback removed'
                      : 'Sinc will recommend less like this',
                    'success'
                  );
                  close();
                }}
              />
              <SettingsRow
                icon="eye-off-outline"
                title="Never this song"
                selected={trackHidden}
                onPress={() => {
                  if (trackHidden) unhideTrack(track.id);
                  else hideTrack(track.id);
                  toast(
                    trackHidden
                      ? 'Song will be recommended again'
                      : 'Sinc will avoid recommending this song',
                    'success'
                  );
                  close();
                }}
              />
              {artist ? (
                <SettingsRow
                  icon="person-remove-outline"
                  title={`Never ${artist.name}`}
                  selected={artistHidden}
                  onPress={() => {
                    if (artistHidden) unhideArtist(artist.name);
                    else hideArtist(artist.name);
                    toast(
                      artistHidden
                        ? `${artist.name} will be recommended again`
                        : `Sinc will avoid recommending ${artist.name}`,
                      'success'
                    );
                    close();
                  }}
                />
              ) : null}
            </Group>
          </>
        ) : null}

        {mode === 'playlists' ? (
          <>
            <SheetRow
              icon="add"
              label="New playlist"
              tone="accent"
              onPress={() => {
                const playlistId = addPlaylist(nextPlaylistName(playlists), [track]);
                toast('Playlist created with this song', 'success');
                close();
                navigateTo('LocalPlaylist', { id: playlistId });
              }}
            />
            {playlists.map((playlist) => {
              const exists = playlist.tracks.some((item) => item.id === track.id);
              return (
                <SheetRow
                  key={playlist.id}
                  icon={exists ? 'checkmark-circle' : 'musical-notes-outline'}
                  label={playlist.name}
                  detail={`${playlist.tracks.length} songs${exists ? ' · already added' : ''}`}
                  disabled={exists}
                  onPress={() => {
                    addToPlaylist(playlist.id, track);
                    toast(`Added to ${playlist.name}`, 'success');
                    close();
                  }}
                />
              );
            })}
            <PrimaryButton
              label="Back"
              variant="secondary"
              onPress={() => setMode('main')}
              style={{ marginHorizontal: spacing.lg, marginTop: spacing.md }}
            />
          </>
        ) : null}

        {mode === 'details' ? (
          <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
            <Artwork
              uri={track.artworkUrl}
              size={220}
              radius={radii.xl}
              style={{ alignSelf: 'center' }}
            />
            <View
              style={{
                gap: 12,
                padding: spacing.md,
                borderRadius: 22,
                backgroundColor: colors.glass,
              }}
            >
              <DetailLine label="Title" value={track.title} />
              <DetailLine
                label="Artist"
                value={track.artists.map((item) => item.name).join(', ')}
              />
              {track.album ? <DetailLine label="Album" value={track.album.title} /> : null}
              <DetailLine
                label="Duration"
                value={track.durationMs > 0 ? formatDuration(track.durationMs) : 'Unknown'}
              />
              <DetailLine
                label="Source"
                value={
                  track.providerIds.deezer ? 'Deezer' : track.providerIds.itunes ? 'iTunes' : 'Sinc'
                }
              />
              <DetailLine
                label="Offline"
                value={
                  isDownloaded ? 'Downloaded' : isDownloading ? 'Downloading' : 'Not downloaded'
                }
              />
              {track.isrc ? <DetailLine label="ISRC" value={track.isrc} /> : null}
            </View>
            <PrimaryButton label="Back" variant="secondary" onPress={() => setMode('main')} />
          </View>
        ) : null}
      </BottomSheet>

      <ConfirmDialog
        visible={confirmRemoveDownload}
        title={isDownloaded ? 'Delete from this phone?' : 'Cancel this download?'}
        message={
          isDownloaded
            ? 'Its audio, saved lyrics and Canvas are deleted. The song stays in your playlists and likes, and you can download it again.'
            : 'What has been downloaded so far is deleted.'
        }
        confirmLabel={isDownloaded ? 'Delete' : 'Cancel download'}
        cancelLabel={isDownloaded ? 'Cancel' : 'Keep it'}
        destructive
        onCancel={() => setConfirmRemoveDownload(false)}
        onConfirm={() => {
          setConfirmRemoveDownload(false);
          close();
          void deleteDownloads([track.id]).then(({ failed }) =>
            failed > 0
              ? toast('Could not delete the download', 'error')
              : toast(isDownloaded ? 'Deleted from this phone' : 'Download cancelled', 'success')
          );
        }}
      />
    </>
  );
}

function DetailLine({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: spacing.md }}>
      <Text variant="body" color="textSecondary" style={{ width: 78 }}>
        {label}
      </Text>
      <Text variant="body" style={{ flex: 1, fontWeight: '600' }}>
        {value}
      </Text>
    </View>
  );
}

export function SongMenuIcon({
  onPress,
  label = 'More options',
}: {
  onPress: () => void;
  label?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
    >
      <Ionicons name="ellipsis-horizontal" size={20} color={colors.textMuted} />
    </Pressable>
  );
}
