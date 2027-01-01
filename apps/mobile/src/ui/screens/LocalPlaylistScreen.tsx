/** On-device playlist detail screen. */
import { useState, type ComponentProps } from 'react';
import { View } from 'react-native';

import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { CollectionScaffold } from '../components/CollectionScaffold';
import { Text } from '../components/Text';
import { GlassButton, IconButton } from '../components/Buttons';
import { Springy } from '../components/Motion';
import { Notice } from '../components/Rows';
import { BottomSheet, ConfirmDialog, SheetRow, toast } from '../components/Overlays';
import { EmptyState } from '../components/State';
import { colors, spacing } from '../theme';

import { useLibraryStore } from '../../services/library/libraryStore';

import { tidyPlaylistCovers } from '../../services/library/playlistCovers';
import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';

import { playlistArtworkUrl } from '../../components/PlaylistCover';
import { shuffled } from '../../services/local/affinity';
import type { RootStackParamList } from '../../app/navigation/types';
import {
  removeSharedLink,
  sharePlaylist,
  stopSharingPlaylist,
} from '../../services/online/sharedPlaylists';
import { isOnlineConfigured } from '../../services/online/onlineApi';
import { useProfileStore } from '../../features/profile/profileStore';
import { shareEntity } from '../../utils/share';
import { useDownloadedIds } from './collectionShared';
import { usePageSides } from '../../hooks/usePageSides';

