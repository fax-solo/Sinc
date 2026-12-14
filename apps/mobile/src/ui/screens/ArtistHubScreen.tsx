import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { LinearGradient } from 'react-native-linear-gradient';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { ArtistDetail, ArtistFollowState, CanonicalArtist, ExternalLinks } from '@sinc/shared';
import { formatCompactNumber } from '@sinc/shared';
import { Text } from '../components/Text';
import { IconButton, PrimaryButton } from '../components/Buttons';
import { FilterChip } from '../components/Fields';
import { SongRow } from '../components/SongRow';
import { MediaCard, ArtistCard, SectionRail } from '../components/Cards';
import { SectionHeader } from '../components/Screen';
import { ErrorState, ListSkeleton, SkeletonBlock } from '../components/State';
import { BottomSheet, SheetRow, toast } from '../components/Overlays';
import { colors, radii, spacing } from '../theme';
import { musicApi } from '../../api/music';
import { getArtistStatisticsClient } from '../../api/artistStatistics';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { shareEntity } from '../../utils/share';
import { shuffled } from '../../services/local/affinity';
import { openSpotifyUrl } from '../../services/providers/spotifyUrl';
import { useTrackSelection } from '../selection/useTrackSelection';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import type { RootStackParamList } from '../../app/navigation/types';
import {
  albumSubtitle,
  buildStatTiles,
  collectDiscography,
  discographyCounts,
  hasAudienceMetrics,
  heroHeight,
  heroNameSize,
  isArtistFollowed,
  isLongBiography,
  releaseCount,
  sortDiscography,
  trackPlayCountLabel,
  type DiscographySort,
  type DiscographyTab,
} from './artistHubModel';

type Props = NativeStackScreenProps<RootStackParamList, 'Artist'>;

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

/**
 * Follow interaction.
 *
 * - Local build (no account backend): follows the on-device library entry.
 *   This is deliberately NOT presented as a global follower count.
 * - Hosted build (a registered statistics client): reads/writes the server
 *   follow state, with pending and error states. The button never shows
 *   "Following" before the server confirms it.
 */
function useArtistFollow(artist: CanonicalArtist | undefined) {
  const followedArtists = useLibraryStore((state) => state.followedArtists);
  const toggleFollowArtist = useLibraryStore((state) => state.toggleFollowArtist);
  const client = getArtistStatisticsClient();
  const artistId = artist?.id;

  const [remote, setRemote] = useState<ArtistFollowState | null>(null);
  const [pending, setPending] = useState(false);
  const [errorState, setErrorState] = useState<{ artistId: string; message: string } | null>(null);

  useEffect(() => {
    if (!client || !artistId) return;
    let cancelled = false;
    client
      .getFollowState(artistId)
      .then((state) => {
        if (!cancelled) setRemote(state);
      })
      .catch(() => {
        if (!cancelled) setErrorState({ artistId, message: 'Could not load follow state' });
      });
    return () => {
      cancelled = true;
    };
  }, [client, artistId]);

  // Ignore state that belongs to a previously viewed artist.
  const currentRemote = remote && remote.artistId === artistId ? remote : null;
  const error = errorState && errorState.artistId === artistId ? errorState.message : null;
  const following = client
    ? Boolean(currentRemote?.following)
    : isArtistFollowed(followedArtists, artist);

  const toggle = async () => {
    if (!artist) return;
    if (!client) {
      // Synchronous local toggle: no loading state is faked.
      toggleFollowArtist(artist);
      return;
    }
    setPending(true);
    setErrorState(null);
    try {
      const next = following
        ? await client.unfollow(artist.id)
        : await client.follow(artist.id, artist.name);
      setRemote(next);
    } catch (err) {
      setErrorState({
        artistId: artist.id,
        message: err instanceof Error ? err.message : 'Follow failed',
      });
    } finally {
      setPending(false);
    }
  };

  return {
    following,
    followerCount: client ? currentRemote?.followerCount : undefined,
    pending,
    error,
    isRemote: Boolean(client),
    toggle: () => void toggle(),
  };
}

