import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { RefreshControl, View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { CanonicalPlaylist, CanonicalTrack } from '@sinc/shared';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { Screen, SectionHeader } from '../components/Screen';
import { Text } from '../components/Text';
import { HomeSkeleton, EmptyState, ErrorState, ListSkeleton } from '../components/State';
import { MediaCard, ArtistCard, SectionRail } from '../components/Cards';
import { CoverLight } from '../components/CoverLight';
import { HomeHero } from '../components/HomeHero';
import { Rise, Springy } from '../components/Motion';
import { SongRow } from '../components/SongRow';
import { GlassButton } from '../components/Buttons';
import { colors, pageGutter, spacing } from '../theme';
import { useHomeFeed } from '../../features/home/useHomeFeed';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { UpdateBanner } from '../../features/updates/UpdateBanner';
import {
  useNotificationStore,
  selectUnreadCount,
} from '../../features/notifications/notificationStore';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { playlistArtworkUrl } from '../../components/PlaylistCover';
import { useProfileStore } from '../../features/profile/profileStore';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { TastePickerModal } from '../components/TastePickerModal';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { useOnboardingStore } from '../../features/onboarding/onboardingStore';
import type { RootStackParamList } from '../../app/navigation/types';

/** Reaches past the hero, then the page is back to plain dark. */
const LIGHT_HEIGHT = 520;
/** How far below the screen the next sections are already built. */
const READ_AHEAD = 1_400;
const SOFT_WHITE = 'rgba(255,255,255,0.82)';
const HERO_NAME = {
  fontSize: 34,
  lineHeight: 40,
  fontWeight: '900',
  letterSpacing: -1.1,
} as const;

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function visibleRecommendationTracks(
  tracks: CanonicalTrack[],
  blockedTrackIds: ReadonlySet<string>,
  hiddenArtists: ReadonlySet<string>
): CanonicalTrack[] {
  return tracks.filter((track) => {
    if (blockedTrackIds.has(track.id)) return false;
    const lead = (track.artists[0]?.name ?? '').toLowerCase();
    return !lead || !hiddenArtists.has(lead);
  });
}

/**
 * Home is a preview surface, not the full collection: every rail renders at
 * most this many cards. The full list stays reachable through the section's
 * "See all" / category screen.
 */
const HOME_RAIL_LIMIT = 12;

/** Mixes are stored as "Made for you: Pop"; their heading already says so. */
function mixTitle(name: string): string {
  return name.replace(/^Made for you:\s*/i, '') || name;
}

function HomeSection({
  title,
  subtitle,
  actionLabel,
  onAction,
  order,
  children,
}: {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Position on the page: sections arrive one after the other. */
  order: number;
  children: ReactNode;
}) {
  return (
    <Rise delay={120 + Math.min(order, 4) * 70} style={{ marginBottom: 36 }}>
      <SectionHeader
        title={title}
        subtitle={subtitle}
        actionLabel={actionLabel}
        onAction={onAction}
      />
      {children}
    </Rise>
  );
}

export function HomeScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { width, height } = useWindowDimensions();
  const focused = useIsFocused();
  const username = useProfileStore((state) => state.username);
  const displayName = useProfileStore((state) => state.displayName);
  const greetingName = displayName.trim() || username.trim();
  const unread = useNotificationStore(selectUnreadCount);
  const { home, personalized, sections } = useHomeFeed();
  const recentlyPlayed = useLibraryStore((state) => state.recentlyPlayed);
  const favoriteTracks = useLibraryStore((state) => state.favoriteTracks);
  const thumbsDown = useLibraryStore((state) => state.thumbsDown);
  const hiddenTrackIds = useLibraryStore((state) => state.hiddenTrackIds);
  const hiddenArtistNames = useLibraryStore((state) => state.hiddenArtistNames);
  const playlists = useLibraryStore((state) => state.playlists);
  const downloads = useDownloadsStore((state) => state.downloads);
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const status = useVisiblePlayer((state) => state.status);
  const onboardingCompleted = usePersonalizationStore((state) => state.onboardingCompleted);
  // The full first-launch flow also lives above Home; never stack the old
  // taste picker behind it.
  const fullOnboardingVisible = useOnboardingStore((state) => state.record?.status === 'pending');
  // The page is built as far as it has been read, plus some way ahead.
  const [depth, setDepth] = useState(() => Math.ceil(height / 300) + 1);
  const readTo = useRef(height);
  const [pickerDismissed, setPickerDismissed] = useState(false);

  const buildAhead = (contentHeight: number) => {
    if (depth < sections.length && contentHeight - readTo.current < READ_AHEAD) {
      setDepth(depth + 2);
    }
  };

  const showTastePicker =
    !onboardingCompleted &&
    !fullOnboardingVisible &&
    !pickerDismissed &&
    recentlyPlayed.length === 0 &&
    favoriteTracks.length === 0;

  const mixes = useMemo(
    () =>
      sections.flatMap((section) => (section.kind === 'mixes' ? section.mixes : [])).slice(0, 8),
    [sections]
  );
  const downloadedIds = useMemo(
    () =>
      new Set(
        downloads
          .filter((record) => record.phase === 'completed' && record.localUri)
          .map((record) => record.track.id)
      ),
    [downloads]
  );

  const blockedTrackIds = useMemo(() => {
    const blocked = new Set(hiddenTrackIds);
    for (const id of Object.keys(thumbsDown)) blocked.add(id);
    return blocked;
  }, [hiddenTrackIds, thumbsDown]);
  const hiddenArtists = useMemo(
    () => new Set(hiddenArtistNames.map((name) => name.toLowerCase())),
    [hiddenArtistNames]
  );
  const visibleRecent = useMemo(
    () => visibleRecommendationTracks(recentlyPlayed, blockedTrackIds, hiddenArtists),
    [recentlyPlayed, blockedTrackIds, hiddenArtists]
  );
  const visibleFavorites = useMemo(
    () => visibleRecommendationTracks(favoriteTracks, blockedTrackIds, hiddenArtists),
    [favoriteTracks, blockedTrackIds, hiddenArtists]
  );

  // Derived once per data change instead of rebuilding arrays (and the whole
  // featured card's props) on every unrelated Home re-render.
  const featured = useMemo(() => {
    const mix = mixes.find((item) => item.tracks.length > 0);
    const tracks =
      mix?.tracks ??
      (visibleRecent.length > 0 ? visibleRecent.slice(0, 12) : visibleFavorites.slice(0, 12));
    const fallback: 'recent' | 'liked' | 'empty' = mix
      ? 'empty'
      : visibleRecent.length > 0
        ? 'recent'
        : visibleFavorites.length > 0
          ? 'liked'
          : 'empty';
    return {
      mix,
      tracks,
      uri: mix?.artworkUrl ?? tracks[0]?.artworkUrl ?? visibleFavorites[0]?.artworkUrl,
      fallback,
    };
  }, [mixes, visibleRecent, visibleFavorites]);
  const featuredMix = featured.mix;
  // The hero already shows one mix; the rail carries the others.
  const moreMixes = useMemo(
    () => mixes.filter((mix) => mix.id !== featuredMix?.id),
    [mixes, featuredMix]
  );
  const featuredTracks = featured.tracks;
  const featuredUri = featured.uri;
  // The main song of Home is the likeliest first tap: have it ready.
  const featuredFirst = featuredTracks[0];
  useEffect(() => {
    if (!focused || !featuredFirst) return;
    const handle = setTimeout(() => playerService.warmUpcoming([featuredFirst]), 1_500);
    return () => clearTimeout(handle);
  }, [focused, featuredFirst]);
  const featuredFallback = featured.fallback;
  const featuredTitle =
    (featuredMix ? mixTitle(featuredMix.name) : undefined) ??
    (featuredFallback === 'recent'
      ? 'Recently played'
      : featuredFallback === 'liked'
        ? 'Liked Songs'
        : 'Your first mix');
  const featuredDescription =
    featuredMix?.description ??
    (featuredFallback === 'recent'
      ? 'Pick up where you left off.'
      : featuredFallback === 'liked'
        ? `${visibleFavorites.length} songs you love, all in one place.`
        : 'Play something and Sinc will start building mixes around you.');
  const featuredOn =
    currentTrack != null && featuredTracks.some((track) => track.id === currentTrack.id);
  const featuredPlaying = featuredOn && status === 'playing';
  const featuredEmpty = featuredTracks.length === 0;

  const loading =
    (home.isLoading || personalized.isLoading) &&
    sections.length === 0 &&
    recentlyPlayed.length === 0;
  const errored = sections.length === 0 && recentlyPlayed.length === 0 && home.isError;

  const refetchHome = home.refetch;
  const refetchPersonalized = personalized.refetch;
  const refresh = useCallback(() => {
    void refetchHome();
    void refetchPersonalized();
  }, [refetchHome, refetchPersonalized]);

  const playTracks = useCallback((tracks: CanonicalTrack[], index = 0) => {
    if (tracks.length === 0) return;
    void playerService.playQueue(tracks, index);
  }, []);

  const playFeatured = useCallback(() => {
    // Already on: pause or carry on instead of starting over.
    if (featuredOn && (status === 'playing' || status === 'paused')) {
      void playerService.togglePlayPause();
      return;
    }
    if (featuredMix) {
      playTracks(featuredMix.tracks);
      return;
    }
    if (featuredTracks.length > 0) {
      playTracks(featuredTracks);
      return;
    }
    navigation.navigate('Main', { screen: 'Search' });
  }, [featuredMix, featuredOn, featuredTracks, navigation, playTracks, status]);

  const openFeatured = useCallback(() => {
    if (featuredMix) {
      navigation.navigate('Mix', { mix: featuredMix });
    } else if (recentlyPlayed.length > 0) {
      navigation.navigate('RecentlyPlayed');
    } else if (favoriteTracks.length > 0) {
      navigation.navigate('Main', { screen: 'Library', params: { category: 'Liked' } });
    }
  }, [featuredMix, recentlyPlayed.length, favoriteTracks.length, navigation]);

  const openPlaylist = useCallback(
    (playlist: CanonicalPlaylist) => {
      const local = playlists.find((item) => item.id === playlist.id);
      if (local) navigation.navigate('LocalPlaylist', { id: local.id });
      else navigation.navigate('Playlist', { id: playlist.id, name: playlist.name });
    },
    [playlists, navigation]
  );

  const openTrackMenu = useCallback((track: CanonicalTrack) => {
    openSongMenu(track, { sourceLabel: 'Home' });
  }, []);

  if (loading) {
    return (
      <Screen scroll={false} padded={false}>
        <HomeSkeleton />
      </Screen>
    );
  }

  if (errored) {
    return (
      <Screen>
        <ErrorState
          title="Home could not load"
          message={
            home.error instanceof Error
              ? home.error.message
              : 'Check your connection and try again.'
          }
          onRetry={refresh}
        />
      </Screen>
    );
  }

  return (
    <Screen
      scroll
      padded={false}
      scrollProps={{
        scrollEventThrottle: 100,
        onScroll: ({ nativeEvent: { contentOffset, layoutMeasurement, contentSize } }) => {
          readTo.current = contentOffset.y + layoutMeasurement.height;
          buildAhead(contentSize.height);
        },
        // Also after a flick straight to the end, when no more scrolling follows.
        onContentSizeChange: (_, contentHeight) => buildAhead(contentHeight),
        refreshControl: (
          <RefreshControl
            refreshing={home.isRefetching || personalized.isRefetching}
            onRefresh={refresh}
            tintColor={colors.accent}
          />
        ),
      }}
    >
      {/* The room takes its light from what is playing, or else from the hero. */}
      <CoverLight
        uri={currentTrack?.artworkUrl ?? featuredUri}
        width={width}
        height={LIGHT_HEIGHT}
        strength={0.42}
        style={{ position: 'absolute', top: 0, left: 0 }}
      />
      <View style={{ paddingHorizontal: pageGutter }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: spacing.md,
            paddingTop: spacing.sm,
          }}
        >
          <View accessible accessibilityRole="header" style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={
                greetingName
                  ? { fontSize: 17, lineHeight: 22, fontWeight: '700', color: SOFT_WHITE }
                  : HERO_NAME
              }
            >
              {greeting()}
            </Text>
            {greetingName ? (
              <Text numberOfLines={1} style={HERO_NAME}>
                {greetingName}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            <GlassButton
              icon="notifications-outline"
              label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
              onPress={() => navigation.navigate('Notifications')}
            >
              {unread > 0 ? (
                <View
                  style={{
                    position: 'absolute',
                    top: -3,
                    right: -3,
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 4,
                    borderRadius: 9,
                    backgroundColor: colors.accent,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text
                    style={{
                      fontSize: 9,
                      lineHeight: 12,
                      fontWeight: '800',
                      color: colors.onAccent,
                    }}
                  >
                    {unread > 9 ? '9+' : unread}
                  </Text>
                </View>
              ) : null}
            </GlassButton>
            <Springy
              onPress={() => navigation.navigate('Profile')}
              label="Open profile"
              give={0.86}
              style={{ width: 44, height: 44, borderRadius: 22, overflow: 'hidden' }}
            >
              <ProfileAvatar size={44} />
            </Springy>
          </View>
        </View>

        <View style={{ height: spacing.xl }} />

        <UpdateBanner />

        {featuredEmpty ? (
          <EmptyState
            icon="sparkles-outline"
            title="Your soundtrack starts here"
            message="Search for a song or artist, or download something you love. Sinc builds the rest from what you play."
            actionLabel="Find music"
            onAction={() => navigation.navigate('Main', { screen: 'Search' })}
          />
        ) : (
          <Rise>
            <HomeHero
              eyebrow={
                featuredMix
                  ? 'Made for you'
                  : featuredFallback === 'liked'
                    ? 'Your favourites'
                    : 'Pick up where you left off'
              }
              title={featuredTitle}
              description={featuredDescription}
              artworkUri={featuredUri}
              playing={featuredPlaying}
              visible={focused}
              onPress={openFeatured}
              onPlay={playFeatured}
            />
          </Rise>
        )}

        <View style={{ height: 40 }} />

        {moreMixes.length > 0 ? (
          <HomeSection
            order={0}
            title="More made for you"
            actionLabel="See all"
            onAction={() =>
              navigation.navigate('BrowseCategory', {
                kind: 'made-for-you',
                title: 'Made for you',
              })
            }
          >
            <SectionRail bleed={pageGutter}>
              {moreMixes.map((mix) => (
                <MediaCard
                  key={mix.id}
                  kind="record"
                  title={mixTitle(mix.name)}
                  subtitle={mix.description ?? mix.genre}
                  artworkUri={mix.artworkUrl}
                  onPress={() => navigation.navigate('Mix', { mix })}
                />
              ))}
            </SectionRail>
          </HomeSection>
        ) : null}

        {sections.slice(0, depth).map((section, sectionIndex) => {
          if (section.kind === 'mixes') return null;
          // Stable while other sections come and go, so nothing arrives twice.
          const name = `${section.kind}-${section.title}`;
          const twin = sections
            .slice(0, sectionIndex)
            .some((other) => `${other.kind}-${other.title}` === name);
          const key = twin ? `${name}-${sectionIndex}` : name;
          const isRecent = section.kind === 'recently-played';
          const isQuickAccess = section.kind === 'quick-access';
          const isSaved = section.kind === 'tracks' && section.title === 'Saved for you';
          const actionLabel =
            section.kind === 'albums'
              ? 'Browse'
              : isRecent || isQuickAccess || isSaved
                ? 'See all'
                : undefined;
          const onAction =
            section.kind === 'albums'
              ? () =>
                  navigation.navigate('BrowseCategory', {
                    kind: 'new-releases',
                    title: 'New releases',
                  })
              : isRecent
                ? () => navigation.navigate('RecentlyPlayed')
                : isQuickAccess
                  ? () =>
                      navigation.navigate('Main', {
                        screen: 'Library',
                        params: { category: 'Playlists' },
                      })
                  : isSaved
                    ? () =>
                        navigation.navigate('Main', {
                          screen: 'Library',
                          params: { category: 'Downloads' },
                        })
                    : undefined;

          return (
            <HomeSection
              key={key}
              order={sectionIndex + 1}
              title={section.title}
              subtitle={
                'explanation' in section
                  ? section.explanation
                  : isQuickAccess
                    ? 'Your collections'
                    : isSaved
                      ? 'Available without a connection'
                      : undefined
              }
              actionLabel={actionLabel}
              onAction={onAction}
            >
              {section.kind === 'recently-played' ? (
                <>
                  {section.tracks.slice(0, 4).map((track) => (
                    <SongRow
                      key={track.id}
                      track={track}
                      isCurrent={currentTrack?.id === track.id}
                      isPlaying={status === 'playing'}
                      downloaded={downloadedIds.has(track.id)}
                      onPress={() =>
                        playTracks(
                          section.tracks,
                          section.tracks.findIndex((item) => item.id === track.id)
                        )
                      }
                      onMore={() => openTrackMenu(track)}
                    />
                  ))}
                </>
              ) : null}
              {section.kind === 'quick-access' ? (
                <SectionRail bleed={pageGutter}>
                  {section.playlists.slice(0, 6).map((playlist) => {
                    const local = playlists.find((item) => item.id === playlist.id);
                    return (
                      <MediaCard
                        key={playlist.id}
                        kind="record"
                        title={playlist.name}
                        subtitle={`${playlist.trackCount} songs`}
                        artworkUri={
                          local?.coverArtworkUrl ??
                          playlistArtworkUrl(local?.tracks ?? []) ??
                          playlist.artworkUrl
                        }
                        onPress={() => openPlaylist(playlist)}
                      />
                    );
                  })}
                </SectionRail>
              ) : null}
              {section.kind === 'tracks' ? (
                <SectionRail bleed={pageGutter}>
                  {section.tracks.slice(0, HOME_RAIL_LIMIT).map((track, index) => (
                    <MediaCard
                      key={track.id}
                      kind="song"
                      current={currentTrack?.id === track.id}
                      title={track.title}
                      subtitle={track.artists.map((artist) => artist.name).join(', ')}
                      artworkUri={track.artworkUrl}
                      onPress={() => playTracks(section.tracks, index)}
                    />
                  ))}
                </SectionRail>
              ) : null}
              {section.kind === 'albums' ? (
                <SectionRail bleed={pageGutter}>
                  {section.albums.slice(0, HOME_RAIL_LIMIT).map((album) => (
                    <MediaCard
                      key={album.id}
                      kind="record"
                      title={album.title}
                      subtitle={album.artist?.name}
                      artworkUri={album.artworkUrl}
                      onPress={() =>
                        navigation.navigate('Album', { id: album.id, title: album.title })
                      }
                    />
                  ))}
                </SectionRail>
              ) : null}
              {section.kind === 'artists' ? (
                <SectionRail bleed={pageGutter}>
                  {section.artists.slice(0, HOME_RAIL_LIMIT).map((artist) => (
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
              ) : null}
              {section.kind === 'playlists' ? (
                <SectionRail bleed={pageGutter}>
                  {section.playlists.slice(0, HOME_RAIL_LIMIT).map((playlist) => (
                    <MediaCard
                      key={playlist.id}
                      kind="record"
                      title={playlist.name}
                      subtitle={
                        playlist.trackCount > 0 ? `${playlist.trackCount} songs` : 'Playlist'
                      }
                      artworkUri={playlist.artworkUrl}
                      onPress={() => openPlaylist(playlist)}
                    />
                  ))}
                </SectionRail>
              ) : null}
            </HomeSection>
          );
        })}

        {sections.some((section) => section.kind === 'tracks') && home.isFetching ? (
          <View style={{ marginBottom: spacing.xxl }}>
            <ListSkeleton rows={2} />
          </View>
        ) : null}

        {sections.length === 0 && recentlyPlayed.length === 0 && favoriteTracks.length === 0 ? (
          <EmptyState
            icon="radio-outline"
            title="Nothing here yet"
            message="Your recommendations will appear after you play or download some music."
            actionLabel="Explore music"
            onAction={() => navigation.navigate('Main', { screen: 'Search' })}
          />
        ) : null}

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            paddingVertical: spacing.md,
          }}
        >
          <Ionicons name="leaf-outline" size={13} color={colors.textMuted} />
          <Text variant="caption">Made on your device by Sinc</Text>
        </View>
      </View>
      <TastePickerModal visible={showTastePicker} onDismiss={() => setPickerDismissed(true)} />
    </Screen>
  );
}
