import { useMemo, type ComponentProps } from 'react';
import { RefreshControl, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { PageHeader, Screen, SectionHeader } from '../components/Screen';
import { Rise } from '../components/Motion';
import {
  ArtistCard,
  CategoryTile,
  MediaCard,
  recordGridSize,
  SectionRail,
} from '../components/Cards';
import { SongRow } from '../components/SongRow';
import { EmptyState, ErrorState, ListSkeleton } from '../components/State';
import { colors, pageGutter, spacing } from '../theme';
import { useHomeFeed } from '../../features/home/useHomeFeed';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import type { RootStackParamList } from '../../app/navigation/types';
import { usePageSides } from '../../hooks/usePageSides';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';

const GRID = {
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: spacing.sm,
  rowGap: spacing.lg,
} as const;

const SUBTITLES: Record<RootStackParamList['BrowseCategory']['kind'], string> = {
  'made-for-you': 'Mixes that follow what you play',
  charts: 'What everyone has on right now',
  'new-releases': 'Albums that just came out',
  moods: 'Pick how it should feel',
};

/** Each mood has the colour of a starter genre. */
const MOODS: Array<{
  name: string;
  color: string;
  icon: ComponentProps<typeof CategoryTile>['icon'];
}> = [
  { name: 'Chill', color: '#7FEBC9', icon: 'cafe' },
  { name: 'Focus', color: '#6F8FFF', icon: 'headset' },
  { name: 'Workout', color: '#FF8B42', icon: 'barbell' },
  { name: 'Late night', color: '#B27BFF', icon: 'moon' },
  { name: 'Feel good', color: '#F5B83D', icon: 'sunny' },
  { name: 'Acoustic', color: '#EFE3CB', icon: 'musical-notes' },
];

export function BrowseCategoryScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'BrowseCategory'>) {
  const { kind, title } = route.params;
  const { width } = usePageSides();
  const { home, sections, personalized } = useHomeFeed();
  const playlists = useLibraryStore((state) => state.playlists);
  const downloads = useDownloadsStore((state) => state.downloads);
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');
  const cardSize = recordGridSize(width);
  const reload = () => Promise.all([home.refetch(), personalized.refetch()]);
  const pull = usePullToRefresh(reload);

  const tileWidth = Math.floor((width - pageGutter * 2 - spacing.sm) / 2);

  const mixes = useMemo(
    () => sections.flatMap((section) => (section.kind === 'mixes' ? section.mixes : [])),
    [sections]
  );
  const moodMixes = useMemo(
    () =>
      mixes.some((mix) => mix.kind === 'mood') ? mixes.filter((mix) => mix.kind === 'mood') : mixes,
    [mixes]
  );
  const downloadedIds = new Set(
    downloads
      .filter((record) => record.phase === 'completed' && record.localUri)
      .map((record) => record.track.id)
  );

  const feed = home.data;
  const popularTracks = feed?.popularTracks ?? [];
  const newAlbums = feed?.newAlbums ?? [];
  const topArtists = feed?.topArtists ?? [];
  const topPlaylists = feed?.topPlaylists ?? [];
  const mixesLoading = kind === 'made-for-you' && personalized.isLoading && mixes.length === 0;
  const mixesError = kind === 'made-for-you' && personalized.isError && mixes.length === 0;
  const loading = mixesLoading || (home.isLoading && !feed && mixes.length === 0);
  const error = mixesError || (home.isError && !feed && mixes.length === 0);
  const errorMessage =
    home.error instanceof Error
      ? home.error.message
      : personalized.error instanceof Error
        ? personalized.error.message
        : 'Check your connection and try again.';

  const playTracks = (tracks: typeof popularTracks, index = 0) => {
    if (tracks.length === 0) return;
    void playerService.playQueue(tracks, index);
  };

  const openPlaylist = (id: string, name: string) => {
    const local = playlists.find((item) => item.id === id);
    if (local) navigation.navigate('LocalPlaylist', { id: local.id });
    else navigation.navigate('Playlist', { id, name });
  };

  const header = (
    <PageHeader title={title} subtitle={SUBTITLES[kind]} onBack={() => navigation.goBack()} />
  );

  if (loading) {
    return (
      <Screen light>
        {header}
        <ListSkeleton rows={7} />
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen light>
        {header}
        <ErrorState
          title={`${title} could not load`}
          message={errorMessage}
          onRetry={() => void reload()}
        />
      </Screen>
    );
  }

  return (
    <Screen
      scroll
      light
      scrollProps={{
        refreshControl: (
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={colors.accent}
          />
        ),
      }}
    >
      {header}

      {kind === 'made-for-you' ? (
        mixes.length > 0 ? (
          <View>
            <View style={GRID}>
              {mixes.map((mix) => (
                <MediaCard
                  kind="record"
                  key={mix.id}
                  title={mix.name.replace(/^Made for you:\s*/i, '') || mix.name}
                  subtitle={mix.description ?? mix.genre}
                  artworkUri={mix.artworkUrl}
                  width={cardSize}
                  size={cardSize}
                  onPress={() => navigation.navigate('Mix', { mix })}
                />
              ))}
            </View>
            <View style={{ height: spacing.xxl }} />
          </View>
        ) : (
          <EmptyState
            icon="sparkles-outline"
            title="No mixes yet"
            message="Play a few songs and Sinc will shape mixes around your taste."
            actionLabel="Find music"
            onAction={() => navigation.navigate('Main', { screen: 'Search' })}
          />
        )
      ) : null}

      {kind === 'charts' ? (
        <View>
          {popularTracks.length > 0 ? (
            <View style={{ marginBottom: 36 }}>
              <SectionHeader title="Top songs" />
              {popularTracks.map((track, index) => (
                <SongRow
                  key={track.id}
                  track={track}
                  showIndex={index + 1}
                  downloaded={downloadedIds.has(track.id)}
                  isCurrent={currentTrack?.id === track.id}
                  isPlaying={playing}
                  onPress={() => playTracks(popularTracks, index)}
                  onMore={() => openSongMenu(track, { sourceLabel: 'Charts' })}
                />
              ))}
            </View>
          ) : null}

          {topArtists.length > 0 ? (
            <View style={{ marginBottom: 36 }}>
              <SectionHeader title="Top artists" />
              <SectionRail bleed={pageGutter}>
                {topArtists.map((artist) => (
                  <ArtistCard
                    key={artist.id}
                    name={artist.name}
                    artworkUri={artist.artworkUrl}
                    onPress={() =>
                      navigation.navigate('Artist', { id: artist.id, name: artist.name })
                    }
                  />
                ))}
              </SectionRail>
            </View>
          ) : null}

          {topPlaylists.length > 0 ? (
            <View style={{ marginBottom: spacing.xxl }}>
              <SectionHeader title="Top playlists" />
              <SectionRail bleed={pageGutter}>
                {topPlaylists.map((playlist) => (
                  <MediaCard
                    kind="record"
                    key={playlist.id}
                    title={playlist.name}
                    subtitle={playlist.trackCount > 0 ? `${playlist.trackCount} songs` : 'Playlist'}
                    artworkUri={playlist.artworkUrl}
                    onPress={() => openPlaylist(playlist.id, playlist.name)}
                  />
                ))}
              </SectionRail>
            </View>
          ) : null}

          {popularTracks.length === 0 && topArtists.length === 0 && topPlaylists.length === 0 ? (
            <EmptyState
              icon="trending-up"
              title="Charts are quiet"
              message="The providers did not return any chart data. Try again in a moment."
              actionLabel="Refresh"
              onAction={() => void home.refetch()}
            />
          ) : null}
        </View>
      ) : null}

      {kind === 'new-releases' ? (
        newAlbums.length > 0 ? (
          <View>
            <View style={GRID}>
              {newAlbums.map((album) => (
                <MediaCard
                  kind="record"
                  key={album.id}
                  title={album.title}
                  subtitle={album.artist.name}
                  artworkUri={album.artworkUrl}
                  width={cardSize}
                  size={cardSize}
                  onPress={() => navigation.navigate('Album', { id: album.id, title: album.title })}
                />
              ))}
            </View>
            <View style={{ height: spacing.xxl }} />
          </View>
        ) : (
          <EmptyState
            icon="disc-outline"
            title="No new releases"
            message="The providers did not return new albums right now."
            actionLabel="Refresh"
            onAction={() => void home.refetch()}
          />
        )
      ) : null}

      {kind === 'moods' ? (
        <View>
          <View style={{ marginBottom: 36 }}>
            <View style={GRID}>
              {MOODS.map((mood, index) => (
                <Rise key={mood.name} delay={index * 45} style={{ width: tileWidth }}>
                  <CategoryTile
                    title={mood.name}
                    color={mood.color}
                    icon={mood.icon}
                    onPress={() =>
                      navigation.navigate('Main', {
                        screen: 'Search',
                        params: { query: mood.name },
                      })
                    }
                  />
                </Rise>
              ))}
            </View>
          </View>

          {moodMixes.length > 0 ? (
            <View>
              <SectionHeader title="Mood mixes" subtitle="From your recent listening" />
              <View style={GRID}>
                {moodMixes.map((mix) => (
                  <MediaCard
                    kind="record"
                    key={mix.id}
                    title={mix.name.replace(/^Made for you:\s*/i, '') || mix.name}
                    subtitle={mix.genre}
                    artworkUri={mix.artworkUrl}
                    width={cardSize}
                    size={cardSize}
                    onPress={() => navigation.navigate('Mix', { mix })}
                  />
                ))}
              </View>
              <View style={{ height: spacing.xxl }} />
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={{ height: spacing.xxl }} />
    </Screen>
  );
}