function FollowButton({
  following,
  pending,
  error,
  followerCount,
  onPress,
}: {
  following: boolean;
  pending: boolean;
  error: string | null;
  followerCount?: number;
  onPress: () => void;
}) {
  return (
    <View style={{ alignItems: 'flex-start' }}>
      <Pressable
        onPress={onPress}
        disabled={pending}
        accessibilityRole="button"
        accessibilityLabel={following ? 'Unfollow artist' : 'Follow artist'}
        accessibilityState={{ busy: pending, selected: following }}
        style={({ pressed }) => [
          styles.followButton,
          following ? styles.followingButton : styles.notFollowingButton,
          { opacity: pending ? 0.6 : pressed ? 0.75 : 1 },
        ]}
      >
        {pending ? (
          <ActivityIndicator size="small" color={following ? colors.accent : colors.text} />
        ) : (
          <Ionicons
            name={following ? 'heart' : 'heart-outline'}
            size={17}
            color={following ? colors.accent : colors.text}
          />
        )}
        <Text
          variant="bodyStrong"
          style={{ color: following ? colors.accent : colors.text }}
          numberOfLines={1}
        >
          {pending ? 'Saving…' : following ? 'Following' : 'Follow'}
        </Text>
      </Pressable>
      {typeof followerCount === 'number' ? (
        <Text variant="caption" style={{ marginTop: 3 }}>
          {formatCompactNumber(followerCount)} followers
        </Text>
      ) : null}
      {error ? (
        <Text variant="caption" style={{ color: colors.error, marginTop: 3 }} numberOfLines={1}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function StatTile({
  value,
  label,
  source,
  wide,
}: {
  value: string;
  label: string;
  source: string;
  wide: boolean;
}) {
  return (
    <View style={[styles.statTile, wide ? styles.statTileWide : null]}>
      <Text variant="title" style={styles.statValue} numberOfLines={1}>
        {value}
      </Text>
      <Text variant="small" style={styles.statLabel} numberOfLines={1}>
        {label}
      </Text>
      <Text variant="caption" style={styles.statSource} numberOfLines={1}>
        {source}
      </Text>
    </View>
  );
}

export function ArtistHubScreen({ route, navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { id } = route.params;
  const wide = width >= 600;
  const hero = heroHeight(height);
  const nameSize = heroNameSize(width);

  const query = useQuery<ArtistDetail>({
    queryKey: ['artist-hub-v3', id],
    queryFn: ({ signal }) => musicApi.getArtistDetail(id, route.params.name, { signal }),
    enabled: Boolean(id),
    staleTime: 5 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    // Show the persisted profile immediately, then refresh in the background.
    placeholderData: () => musicApi.peekArtistDetail(id) ?? undefined,
    retry: 1,
  });

  const downloads = useDownloadsStore((state) => state.downloads);
  const currentTrack = usePlayerStore(selectCurrentTrack);
  const playing = usePlayerStore((state) => state.status === 'playing');

  const [downloadBusy, setDownloadBusy] = useState(false);
  const [bioExpanded, setBioExpanded] = useState(false);
  const [showAllTracks, setShowAllTracks] = useState(false);
  const [activeTab, setActiveTab] = useState<DiscographyTab>('all');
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

  const tiles = useMemo(() => buildStatTiles(detail?.statistics), [detail?.statistics]);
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
    if (!url) return;
    setMoreOpen(false);
    if (url.includes('open.spotify.com')) {
      void openSpotifyUrl(url);
    } else {
      void Linking.openURL(url);
    }
  };

  if (query.isLoading && !detail) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topBarStatic}>
          <IconButton
            icon="chevron-back"
            label="Back"
            size={40}
            background={colors.card}
            onPress={() => navigation.goBack()}
          />
        </View>
        <View style={{ height: Math.round(hero * 0.55), overflow: 'hidden' }}>
          <SkeletonBlock height={Math.round(hero * 0.55)} radius={0} />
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
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topBarStatic}>
          <IconButton
            icon="chevron-back"
            label="Back"
            size={40}
            background={colors.card}
            onPress={() => navigation.goBack()}
          />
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

  const links: ExternalLinks = detail.externalLinks;
  const hasLinks = Object.values(links).some(Boolean);
  const releases = releaseCount(detail);
  const biography = detail.biography?.trim();
  const canExpandBio = isLongBiography(biography);
  const genres = artist?.genres ?? [];

  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching && !query.isLoading}
            onRefresh={() => void query.refetch()}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.card}
          />
        }
      >
        {/* ---------------------------------------------------------------- */}
        {/* Hero                                                             */}
        {/* ---------------------------------------------------------------- */}
        <View style={{ height: hero }}>
          {artist?.artworkUrl ? (
            <Image
              source={{ uri: artist.artworkUrl }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              accessibilityLabel={`${artist.name} photo`}
            />
          ) : (
            <LinearGradient
              colors={['#143D28', '#0B0F0E']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={StyleSheet.absoluteFill}
            >
              <View style={styles.heroFallbackIcon}>
                <Ionicons name="mic" size={64} color="rgba(255,255,255,0.16)" />
              </View>
            </LinearGradient>
          )}

          {/* Bottom fade keeps the artist name readable on bright artwork. */}
          <LinearGradient
            colors={[
              'rgba(11,15,14,0.10)',
              'rgba(11,15,14,0.48)',
              'rgba(11,15,14,0.92)',
              colors.background,
            ]}
            locations={[0, 0.42, 0.78, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />

          <View style={[styles.topBar, { top: insets.top + spacing.xs }]}>
            <IconButton
              icon="chevron-back"
              label="Back"
              size={40}
              background="rgba(0,0,0,0.45)"
              onPress={() => navigation.goBack()}
            />
            <View style={{ flexDirection: 'row', gap: spacing.xs }}>
              <IconButton
                icon="share-outline"
                label="Share artist"
                size={40}
                background="rgba(0,0,0,0.45)"
                onPress={() =>
                  void shareEntity({
                    type: 'artist',
                    id: artist?.id ?? id,
                    title: artist?.name ?? 'Artist',
                  })
                }
              />
              <IconButton
                icon="ellipsis-horizontal"
                label="More artist options"
                size={40}
                background="rgba(0,0,0,0.45)"
                onPress={() => setMoreOpen(true)}
              />
            </View>
          </View>

          <View style={styles.heroContent}>
            <Text variant="micro" style={styles.heroEyebrow}>
              Artist
            </Text>
            <Text
              variant="display"
              numberOfLines={2}
              style={[
                styles.artistName,
                { fontSize: nameSize, lineHeight: Math.round(nameSize * 1.12) },
              ]}
            >
              {artist?.name ?? route.params.name ?? 'Artist'}
            </Text>

            <View style={styles.metaRow}>
              {detail.country ? (
                <View style={styles.metaChip}>
                  <Ionicons name="location-outline" size={12} color={colors.textSecondary} />
                  <Text variant="caption" style={{ color: colors.textSecondary }}>
                    {detail.country}
                  </Text>
                </View>
              ) : null}
              {releases > 0 ? (
                <View style={styles.metaChip}>
                  <Ionicons name="albums-outline" size={12} color={colors.textSecondary} />
                  <Text variant="caption" style={{ color: colors.textSecondary }}>
                    {releases} release{releases === 1 ? '' : 's'}
                  </Text>
                </View>
              ) : null}
              {detail.lifeSpan?.begin ? (
                <View style={styles.metaChip}>
                  <Ionicons name="calendar-outline" size={12} color={colors.textSecondary} />
                  <Text variant="caption" style={{ color: colors.textSecondary }}>
                    {detail.lifeSpan.begin.slice(0, 4)}
                    {detail.lifeSpan.end ? `–${detail.lifeSpan.end.slice(0, 4)}` : ''}
                  </Text>
                </View>
              ) : null}
            </View>

            {genres.length > 0 ? (
              <View style={styles.genreRow}>
                {genres.slice(0, wide ? 5 : 3).map((genre) => (
                  <View key={genre} style={styles.genreChip}>
                    <Text variant="caption" style={{ color: colors.text }}>
                      {genre}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        </View>

        {/* ---------------------------------------------------------------- */}
        {/* Actions                                                          */}
        {/* ---------------------------------------------------------------- */}
        <View style={styles.actionRow}>
          <Pressable
            onPress={() => playQueue(0)}
            disabled={tracks.length === 0}
            accessibilityRole="button"
            accessibilityLabel="Play popular songs"
            accessibilityState={{ disabled: tracks.length === 0 }}
            style={({ pressed }) => [
              styles.playButton,
              {
                opacity: tracks.length === 0 ? 0.4 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <Ionicons name="play" size={19} color={colors.onAccent} />
            <Text variant="bodyLarge" style={{ color: colors.onAccent, fontWeight: '800' }}>
              Play
            </Text>
          </Pressable>

          <IconButton
            icon="shuffle"
            label="Shuffle popular songs"
            size={44}
            background={colors.card}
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

          <View style={{ flex: 1 }} />

          <IconButton
            icon="ellipsis-horizontal"
            label="More artist options"
            size={44}
            background={colors.card}
            onPress={() => setMoreOpen(true)}
          />
        </View>

        {/* ---------------------------------------------------------------- */}
        {/* Statistics                                                       */}
        {/* ---------------------------------------------------------------- */}
        {hasAudienceMetrics(detail.statistics) ? (
          <View style={styles.statsSection}>
            {tiles.length > 3 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.statsRow}
              >
                {tiles.map((tile) => (
                  <StatTile
                    key={tile.key}
                    value={tile.value}
                    label={tile.label}
                    source={tile.sourceLabel}
                    wide={wide}
                  />
                ))}
              </ScrollView>
            ) : (
              <View style={[styles.statsRow, { flexWrap: 'wrap' }]}>
                {tiles.map((tile) => (
                  <StatTile
                    key={tile.key}
                    value={tile.value}
                    label={tile.label}
                    source={tile.sourceLabel}
                    wide={wide}
                  />
                ))}
              </View>
            )}
          </View>
        ) : null}

        {/* ---------------------------------------------------------------- */}
        {/* Popular tracks                                                   */}
        {/* ---------------------------------------------------------------- */}
        <View style={styles.section}>
          <SectionHeader
            title="Popular"
            subtitle={tracks.length > 0 ? `${tracks.length} songs` : undefined}
            actionLabel={selection.active ? 'Done' : undefined}
            onAction={selection.active ? selection.cancel : undefined}
          />

          {tracks.length > 0 ? (
            <>
              <View style={{ gap: 2 }}>
                {displayedTracks.map((track, index) => {
                  const playCount = trackPlayCountLabel(track);
                  return (
                    <SongRow
                      key={track.id}
                      track={track}
                      compact
                      showIndex={index + 1}
                      subtitle={track.album?.title}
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
                                sourceLabel: `Artist · ${artist?.name ?? 'Artist'}`,
                              })
                      }
                      trailing={
                        playCount ? (
                          <Text variant="caption" numberOfLines={1} style={{ maxWidth: 72 }}>
                            {playCount}
                          </Text>
                        ) : undefined
                      }
                    />
                  );
                })}
              </View>

              {tracks.length > 5 ? (
                <Pressable
                  onPress={() => setShowAllTracks((prev) => !prev)}
                  style={styles.showMoreButton}
                  accessibilityRole="button"
                >
                  <Text variant="small" style={{ color: colors.accent, fontWeight: '700' }}>
                    {showAllTracks ? 'Show less' : `Show all ${tracks.length} songs`}
                  </Text>
                </Pressable>
              ) : null}

              <PrimaryButton
                label={downloadBusy ? 'Queuing downloads…' : 'Download popular songs'}
                icon="download-outline"
                variant="secondary"
                compact
                onPress={() => void downloadPopular()}
                disabled={downloadBusy}
                style={{ marginTop: spacing.sm }}
              />
            </>
          ) : (
            <View style={styles.inlineEmpty}>
              <Ionicons name="musical-notes-outline" size={18} color={colors.textMuted} />
              <Text variant="small">No popular songs were returned for this artist.</Text>
            </View>
          )}
        </View>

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
          />

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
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

          <View style={styles.sortRow}>
            <Text variant="caption">Sort</Text>
            <Pressable
              onPress={() =>
                setSortOrder((current) =>
                  current === 'newest' ? 'oldest' : current === 'oldest' ? 'az' : 'newest'
                )
              }
              accessibilityRole="button"
              accessibilityLabel={`Sort releases, currently ${SORT_LABELS[sortOrder]}`}
              style={styles.sortButton}
            >
              <Text variant="caption" style={{ color: colors.accent, fontWeight: '700' }}>
                {SORT_LABELS[sortOrder]}
              </Text>
              <Ionicons name="swap-vertical" size={13} color={colors.accent} />
            </Pressable>
          </View>

          {discographyItems.length > 0 ? (
            <SectionRail>
              {discographyItems.map((album) => (
                <MediaCard
                  key={album.id}
                  title={album.title}
                  subtitle={albumSubtitle(album)}
                  artworkUri={album.artworkUrl}
                  width={wide ? 168 : 144}
                  size={wide ? 168 : 144}
                  onPress={() => navigation.navigate('Album', { id: album.id, title: album.title })}
                />
              ))}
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

        {/* ---------------------------------------------------------------- */}
        {/* Biography                                                        */}
        {/* ---------------------------------------------------------------- */}
        <View style={styles.section}>
          <SectionHeader title="About" />
          <View style={styles.aboutCard}>
            {biography ? (
              <>
                <Text
                  variant="body"
                  numberOfLines={bioExpanded ? undefined : 3}
                  style={{ color: colors.textSecondary, lineHeight: 21 }}
                >
                  {biography}
                </Text>
                {canExpandBio ? (
                  <Pressable
                    onPress={() => setBioExpanded((prev) => !prev)}
                    accessibilityRole="button"
                    accessibilityLabel={bioExpanded ? 'Show less biography' : 'Read more biography'}
                    style={{ alignSelf: 'flex-start', marginTop: spacing.xs }}
                  >
                    <Text variant="small" style={{ color: colors.accent, fontWeight: '700' }}>
                      {bioExpanded ? 'Show less' : 'Read more'}
                    </Text>
                  </Pressable>
                ) : null}
              </>
            ) : (
              <Text variant="small" style={{ color: colors.textMuted }}>
                No biography is available from the connected providers.
              </Text>
            )}

            {hasLinks ? (
              <View style={styles.linksRow}>
                {links.spotify ? (
                  <LinkPill
                    icon="musical-notes"
                    color="#1DB954"
                    label="Spotify"
                    onPress={() => openLink(links.spotify)}
                  />
                ) : null}
                {links.deezer ? (
                  <LinkPill
                    icon="disc"
                    color="#EF5466"
                    label="Deezer"
                    onPress={() => openLink(links.deezer)}
                  />
                ) : null}
                {links.musicbrainz ? (
                  <LinkPill
                    icon="book-outline"
                    color="#BA478F"
                    label="MusicBrainz"
                    onPress={() => openLink(links.musicbrainz)}
                  />
                ) : null}
                {links.lastfm ? (
                  <LinkPill
                    icon="radio-outline"
                    color="#D51007"
                    label="Last.fm"
                    onPress={() => openLink(links.lastfm)}
                  />
                ) : null}
                {links.wikidata ? (
                  <LinkPill
                    icon="git-branch-outline"
                    color={colors.textSecondary}
                    label="Wikidata"
                    onPress={() => openLink(links.wikidata)}
                  />
                ) : null}
                {links.discogs ? (
                  <LinkPill
                    icon="layers-outline"
                    color={colors.textSecondary}
                    label="Discogs"
                    onPress={() => openLink(links.discogs)}
                  />
                ) : null}
                {links.homepage ? (
                  <LinkPill
                    icon="globe-outline"
                    color={colors.textSecondary}
                    label="Website"
                    onPress={() => openLink(links.homepage)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>

        {/* ---------------------------------------------------------------- */}
        {/* Similar artists                                                  */}
        {/* ---------------------------------------------------------------- */}
        {detail.relatedArtists.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="Similar artists" subtitle="Related artists from the catalog" />
            <SectionRail>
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
            <SectionHeader title="Playlists" subtitle="Featuring this artist" />
            <SectionRail>
              {detail.playlists.map((playlist) => (
                <MediaCard
                  key={playlist.id}
                  title={playlist.name}
                  subtitle={`${playlist.trackCount} songs · ${playlist.owner.name}`}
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

        {/* Provider attribution: never imply a metric exists when it does not. */}
        <View style={styles.attribution}>
          <Text variant="caption" style={{ textAlign: 'center', lineHeight: 16 }}>
            {detail.statistics.sourceProviders.length > 0
              ? `Metadata from ${detail.statistics.sourceProviders.join(' · ')}`
              : 'Metadata from public music catalogs'}
          </Text>
          <Text variant="caption" style={{ textAlign: 'center', lineHeight: 16 }}>
            Counts keep their original provider. Sinc does not display Spotify monthly listeners
            without an authorized source.
          </Text>
        </View>
      </ScrollView>

      {selection.active ? (
        <TrackSelectionFooter selection={selection} tracks={tracks} bottomInset={insets.bottom} />
      ) : null}

      <BottomSheet
        visible={moreOpen}
        onClose={() => setMoreOpen(false)}
        title={artist?.name ?? 'Artist options'}
        subtitle={follow.isRemote ? undefined : 'Follows are saved on this device'}
        scroll
      >
        <SheetRow
          icon="share-outline"
          label="Share artist"
          onPress={() => {
            setMoreOpen(false);
            void shareEntity({
              type: 'artist',
              id: artist?.id ?? id,
              title: artist?.name ?? 'Artist',
            });
          }}
        />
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
        {links.spotify ? (
          <SheetRow
            icon="musical-notes"
            label="Open in Spotify"
            onPress={() => openLink(links.spotify)}
          />
        ) : null}
        {links.deezer ? (
          <SheetRow icon="disc" label="Open in Deezer" onPress={() => openLink(links.deezer)} />
        ) : null}
        {links.musicbrainz ? (
          <SheetRow
            icon="book-outline"
            label="Open in MusicBrainz"
            onPress={() => openLink(links.musicbrainz)}
          />
        ) : null}
        {links.lastfm ? (
          <SheetRow
            icon="radio-outline"
            label="Open in Last.fm"
            onPress={() => openLink(links.lastfm)}
          />
        ) : null}
        {links.homepage ? (
          <SheetRow
            icon="globe-outline"
            label="Official website"
            onPress={() => openLink(links.homepage)}
          />
        ) : null}
      </BottomSheet>
    </View>
  );
}

function LinkPill({
  icon,
  label,
  color,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  color: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Open ${label}`}
      style={({ pressed }) => [styles.linkPill, { opacity: pressed ? 0.65 : 1 }]}
    >
      <Ionicons name={icon} size={13} color={color} />
      <Text variant="caption" style={{ color: colors.text, fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  topBar: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    zIndex: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  topBarStatic: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
  },
  heroContent: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  heroFallbackIcon: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroEyebrow: {
    color: colors.accentBright,
    marginBottom: 4,
  },
  artistName: {
    color: colors.text,
    fontWeight: '800',
    letterSpacing: -0.8,
    textShadowColor: 'rgba(0,0,0,0.65)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 12,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
    flexWrap: 'wrap',
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.08)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.full,
  },
  genreRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: spacing.xs,
  },
  genreChip: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.full,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  playButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    paddingHorizontal: 22,
    height: 46,
    borderRadius: radii.full,
  },
  followButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radii.full,
    borderWidth: 1,
    maxWidth: 140,
  },
  followingButton: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  notFollowingButton: {
    backgroundColor: colors.card,
    borderColor: colors.border,
  },
  statsSection: {
    marginTop: spacing.xs,
  },
  statsRow: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
  statTile: {
    minWidth: 112,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'flex-start',
  },
  statTileWide: {
    minWidth: 136,
  },
  statValue: {
    color: colors.text,
    fontSize: 22,
    lineHeight: 27,
  },
  statLabel: {
    color: colors.textSecondary,
    fontWeight: '600',
    marginTop: 1,
  },
  statSource: {
    color: colors.textMuted,
    marginTop: 1,
  },
  section: {
    marginTop: spacing.xl,
    paddingHorizontal: spacing.lg,
  },
  inlineEmpty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
  },
  showMoreButton: {
    alignItems: 'center',
    paddingVertical: spacing.sm,
  },
  filterTabsRow: {
    gap: spacing.xs,
    paddingVertical: spacing.xs,
  },
  sortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: 2,
    marginBottom: spacing.sm,
  },
  sortButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 3,
  },
  aboutCard: {
    padding: spacing.md,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    gap: spacing.xs,
  },
  linksRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: spacing.xs,
  },
  linkPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.backgroundRaised,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.full,
  },
  attribution: {
    marginTop: spacing.xxl,
    paddingHorizontal: spacing.xl,
    gap: 3,
  },
});
