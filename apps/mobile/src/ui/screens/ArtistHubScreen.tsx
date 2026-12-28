import { useCallback, useMemo, useState } from 'react';
import {
  Animated,
  Linking,
  RefreshControl,
  ScrollView,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { ArtistDetail } from '@sinc/shared';
import { formatCompactNumber } from '@sinc/shared';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { Text } from '../components/Text';
import { GlassButton, IconButton, PrimaryButton } from '../components/Buttons';
import { Springy } from '../components/Motion';
import { FilterChip } from '../components/Fields';
import { SongRow } from '../components/SongRow';
import { MediaCard, ArtistCard, SectionRail } from '../components/Cards';
import { SectionHeader } from '../components/Screen';
import { ErrorState, ListSkeleton, SkeletonBlock } from '../components/State';
import { BottomSheet, SheetRow, toast } from '../components/Overlays';
import { ArtistAbout } from '../artist/ArtistAbout';
import { FollowButton, useArtistFollow } from '../artist/ArtistFollow';
import { ArtistHero, ArtistTopBar } from '../artist/ArtistHero';
import { artistLinks } from '../artist/artistLinks';
import { AudiencePanes } from '../artist/AudiencePanes';
import { LatestRelease } from '../artist/LatestRelease';
import { useArtistInsights } from '../artist/useArtistInsights';
import { VideoRail } from '../artist/VideoRail';
import { colors, pageGutter, radii, spacing } from '../theme';
import { musicApi } from '../../api/music';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { safeExternalUrl } from '../../utils/externalUrl';
import { shareEntity } from '../../utils/share';
import { shuffled } from '../../services/local/affinity';
import { openSpotifyUrl, parseSpotifyUrl } from '../../services/providers/spotifyUrl';
import { videoAsTrack, type ArtistVideo } from '../../services/providers/ytmusicArtist';
import { useTrackSelection } from '../selection/useTrackSelection';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import type { RootStackParamList } from '../../app/navigation/types';
import { styles } from './artistHubStyles';
import {
  albumSubtitle,
  artistFactRows,
  artistStory,
  collectDiscography,
  discographyCounts,
  heroHeight,
  latestRelease,
  otherAudience,
  sortDiscography,
  spotifyPane,
  trackPlayCountLabel,
  youtubePane,
  type DiscographySort,
  type DiscographyTab,
} from './artistHubModel';
import { usePageSides } from '../../hooks/usePageSides';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';

type Props = NativeStackScreenProps<RootStackParamList, 'Artist'>;

/** Some artists have a hundred, too many covers to draw at once. */
const FIRST_RELEASES = 24;

const SORT_LABELS: Record<DiscographySort, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  az: 'A–Z',
};

const TAB_LABELS: Record<DiscographyTab, string> = {
  all: 'All',
  albums: 'Albums',
  singles: 'Singles & EPs',
  compilations: 'Compilations',
};

