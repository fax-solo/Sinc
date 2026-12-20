/** Album detail screen. */
import { useState } from 'react';

import { useQuery } from '@tanstack/react-query';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CollectionScaffold } from '../components/CollectionScaffold';

import { IconButton } from '../components/Buttons';
import { toast } from '../components/Overlays';

import { musicApi } from '../../api/music';

import { useLibraryStore } from '../../services/library/libraryStore';

import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { shareEntity } from '../../utils/share';

import { shuffled } from '../../services/local/affinity';
import type { RootStackParamList } from '../../app/navigation/types';
import { QuickAction, useDownloadedIds } from './collectionShared';

export function AlbumScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'Album'>) {
  const { id } = route.params;
  const query = useQuery({
    queryKey: ['album', id],
    queryFn: () => musicApi.getAlbum(id),
    enabled: Boolean(id),
    retry: 1,
  });
  const followedAlbums = useLibraryStore((state) => state.followedAlbums);
  const toggleFollowAlbum = useLibraryStore((state) => state.toggleFollowAlbum);
  const downloadedIds = useDownloadedIds();
  const currentTrack = usePlayerStore(selectCurrentTrack);
  const playing = usePlayerStore((state) => state.status === 'playing');
  const [downloadBusy, setDownloadBusy] = useState(false);

  const album = query.data?.album;
  const tracks = query.data?.tracks ?? [];
  const saved = album ? followedAlbums.some((item) => item.id === album.id) : false;
  const alreadyDownloaded =
    tracks.length > 0 && tracks.every((track) => downloadedIds.has(track.id));

  const play = (index: number, shuffle = false) => {
    if (tracks.length === 0) return;
    const queue = shuffle ? shuffled(tracks, Math.random) : tracks;
    void playerService.playQueue(queue, shuffle ? 0 : index);
    navigation.navigate('Player');
  };

  const downloadAll = async () => {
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

  return (
    <CollectionScaffold
      label="Album"
      title={album?.title ?? route.params.title ?? 'Album'}
      subtitle={album?.artist.name}
      artworkUri={album?.artworkUrl}
      meta={
        album
          ? `${tracks.length} songs${album.releaseDate ? ` · ${album.releaseDate.slice(0, 4)}` : ''}`
          : undefined
      }
      tracks={tracks}
      loading={query.isLoading}
      error={query.isError}
      errorMessage={query.error instanceof Error ? query.error.message : undefined}
      onBack={() => navigation.goBack()}
      onRetry={() => void query.refetch()}
      onPlayAll={() => play(0)}
      onShuffleAll={() => play(0, true)}
      onPlayTrack={(_track, index) => play(index)}
      onMoreTrack={(track) =>
        openSongMenu(track, { sourceLabel: album ? `Album · ${album.title}` : 'Album' })
      }
      downloadedIds={downloadedIds}
      currentTrackId={currentTrack?.id}
      isPlaying={playing}
      headerRight={
        album ? (
          <IconButton
            icon="share-outline"
            label="Share album"
            size={38}
            background="rgba(255,255,255,0.08)"
            onPress={() =>
              void shareEntity({
                type: 'album',
                id: album.id,
                title: album.title,
                subtitle: album.artist.name,
              })
            }
          />
        ) : null
      }
      quickActions={
        album ? (
          <>
            <QuickAction
              icon={saved ? 'bookmark' : 'bookmark-outline'}
              label={saved ? 'Remove saved album' : 'Save album'}
              active={saved}
              onPress={() => {
                toggleFollowAlbum(album);
                toast(saved ? 'Removed album from your library' : 'Album saved', 'success');
              }}
            />
            <QuickAction
              icon={alreadyDownloaded ? 'checkmark-circle' : 'download-outline'}
              label={alreadyDownloaded ? 'Album downloaded' : 'Download album'}
              active={alreadyDownloaded}
              disabled={downloadBusy || tracks.length === 0}
              onPress={() => void downloadAll()}
            />
          </>
        ) : null
      }
      emptyTitle="This album has no tracks"
      emptyMessage="The provider returned an empty track list."
    />
  );
}