export function LocalPlaylistScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'LocalPlaylist'>) {
  const sides = usePageSides();
  const playlist = useLibraryStore((state) =>
    state.playlists.find((item) => item.id === route.params.id)
  );
  const removeFromPlaylist = useLibraryStore((state) => state.removeFromPlaylist);
  const reorderPlaylistTracks = useLibraryStore((state) => state.reorderPlaylistTracks);
  const duplicatePlaylist = useLibraryStore((state) => state.duplicatePlaylist);
  const deletePlaylist = useLibraryStore((state) => state.deletePlaylist);
  const recordPlaylistPlayed = useLibraryStore((state) => state.recordPlaylistPlayed);
  const downloadedIds = useDownloadedIds();
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');
  const [reorderMode, setReorderMode] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const sharedAs = useProfileStore((state) => state.displayName.trim() || state.username.trim());
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [selectionActive, setSelectionActive] = useState(false);

  const tracks = playlist?.tracks ?? [];
  const cover = playlist?.coverArtworkUrl ?? playlistArtworkUrl(tracks);
  const downloadedCount = tracks.filter((track) => downloadedIds.has(track.id)).length;

  const play = (index: number, shuffle = false) => {
    if (!playlist || tracks.length === 0) return;
    recordPlaylistPlayed(playlist.id);
    const queue = shuffle ? shuffled(tracks, Math.random) : tracks;
    void playerService.playQueue(queue, shuffle ? 0 : index);
    navigation.navigate('Player');
  };

  const downloadAll = async () => {
    if (!playlist) return;
    setDownloadBusy(true);
    const result = await queueTracksForDownload(tracks);
    setDownloadBusy(false);
    toast(
      result.queued > 0
        ? `Downloading ${result.queued} song${result.queued === 1 ? '' : 's'}`
        : 'All songs are already downloaded or downloading',
      result.queued > 0 ? 'success' : 'default'
    );
  };

  const share = async () => {
    if (!playlist || shareBusy) return;
    setShareBusy(true);
    try {
      const id = await sharePlaylist(playlist.id);
      setShareBusy(false);
      await shareEntity({ type: 'playlist', id, title: playlist.name });
    } catch (error) {
      setShareBusy(false);
      toast(error instanceof Error ? error.message : 'Could not share the playlist', 'error');
    }
  };

  const stopSharing = async () => {
    if (!playlist) return;
    try {
      await stopSharingPlaylist(playlist.id);
      toast('The link no longer works', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not remove the link', 'error');
    }
  };

  if (!playlist) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background, ...sides.pad(spacing.lg) }}>
        <View style={{ flexDirection: 'row', paddingTop: spacing.xxl }}>
          <GlassButton icon="chevron-back" label="Back" onPress={() => navigation.goBack()} />
        </View>
        <EmptyState
          icon="list-outline"
          title="Playlist not found"
          message="It may have been deleted on this device."
          actionLabel="Back to library"
          onAction={() =>
            navigation.navigate('Main', {
              screen: 'Library',
              params: { category: 'Playlists' },
            })
          }
        />
      </View>
    );
  }

  return (
    <>
      <CollectionScaffold
        label="Playlist"
        title={playlist.name}
        subtitle="Made by you"
        description={playlist.description}
        artworkUri={cover}
        meta={`${downloadedCount} of ${playlist.tracks.length} downloaded`}
        tracks={tracks}
        onBack={() => navigation.goBack()}
        onPlayAll={() => play(0)}
        onShuffleAll={() => play(0, true)}
        onPlayTrack={(_track, index) => play(index)}
        onMoreTrack={
          reorderMode
            ? undefined
            : (track) =>
                openSongMenu(track, {
                  sourceLabel: `Playlist · ${playlist.name}`,
                  onRemoveFromPlaylist: () => {
                    removeFromPlaylist(playlist.id, track.id);
                    toast('Removed from playlist', 'success');
                  },
                })
        }
        downloadedIds={downloadedIds}
        currentTrackId={currentTrack?.id}
        isPlaying={playing}
        selectionEnabled={!reorderMode}
        onSelectionActiveChange={setSelectionActive}
        onSelectionRemove={(selected) => {
          for (const track of selected) removeFromPlaylist(playlist.id, track.id);
        }}
        headerRight={
          <View style={{ flexDirection: 'row', gap: spacing.xs }}>
            {isOnlineConfigured() && tracks.length > 0 ? (
              <GlassButton
                icon={shareBusy ? 'hourglass-outline' : 'share-social-outline'}
                label="Share playlist"
                onPress={() => (playlist.share ? void share() : setShareOpen(true))}
              />
            ) : null}
            <GlassButton
              icon="ellipsis-horizontal"
              label="Playlist options"
              onPress={() => setActionsOpen(true)}
            />
          </View>
        }
        beforeTracks={
          <View style={{ marginTop: spacing.lg, gap: spacing.sm }}>
            <View style={{ flexDirection: 'row', gap: spacing.xs }}>
              <SmallAction
                icon="create-outline"
                label="Edit"
                onPress={() =>
                  navigation.navigate('PlaylistEditor', {
                    playlistId: playlist.id,
                    mode: 'edit',
                  })
                }
              />
              <SmallAction
                icon="add"
                label="Add songs"
                onPress={() => navigation.navigate('AddSongs', { playlistId: playlist.id })}
              />
              <SmallAction
                icon="download-outline"
                label={downloadBusy ? 'Starting…' : 'Download'}
                disabled={downloadBusy || tracks.length === 0}
                onPress={() => void downloadAll()}
              />
              <SmallAction
                icon="swap-vertical"
                label={reorderMode ? 'Done' : 'Reorder'}
                active={reorderMode}
                disabled={selectionActive}
                onPress={() => setReorderMode((value) => !value)}
              />
            </View>
            {reorderMode ? (
              <Notice icon="swap-vertical" tone="accent">
                Use the arrows to move songs. Changes save immediately.
              </Notice>
            ) : null}
          </View>
        }
        renderTrailing={
          reorderMode
            ? (_track, index) => (
                <View style={{ flexDirection: 'row', gap: 2 }}>
                  <IconButton
                    icon="chevron-up"
                    label={`Move ${_track.title} up`}
                    size={34}
                    background={colors.glassStrong}
                    disabled={index === 0}
                    onPress={() => reorderPlaylistTracks(playlist.id, index, index - 1)}
                  />
                  <IconButton
                    icon="chevron-down"
                    label={`Move ${_track.title} down`}
                    size={34}
                    background={colors.glassStrong}
                    disabled={index === tracks.length - 1}
                    onPress={() => reorderPlaylistTracks(playlist.id, index, index + 1)}
                  />
                </View>
              )
            : undefined
        }
        emptyTitle="This playlist is empty"
        emptyMessage="Add songs from Search, your library, or any album and playlist."
        emptyActionLabel="Add songs"
        onEmptyAction={() => navigation.navigate('AddSongs', { playlistId: playlist.id })}
      />

      <BottomSheet
        visible={actionsOpen}
        onClose={() => setActionsOpen(false)}
        title={playlist.name}
        subtitle={`${playlist.tracks.length} songs`}
      >
        <SheetRow
          icon="create-outline"
          label="Edit details"
          onPress={() => {
            setActionsOpen(false);
            navigation.navigate('PlaylistEditor', { playlistId: playlist.id, mode: 'edit' });
          }}
        />
        <SheetRow
          icon="image-outline"
          label="Change picture"
          onPress={() => {
            setActionsOpen(false);
            navigation.navigate('PlaylistEditor', { playlistId: playlist.id, mode: 'edit' });
          }}
        />
        <SheetRow
          icon="add"
          label="Add songs"
          onPress={() => {
            setActionsOpen(false);
            navigation.navigate('AddSongs', { playlistId: playlist.id });
          }}
        />
        <SheetRow
          icon="download-outline"
          label="Download all"
          onPress={() => {
            setActionsOpen(false);
            void downloadAll();
          }}
        />
        <SheetRow
          icon="copy-outline"
          label="Duplicate playlist"
          onPress={() => {
            setActionsOpen(false);
            const nextId = duplicatePlaylist(playlist.id);
            if (nextId) {
              toast('Playlist duplicated', 'success');
              navigation.navigate('LocalPlaylist', { id: nextId });
            } else {
              toast('Could not duplicate playlist', 'error');
            }
          }}
        />
        {playlist.share ? (
          <SheetRow
            icon="link-outline"
            label="Stop sharing"
            onPress={() => {
              setActionsOpen(false);
              void stopSharing();
            }}
          />
        ) : null}
        <SheetRow
          icon="trash-outline"
          label="Delete playlist"
          tone="danger"
          onPress={() => {
            setActionsOpen(false);
            setDeleteOpen(true);
          }}
        />
      </BottomSheet>

      <ConfirmDialog
        visible={shareOpen}
        title="Share this playlist?"
        message={`Anyone with the link can see its name, its songs${
          sharedAs ? ` and your name, “${sharedAs}”` : ''
        }. After changing it, share it again to update the link.`}
        confirmLabel="Share"
        onCancel={() => setShareOpen(false)}
        onConfirm={() => {
          setShareOpen(false);
          void share();
        }}
      />

      <ConfirmDialog
        visible={deleteOpen}
        title="Delete playlist?"
        message={`“${playlist.name}” will be removed. Downloaded audio files stay on this device.`}
        confirmLabel="Delete"
        destructive
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => {
          setDeleteOpen(false);
          // Its link would stay online with nobody able to remove it.
          if (playlist.share) void removeSharedLink(playlist.share).catch(() => undefined);
          deletePlaylist(playlist.id);
          tidyPlaylistCovers();
          toast('Playlist deleted', 'success');
          navigation.navigate('Main', {
            screen: 'Library',
            params: { category: 'Playlists' },
          });
        }}
      />
    </>
  );
}

function SmallAction({
  icon,
  label,
  onPress,
  active,
  disabled,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <Springy
      onPress={onPress}
      disabled={disabled}
      label={label}
      state={{ selected: Boolean(active), disabled: Boolean(disabled) }}
      give={0.92}
      outerStyle={{ flex: 1 }}
      style={{
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        height: 66,
        borderRadius: 20,
        backgroundColor: active ? colors.accentSoft : colors.glass,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Ionicons name={icon} size={20} color={active ? colors.accentBright : colors.text} />
      <Text
        variant="small"
        numberOfLines={1}
        style={{ color: active ? colors.accentBright : colors.text, fontWeight: '700' }}
      >
        {label}
      </Text>
    </Springy>
  );
}