export function ArtistHubScreen({ route, navigation }: Props) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const { width, height } = useWindowDimensions();
  const { id } = route.params;
  const wide = width >= 600;
  const narrow = width < 380;
  const hero = heroHeight(height);
  const [scrollY] = useState(() => new Animated.Value(0));

  const queryClient = useQueryClient();
  const query = useQuery<ArtistDetail>({
    queryKey: ['artist-hub-v3', id],
    queryFn: ({ signal }) =>
      musicApi.getArtistDetail(id, route.params.name, {
        signal,
        // Songs and albums first. A saved page already shows more than that.
        onEarly: musicApi.peekArtistDetail(id)
          ? undefined
          : (early) => queryClient.setQueryData(['artist-hub-v3', id], early),
      }),
    enabled: Boolean(id),
    staleTime: 5 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    // Show the persisted profile immediately, then refresh in the background.
    placeholderData: () => musicApi.peekArtistDetail(id) ?? undefined,
    retry: 1,
  });
  const [showAllTracks, setShowAllTracks] = useState(false);
  const insights = useArtistInsights(query.data, showAllTracks);
  const refreshInsights = insights.refresh;
  // Fetching the query again would only read the saved profile back.
  const reload = useCallback(async () => {
    const catalog = new Promise<unknown>((resolve, reject) => {
      musicApi
        .getArtistDetail(id, route.params.name, { forceRefresh: true, onEarly: resolve })
        .then((detail) => {
          queryClient.setQueryData(['artist-hub-v3', id], detail);
          resolve(detail);
        })
        .catch(reject);
    });
    await Promise.all([catalog, refreshInsights()]);
  }, [id, route.params.name, queryClient, refreshInsights]);
  const pull = usePullToRefresh(reload);

  const downloads = useDownloadsStore((state) => state.downloads);
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');

  const [downloadBusy, setDownloadBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<DiscographyTab>('all');
  const [shownReleases, setShownReleases] = useState(FIRST_RELEASES);
  const [sortOrder, setSortOrder] = useState<DiscographySort>('newest');
  const [moreOpen, setMoreOpen] = useState(false);

  const selection = useTrackSelection();
  const follow = useArtistFollow(query.data?.artist);

  const downloadedIds = useMemo(
    () =>
      new Set(
        downloads
          .filter((entry) => entry.phase === 'completed' && entry.localUri)
          .map((entry) => entry.track.id)
      ),
    [downloads]
  );

  const detail = query.data;
  const artist = detail?.artist;
  const tracks = detail?.topTracks ?? [];
  const displayedTracks = showAllTracks ? tracks : tracks.slice(0, 5);

  const { profile, youtube, plays } = insights;
  const counts = useMemo(
    () =>
      detail
        ? discographyCounts(detail.discography)
        : { all: 0, albums: 0, singles: 0, compilations: 0 },
    [detail]
  );
  const discographyItems = useMemo(() => {
    if (!detail) return [];
    return sortDiscography(collectDiscography(detail.discography, activeTab), sortOrder);
  }, [detail, activeTab, sortOrder]);

  const playQueue = (index: number, shuffle = false) => {
    if (tracks.length === 0) return;
    const queue = shuffle ? shuffled(tracks, Math.random) : tracks;
    void playerService.playQueue(queue, shuffle ? 0 : index);
    navigation.navigate('Player');
  };

  const playVideos = (videos: ArtistVideo[], index: number) => {
    if (!artist) return;
    void playerService.playQueue(
      videos.map((video) => videoAsTrack(video, artist)),
      index
    );
    navigation.navigate('Player');
  };

  const downloadPopular = async () => {
    if (tracks.length === 0) return;
    setDownloadBusy(true);
    const result = await queueTracksForDownload(tracks);
    setDownloadBusy(false);
    toast(
      result.queued > 0
        ? `Downloading ${result.queued} popular song${result.queued === 1 ? '' : 's'}`
        : 'All popular songs are already downloaded',
      result.queued > 0 ? 'success' : 'default'
    );
  };

  const openLink = (url?: string) => {
    // These come from open databases that anyone can edit.
    const safe = safeExternalUrl(url);
    setMoreOpen(false);
    if (!safe) {
      if (url) toast('Could not open this link', 'error');
      return;
    }
    const failed = () => toast('Could not open this link', 'error');
    if (parseSpotifyUrl(safe)) void openSpotifyUrl(safe);
    else Linking.openURL(safe).catch(failed);
  };

  if (query.isLoading && !detail) {
    return (
      <View style={[styles.root, { paddingTop: insets.top, ...sides.pad() }]}>
        <View style={styles.topBarStatic}>
          <GlassButton icon="chevron-back" label="Back" onPress={() => navigation.goBack()} />
        </View>
        <View style={{ height: Math.round(hero * 0.6), overflow: 'hidden' }}>
          <SkeletonBlock height={Math.round(hero * 0.6)} radius={0} />
        </View>
        <View style={{ padding: spacing.lg, gap: spacing.md }}>
          <SkeletonBlock height={30} width="62%" />
          <SkeletonBlock height={14} width="40%" />
          <SkeletonBlock height={52} radius={radii.full} />
          <ListSkeleton rows={5} />
        </View>
      </View>
    );
  }

  if (query.isError || !detail) {
    return (
      <View style={[styles.root, { paddingTop: insets.top, ...sides.pad() }]}>
        <View style={styles.topBarStatic}>
          <GlassButton icon="chevron-back" label="Back" onPress={() => navigation.goBack()} />
        </View>
        <ErrorState
          title="Artist unavailable"
          message={
            query.error instanceof Error
              ? query.error.message
              : 'Could not load this artist profile. Check your connection and try again.'
          }
          onRetry={() => void query.refetch()}
        />
      </View>
    );
  }

  const name = artist?.name ?? route.params.name ?? 'Artist';
  const links = artistLinks(detail.externalLinks, profile, youtube);
  const genres = (profile?.facts?.genres.length ? profile.facts.genres : artist?.genres) ?? [];
  const heroFacts = [
    ...genres.slice(0, 2).map((genre) => genre.charAt(0).toUpperCase() + genre.slice(1)),
    profile?.facts?.country,
  ]
    .filter(Boolean)
    .join(' · ');
  const release = latestRelease(detail.discography);
  const videoRails = [
    { title: 'Music videos', videos: youtube?.videos ?? [] },
    { title: 'Live performances', videos: youtube?.live ?? [] },
  ].map(({ title, videos }) =>
    videos.length > 0 ? (
      <View key={title} style={styles.section}>
        <VideoRail
          title={title}
          videos={videos}
          currentId={currentTrack?.id}
          onPlay={(index) => playVideos(videos, index)}
          onWatch={(video) => openLink(`https://www.youtube.com/watch?v=${video.videoId}`)}
        />
      </View>
    ) : null
  );
  const others = otherAudience(detail.statistics);
  const sources = [
    ...detail.statistics.sourceProviders.filter(
      (source) => source !== 'Audius' || others.includes(source)
    ),
    ...(profile?.spotify ? ['Spotify'] : []),
    ...(youtube ? ['YouTube Music'] : []),
    ...(profile?.facts ? ['Wikidata'] : []),
  ];
  const share = () => {
    setMoreOpen(false);
    void shareEntity({ type: 'artist', id: artist?.id ?? id, title: name });
  };

  return (
    <View style={styles.root}>
      <Animated.ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 96, ...sides.pad() }}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
          useNativeDriver: true,
        })}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            progressViewOffset={insets.top + 44}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.card}
          />
        }
      >
        <ArtistHero
          name={name}
          photo={artist?.artworkUrl}
          facts={heroFacts}
          width={width}
          height={hero}
          sides={sides}
          scrollY={scrollY}
        />

        {/* ---------------------------------------------------------------- */}
        {/* Actions                                                          */}
        {/* ---------------------------------------------------------------- */}
        <View style={[styles.actionRow, narrow && { gap: spacing.xs }]}>
          <Springy
            onPress={() => playQueue(0)}
            disabled={tracks.length === 0}
            label="Play popular songs"
            state={{ disabled: tracks.length === 0 }}
            give={0.9}
            style={[
              styles.playButton,
              narrow && { minWidth: 98 },
              { opacity: tracks.length === 0 ? 0.4 : 1 },
            ]}
          >
            <Ionicons name="play" size={22} color={colors.onAccent} />
            <Text style={styles.playLabel}>Play</Text>
          </Springy>

          <IconButton
            icon="shuffle"
            label="Shuffle popular songs"
            size={52}
            background={colors.glassStrong}
            onPress={() => playQueue(0, true)}
            disabled={tracks.length === 0}
          />

          <FollowButton
            following={follow.following}
            pending={follow.pending}
            error={follow.error}
            followerCount={follow.followerCount}
            onPress={follow.toggle}
          />
        </View>

        <AudiencePanes
          spotify={spotifyPane(profile?.spotify)}
          spotifyLoading={insights.profileLoading}
          youtube={youtubePane(youtube)}
          youtubeLoading={insights.youtubeLoading}
          others={others}
          onOpen={openLink}
        />

        {release ? (
          <View style={{ marginTop: spacing.sm, paddingHorizontal: pageGutter }}>
            <LatestRelease
              release={release}
              onPress={(album) =>
                navigation.navigate('Album', { id: album.id, title: album.title })
              }
            />
          </View>
        ) : null}

        {/* ---------------------------------------------------------------- */}
        {/* Popular tracks                                                   */}
        {/* ---------------------------------------------------------------- */}
        <View style={styles.section}>
          <SectionHeader
            title="Popular"
            subtitle={tracks.length > 0 ? `${tracks.length} songs` : undefined}
            actionLabel={
              selection.active
                ? 'Done'
                : tracks.length === 0
                  ? undefined
                  : downloadBusy
                    ? 'Queuing…'
                    : 'Download'
            }
            onAction={
              selection.active
                ? selection.cancel
                : () => {
                    if (!downloadBusy) void downloadPopular();
                  }
            }
          />

          {tracks.length > 0 ? (
            <>
              <View style={{ gap: 2 }}>
                {displayedTracks.map((track, index) => {
                  const played = plays.get(track.id);
                  const subtitle = played
                    ? `${formatCompactNumber(played.count)} plays on ${played.source}`
                    : (trackPlayCountLabel(track) ?? track.album?.title);
                  return (
                    <SongRow
                      key={track.id}
                      track={track}
                      compact
                      showIndex={index + 1}
                      subtitle={subtitle}
                      downloaded={downloadedIds.has(track.id)}
                      isCurrent={currentTrack?.id === track.id}
                      isPlaying={playing}
                      selectionMode={selection.active}
                      selected={selection.isSelected(track.id)}
                      onLongPress={() => selection.toggle(track.id)}
                      onPress={() => {
                        if (selection.active) selection.toggle(track.id);
                        else playQueue(index);
                      }}
                      onMore={
                        selection.active
                          ? undefined
                          : () =>
                              openSongMenu(track, {
                                sourceLabel: `Artist · ${name}`,
                              })
                      }
                    />
                  );
                })}
              </View>

              {tracks.length > 5 ? (
                <PrimaryButton
                  label={showAllTracks ? 'Show less' : `Show all ${tracks.length}`}
                  variant="secondary"
                  compact
                  style={{ alignSelf: 'center', marginTop: spacing.sm }}
                  onPress={() => setShowAllTracks((prev) => !prev)}
                />
              ) : null}
            </>
          ) : (
            <View style={styles.inlineEmpty}>
              <Ionicons name="musical-notes-outline" size={18} color={colors.textMuted} />
              <Text variant="small">No popular songs were returned for this artist.</Text>
            </View>
          )}
        </View>

        {videoRails[0]}

        {/* ---------------------------------------------------------------- */}
        {/* Discography                                                      */}
        {/* ---------------------------------------------------------------- */}
        <View style={styles.section}>
          <SectionHeader
            title="Discography"
            subtitle={
              counts.all > 0
                ? `${counts.all} release${counts.all === 1 ? '' : 's'}`
                : 'Albums, singles and compilations'
            }
            actionLabel={counts.all > 1 ? SORT_LABELS[sortOrder] : undefined}
            onAction={() =>
              setSortOrder((current) =>
                current === 'newest' ? 'oldest' : current === 'oldest' ? 'az' : 'newest'
              )
            }
          />

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginHorizontal: -pageGutter }}
            contentContainerStyle={styles.filterTabsRow}
          >
            {(Object.keys(TAB_LABELS) as DiscographyTab[]).map((tab) => (
              <FilterChip
                key={tab}
                label={TAB_LABELS[tab]}
                count={counts[tab]}
                active={activeTab === tab}
                onPress={() => setActiveTab(tab)}
              />
            ))}
          </ScrollView>

          {discographyItems.length > 0 ? (
            <SectionRail bleed={pageGutter} key={`${activeTab}:${sortOrder}`}>
              {discographyItems.slice(0, shownReleases).map((album) => (
                <MediaCard
                  kind="record"
                  key={album.id}
                  title={album.title}
                  subtitle={albumSubtitle(album)}
                  artworkUri={album.artworkUrl}
                  width={wide ? 168 : 144}
                  size={wide ? 168 : 144}
                  onPress={() => navigation.navigate('Album', { id: album.id, title: album.title })}
                />
              ))}
              {discographyItems.length > shownReleases ? (
                <Springy
                  onPress={() => setShownReleases(Infinity)}
                  label={`Show all ${discographyItems.length} releases`}
                  give={0.95}
                  style={[styles.moreReleases, { height: wide ? 168 : 144 }]}
                >
                  <Text style={{ fontSize: 24, lineHeight: 30, fontWeight: '900' }}>
                    +{discographyItems.length - shownReleases}
                  </Text>
                  <Text variant="small">Show all</Text>
                </Springy>
              ) : null}
            </SectionRail>
          ) : (
            <View style={styles.inlineEmpty}>
              <Ionicons name="albums-outline" size={18} color={colors.textMuted} />
              <Text variant="small">
                No {TAB_LABELS[activeTab].toLowerCase()} were returned for this artist.
              </Text>
            </View>
          )}
        </View>

        {videoRails[1]}

        <View style={styles.section}>
          <ArtistAbout
            story={artistStory(detail, profile, youtube)}
            facts={artistFactRows(detail, profile?.facts)}
            links={links}
            onOpen={openLink}
          />
        </View>

        {/* ---------------------------------------------------------------- */}
        {/* Similar artists                                                  */}
        {/* ---------------------------------------------------------------- */}
        {detail.relatedArtists.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Similar artists" />
            <SectionRail bleed={pageGutter}>
              {detail.relatedArtists.map((related) => (
                <ArtistCard
                  key={related.id}
                  name={related.name}
                  artworkUri={related.artworkUrl}
                  onPress={() => navigation.push('Artist', { id: related.id, name: related.name })}
                />
              ))}
            </SectionRail>
          </View>
        ) : null}

        {/* ---------------------------------------------------------------- */}
        {/* Playlists                                                        */}
        {/* ---------------------------------------------------------------- */}
        {detail.playlists.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Playlists" />
            <SectionRail bleed={pageGutter}>
              {detail.playlists.map((playlist) => (
                <MediaCard
                  kind="record"
                  key={playlist.id}
                  title={playlist.name}
                  subtitle={
                    playlist.trackCount > 0
                      ? `${playlist.trackCount} songs · ${playlist.owner.name}`
                      : playlist.owner.name
                  }
                  artworkUri={playlist.artworkUrl}
                  width={wide ? 168 : 144}
                  size={wide ? 168 : 144}
                  onPress={() => {
                    if (playlist.id.startsWith('local:')) {
                      navigation.navigate('LocalPlaylist', { id: playlist.id.slice(6) });
                    } else {
                      navigation.navigate('Playlist', { id: playlist.id, name: playlist.name });
                    }
                  }}
                />
              ))}
            </SectionRail>
          </View>
        ) : null}

        <Text variant="caption" style={styles.attribution}>
          {sources.length > 0
            ? `Information from ${sources.join(' · ')}`
            : 'Information from public music catalogs'}
        </Text>
      </Animated.ScrollView>

      <ArtistTopBar
        name={name}
        heroHeight={hero}
        top={insets.top}
        sides={sides}
        scrollY={scrollY}
        onBack={() => navigation.goBack()}
        onShare={share}
        onMore={() => setMoreOpen(true)}
      />

      {selection.active ? (
        <TrackSelectionFooter selection={selection} tracks={tracks} bottomInset={insets.bottom} />
      ) : null}

      <BottomSheet
        visible={moreOpen}
        onClose={() => setMoreOpen(false)}
        title={name}
        subtitle={follow.isRemote ? undefined : 'Follows are saved on this device'}
        scroll
      >
        <SheetRow icon="share-outline" label="Share artist" onPress={share} />
        <SheetRow
          icon="download-outline"
          label="Download popular songs"
          detail={`${tracks.length} song${tracks.length === 1 ? '' : 's'}`}
          disabled={tracks.length === 0 || downloadBusy}
          onPress={() => {
            setMoreOpen(false);
            void downloadPopular();
          }}
        />
        {links.map((link) => (
          <SheetRow
            key={link.label}
            icon={link.icon}
            label={`Open ${link.label}`}
            onPress={() => openLink(link.url)}
          />
        ))}
      </BottomSheet>
    </View>
  );
}
