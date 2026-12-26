/** Daily mix detail screen. */
import { useEffect, useMemo, useState } from 'react';

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { CollectionScaffold } from '../components/CollectionScaffold';

import { GlassButton } from '../components/Buttons';
import { toast } from '../components/Overlays';

import { musicApi, type DailyMix } from '../../api/music';
import { getCachedPersonalizedHome } from '../../api/resultCache';
import { useAuthStore } from '../../features/auth/authStore';
import { useLibraryStore } from '../../services/library/libraryStore';

import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { shareEntity } from '../../utils/share';

import { shuffled } from '../../services/local/affinity';
import type { RootStackParamList } from '../../app/navigation/types';
import { QuickAction, useDownloadedIds } from './collectionShared';

const EMPTY_LIBRARY = {
  playlists: [],
  recentlyPlayedPlaylistIds: [],
  downloadedTracks: [],
  followedArtists: [],
  followedAlbums: [],
};

function findMix(
  feed: { sections: Array<{ kind: string; mixes?: DailyMix[] }> } | null,
  mixId: string
): DailyMix | null {
  for (const section of feed?.sections ?? []) {
    if (section.kind === 'mixes') {
      const found = section.mixes?.find((mix) => mix.id === mixId);
      if (found) return found;
    }
  }
  return null;
}

export function MixScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'Mix'>) {
  const { mix: routeMix, mixId } = route.params;
  const userId = useAuthStore((state) => state.user.id);
  const addPlaylist = useLibraryStore((state) => state.addPlaylist);
  const downloadedIds = useDownloadedIds();
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');
  const [remoteMix, setRemoteMix] = useState<DailyMix | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [loadError, setLoadError] = useState(!routeMix && !mixId);
  const [saved, setSaved] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);

  const cachedMix = useMemo(() => {
    if (routeMix) return routeMix;
    if (!mixId) return null;
    return findMix(getCachedPersonalizedHome(userId)?.data ?? null, mixId);
  }, [routeMix, mixId, userId]);
  const mix = cachedMix ?? remoteMix;
  const loading = !mix && !loadError;

  useEffect(() => {
    if (cachedMix || !mixId || loadError) return;
    let active = true;
    void musicApi
      .getPersonalizedHomeFeed(EMPTY_LIBRARY)
      .then((feed) => {
        if (!active) return;
        const found = findMix(feed, mixId);
        if (found) setRemoteMix(found);
        else setLoadError(true);
      })
      .catch(() => {
        if (active) setLoadError(true);
      });
    return () => {
      active = false;
    };
  }, [cachedMix, mixId, retryKey, loadError]);

  const play = (index: number, shuffle = false) => {
    if (!mix || mix.tracks.length === 0) return;
    const queue = shuffle ? shuffled(mix.tracks, Math.random) : mix.tracks;
    void playerService.playQueue(queue, shuffle ? 0 : index);
    navigation.navigate('Player');
  };

  const saveMix = () => {
    if (!mix || saved) return;
    const newId = addPlaylist(
      mix.name,
      mix.tracks,
      mix.description ?? `A ${mix.kind} mix from Sinc.`
    );
    setSaved(true);
    toast('Mix saved as a playlist', 'success');
    navigation.navigate('LocalPlaylist', { id: newId });
  };

  const downloadAll = async () => {
    if (!mix) return;
    setDownloadBusy(true);
    const result = await queueTracksForDownload(mix.tracks);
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
      label="Made for you"
      title={mix ? mix.name.replace(/^Made for you:\s*/i, '') || mix.name : 'Mix'}
      description={mix?.description}
      artworkUri={mix?.artworkUrl}
      meta={mix ? `${mix.tracks.length} songs` : undefined}
      tracks={mix?.tracks ?? []}
      loading={loading}
      error={loadError}
      errorMessage="This mix is no longer available. Mixes change as your listening changes."
      onBack={() => navigation.goBack()}
      onRetry={() => {
        setLoadError(false);
        setRemoteMix(null);
        setRetryKey((key) => key + 1);
      }}
      onPlayAll={() => play(0)}
      onShuffleAll={() => play(0, true)}
      onPlayTrack={(_track, index) => play(index)}
      onMoreTrack={(track) =>
        openSongMenu(track, { sourceLabel: mix ? `Mix · ${mix.name}` : 'Mix' })
      }
      downloadedIds={downloadedIds}
      currentTrackId={currentTrack?.id}
      isPlaying={playing}
      headerRight={
        mix ? (
          <GlassButton
            icon="share-outline"
            label="Share mix"
            onPress={() =>
              void shareEntity({
                type: 'mix',
                id: mix.id,
                title: mix.name,
                subtitle: mix.genre,
                songs: mix.tracks
                  .slice(0, 5)
                  .map((song) => `• ${song.title} — ${song.artists[0]?.name ?? 'Unknown Artist'}`),
              })
            }
          />
        ) : null
      }
      quickActions={
        mix ? (
          <>
            <QuickAction
              icon={saved ? 'checkmark' : 'add'}
              label={saved ? 'Mix saved' : 'Save mix as playlist'}
              active={saved}
              disabled={saved}
              onPress={saveMix}
            />
            <QuickAction
              icon="download-outline"
              label="Download mix"
              disabled={downloadBusy || mix.tracks.length === 0}
              onPress={() => void downloadAll()}
            />
          </>
        ) : null
      }
      emptyTitle="This mix is empty"
      emptyMessage="Play more music and Sinc will rebuild it."
    />
  );
}
