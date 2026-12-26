/** Remote playlist detail screen. */
import { useState } from 'react';

import type { CanonicalPlaylist } from '@sinc/shared';
import { useQuery } from '@tanstack/react-query';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { CollectionScaffold } from '../components/CollectionScaffold';

import { GlassButton } from '../components/Buttons';
import { toast } from '../components/Overlays';

import { musicApi } from '../../api/music';

import { useLibraryStore } from '../../services/library/libraryStore';

import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { shareEntity } from '../../utils/share';

import { shuffled } from '../../services/local/affinity';
import type { RootStackParamList } from '../../app/navigation/types';
import { openSpotifyUrl } from '../../services/providers/spotifyUrl';
import { Linking } from 'react-native';
import { QuickAction, useDownloadedIds } from './collectionShared';

function sourceOf(playlist: CanonicalPlaylist): string {
  if (playlist.providerIds.ytmusic) return 'YouTube Music';
  if (playlist.providerIds.audius) return 'Audius';
  if (playlist.providerIds.deezer) return 'Deezer';
  return 'Sinc';
}

export function PlaylistScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'Playlist'>) {
  const { id } = route.params;
  const query = useQuery({
    queryKey: ['playlist', id],
    queryFn: () => musicApi.getPlaylist(id),
    enabled: Boolean(id),
    retry: 1,
  });
  const addPlaylist = useLibraryStore((state) => state.addPlaylist);
  const playlists = useLibraryStore((state) => state.playlists);
  const downloadedIds = useDownloadedIds();
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');
  const [saved, setSaved] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);

  const playlist = query.data?.playlist;
  const tracks = query.data?.tracks ?? [];
  const alreadyCopied = playlist
    ? playlists.some(
        (item) =>
          item.name === playlist.name &&
          item.tracks.length === tracks.length &&
          item.tracks[0]?.id === tracks[0]?.id
      )
    : false;

  const play = (index: number, shuffle = false) => {
    if (tracks.length === 0) return;
    const queue = shuffle ? shuffled(tracks, Math.random) : tracks;
    void playerService.playQueue(queue, shuffle ? 0 : index);
    navigation.navigate('Player');
  };

  const saveCopy = () => {
    if (!playlist || saved) return;
    const newId = addPlaylist(playlist.name, tracks, playlist.description);
    setSaved(true);
    toast('Playlist saved to your library', 'success');
    navigation.navigate('LocalPlaylist', { id: newId });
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
      label="Playlist"
      title={playlist?.name ?? route.params.name ?? 'Playlist'}
      subtitle={playlist?.owner.name}
      description={playlist?.description}
      artworkUri={playlist?.artworkUrl}
      meta={`${tracks.length} songs · ${playlist ? sourceOf(playlist) : 'Sinc'}`}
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
        openSongMenu(track, { sourceLabel: playlist ? `Playlist · ${playlist.name}` : 'Playlist' })
      }
      downloadedIds={downloadedIds}
      currentTrackId={currentTrack?.id}
      isPlaying={playing}
      headerRight={
        playlist ? (
          <GlassButton
            icon="share-outline"
            label="Share playlist"
            onPress={() =>
              void shareEntity({
                type: 'playlist',
                id: playlist.id,
                title: playlist.name,
                subtitle: playlist.owner.name,
              })
            }
          />
        ) : null
      }
      quickActions={
        playlist ? (
          <>
            <QuickAction
              icon={saved || alreadyCopied ? 'checkmark' : 'add'}
              label={saved || alreadyCopied ? 'Saved to library' : 'Save playlist to library'}
              active={saved || alreadyCopied}
              disabled={saved || alreadyCopied}
              onPress={saveCopy}
            />
            <QuickAction
              icon="download-outline"
              label="Download playlist"
              disabled={downloadBusy || tracks.length === 0}
              onPress={() => void downloadAll()}
            />
            {playlist.providerIds?.deezer ? (
              <QuickAction
                icon="open-outline"
                label="Open in Deezer"
                onPress={() =>
                  void Linking.openURL(
                    `https://www.deezer.com/playlist/${playlist.providerIds.deezer}`
                  )
                }
              />
            ) : playlist.providerIds?.ytmusic ? (
              <QuickAction
                icon="open-outline"
                label="Open in YouTube Music"
                onPress={() =>
                  void Linking.openURL(
                    `https://music.youtube.com/playlist?list=${playlist.providerIds.ytmusic}`
                  )
                }
              />
            ) : playlist.providerIds?.spotify ? (
              <QuickAction
                icon="open-outline"
                label="Open in Spotify"
                onPress={() =>
                  void openSpotifyUrl(
                    `https://open.spotify.com/playlist/${playlist.providerIds.spotify}`
                  )
                }
              />
            ) : null}
          </>
        ) : null
      }
      emptyTitle="This playlist is empty"
      emptyMessage="The provider did not return any playable tracks."
    />
  );
}
