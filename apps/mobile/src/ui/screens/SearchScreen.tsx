import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '@sinc/shared';
import { formatCompactNumber, normalizeText, splitTitleCredits } from '@sinc/shared';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { PageTitle, Screen, SectionHeader } from '../components/Screen';
import { Text } from '../components/Text';
import { Field, SearchInput, FilterChip } from '../components/Fields';
import { GlassButton, IconButton, PrimaryButton } from '../components/Buttons';
import { Rise, Springy } from '../components/Motion';
import { BottomSheet } from '../components/Overlays';
import { MediaRow, Notice, PillButton } from '../components/Rows';
import { TopResult } from '../components/TopResult';
import { SongRow } from '../components/SongRow';
import {
  ArtistCard,
  CategoryTile,
  MediaCard,
  recordGridSize,
  SectionRail,
} from '../components/Cards';
import { EmptyState, ErrorState, ListSkeleton, Pill, SkeletonBlock } from '../components/State';
import { colors, pageGutter, radii, spacing } from '../theme';
import { useSearch } from '../../features/search/useSearch';
import { useSearchStore, MIN_QUERY_CHARS } from '../../features/search/searchStore';
import type { SearchType } from '../../api/music';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { parseSpotifyUrl, openSpotifyUrl } from '../../services/providers/spotifyUrl';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import { useTrackSelection } from '../selection/useTrackSelection';
import { topTrackIsConsistent } from './searchLocal';
import { rankSearchTracks } from './searchRanking';
import {
  buildSearchSuggestions,
  type SuggestionEntity,
} from '../../features/search/searchSuggestions';
import {
  hasSearchFilters,
  matchesAlbumFilters,
  matchesArtistFilters,
  matchesPlaylistFilters,
  matchesTrackFilters,
  parseSearchQuery,
  providerQueryFor,
  serializeSearchQuery,
} from '../../features/search/searchQuery';
import type { MainTabParamList, RootStackParamList } from '../../app/navigation/types';
import { usePageSides } from '../../hooks/usePageSides';

const FILTERS: Array<{ label: string; value: SearchType }> = [
  { label: 'All', value: 'all' },
  { label: 'Songs', value: 'tracks' },
  { label: 'Artists', value: 'artists' },
  { label: 'Albums', value: 'albums' },
  { label: 'Playlists', value: 'playlists' },
];

const PAGE_SIZE = 8;
const SEARCH_DEBOUNCE_MS = 250;

const FILTER_FIELDS = [
  { key: 'artist', label: 'Artist', placeholder: 'Mr.Kitty', numeric: false },
  { key: 'album', label: 'Album', placeholder: 'Album name', numeric: false },
  { key: 'year', label: 'Year', placeholder: '2024', numeric: true },
  { key: 'isrc', label: 'ISRC', placeholder: 'USUM71924612', numeric: false },
] as const;

interface FeaturingItem {
  id: string;
  title: string;
  subtitle?: string;
  artworkUri?: string;
  onPress: () => void;
}

/** Human label for the row type pill (Spotify-style "Song"/"Single"). */
function trackTypeLabel(track: CanonicalTrack): string {
  switch (track.album?.type) {
    case 'single':
      return 'Single';
    case 'ep':
      return 'EP';
    case 'compilation':
      return 'Album';
    default:
      return 'Song';
  }
}

export function SearchScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<MainTabParamList, 'Search'>>();
  const { width } = usePageSides();
  const storedQuery = useSearchStore((state) => state.query);
  // Field syntax: `artist:`, `album:`, `year:`, `isrc:` (quoted values allowed).
  const parsedQuery = useMemo(() => parseSearchQuery(storedQuery), [storedQuery]);
  const providerQuery = useMemo(() => providerQueryFor(parsedQuery), [parsedQuery]);
  const localQuery = parsedQuery.text || providerQuery;
  const type = useSearchStore((state) => state.type);
  const setType = useSearchStore((state) => state.setType);
  const setQuery = useSearchStore((state) => state.setQuery);
  const submit = useSearchStore((state) => state.submit);
  const recentSearches = useSearchStore((state) => state.recentSearches);
  const removeRecent = useSearchStore((state) => state.removeRecent);
  const clearRecent = useSearchStore((state) => state.clearRecent);

  const [input, setInput] = useState(route.params?.query ?? storedQuery);
  const [visibleTracks, setVisibleTracks] = useState(PAGE_SIZE);
  const [filtersVisible, setFiltersVisible] = useState(false);
  const [searchMode, setSearchMode] = useState<'live' | 'full'>('live');
  const [filterDraft, setFilterDraft] = useState({
    artist: '',
    album: '',
    year: '',
    isrc: '',
  });
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selection = useTrackSelection();
  const cancelSelection = selection.cancel;

  const cancelDebounce = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const triggerImmediateSearch = useCallback(
    (raw: string) => {
      cancelDebounce();
      const trimmed = raw.trim();
      if (!trimmed) return;
      setVisibleTracks(PAGE_SIZE);
      setSearchMode('full');
      setInput(trimmed);
      submit(trimmed);
    },
    [cancelDebounce, submit]
  );

  const removeFilter = (field: 'artist' | 'album' | 'year' | 'isrc') => {
    const next = { ...parsedQuery };
    delete next[field];
    const serialized = serializeSearchQuery(next);
    setInput(serialized);
    setQuery(serialized);
  };

  const openFilters = () => {
    setFilterDraft({
      artist: parsedQuery.artist ?? '',
      album: parsedQuery.album ?? '',
      year: parsedQuery.year ? String(parsedQuery.year) : '',
      isrc: parsedQuery.isrc ?? '',
    });
    setFiltersVisible(true);
  };

  const applyFilters = () => {
    const year = Number.parseInt(filterDraft.year, 10);
    const serialized = serializeSearchQuery({
      text: parsedQuery.text,
      artist: filterDraft.artist.trim() || undefined,
      album: filterDraft.album.trim() || undefined,
      year: Number.isFinite(year) ? year : undefined,
      isrc: filterDraft.isrc.trim().toUpperCase() || undefined,
    });
    setInput(serialized);
    setQuery(serialized);
    setFiltersVisible(false);
    setVisibleTracks(PAGE_SIZE);
  };

  const recentlyPlayed = useLibraryStore((state) => state.recentlyPlayed);
  const favorites = useLibraryStore((state) => state.favoriteTracks);
  const followedArtists = useLibraryStore((state) => state.followedArtists);
  const toggleFollowArtist = useLibraryStore((state) => state.toggleFollowArtist);
  const followedAlbums = useLibraryStore((state) => state.followedAlbums);
  const playlists = useLibraryStore((state) => state.playlists);
  const downloads = useDownloadsStore((state) => state.downloads);
  const skipStats = useLibraryStore((state) => state.skipStats);
  const thumbsDown = useLibraryStore((state) => state.thumbsDown);
  const hiddenTrackIds = useLibraryStore((state) => state.hiddenTrackIds);
  const hiddenArtistNames = useLibraryStore((state) => state.hiddenArtistNames);
  const currentTrack = useVisiblePlayer((state) => state.queue[state.currentIndex] ?? null);
  const playing = useVisiblePlayer((state) => state.status === 'playing');

  const downloadedTracks = useMemo(
    () => downloads.filter((record) => record.phase === 'completed').map((record) => record.track),
    [downloads]
  );

  // Debounce what the network sees, but keep the field itself instant.
  useEffect(() => {
    const trimmed = input.trim();
    cancelDebounce();
    if (trimmed === storedQuery) return;
    debounceTimerRef.current = setTimeout(() => {
      setVisibleTracks(PAGE_SIZE);
      setSearchMode('live');
      setQuery(trimmed);
      debounceTimerRef.current = null;
    }, SEARCH_DEBOUNCE_MS);
    return cancelDebounce;
  }, [input, storedQuery, setQuery, cancelDebounce]);

  useEffect(() => {
    const requested = route.params?.query;
    if (!requested) return;
    // One-shot request from browse/mood tiles.
    cancelDebounce();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInput(requested);
    setVisibleTracks(PAGE_SIZE);
    submit(requested);
    // A later manual edit must not be overwritten when the user returns.
    (
      navigation as unknown as {
        setParams: (params: Record<string, unknown>) => void;
      }
    ).setParams({ query: undefined });
  }, [route.params?.query, submit, navigation, cancelDebounce]);

  useEffect(() => {
    // A new result set must not act on songs that are no longer on screen.
    cancelSelection();
  }, [storedQuery, type, cancelSelection]);

  const search = useSearch(providerQuery, type, true, searchMode);
  const trimmed = storedQuery.trim();
  const ready = providerQuery.trim().length >= MIN_QUERY_CHARS;
  const data = search.data;

  // Words to finish a search with. They may come from the listener's own music,
  // but the results never do: those are the catalog's alone.
  const suggestionEntities = useMemo(() => {
    const entities: SuggestionEntity[] = [];
    const seen = new Set<string>();
    const push = (label: string | undefined, kind: SuggestionEntity['kind']) => {
      const value = label?.trim();
      if (!value) return;
      const key = `${kind}:${value.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      entities.push({ label: value, kind });
    };
    for (const artist of followedArtists) push(artist.name, 'artist');
    for (const track of [...favorites, ...downloadedTracks]) push(track.title, 'track');
    for (const album of followedAlbums) push(album.title, 'album');
    for (const playlist of playlists) push(playlist.name, 'playlist');
    // Cached catalog entities from the page already on screen: no request.
    for (const artist of data?.artists?.data ?? []) push(artist.name, 'artist');
    for (const row of data?.tracks?.data ?? []) push(row.track.title, 'track');
    for (const album of data?.albums?.data ?? []) push(album.title, 'album');
    for (const playlist of data?.playlists?.data ?? []) push(playlist.name, 'playlist');
    return entities.slice(0, 500);
  }, [followedArtists, favorites, downloadedTracks, followedAlbums, playlists, data]);

  // Letters come first: the suggestions may be a moment behind fast typing.
  const suggestedFor = useDeferredValue(input);
  const suggestions = useMemo(
    () =>
      buildSearchSuggestions({
        query: suggestedFor,
        recent: recentSearches,
        entities: suggestionEntities,
      }),
    [suggestedFor, recentSearches, suggestionEntities]
  );
  const remoteTracks = useMemo(
    () =>
      type === 'all' || type === 'tracks'
        ? (data?.tracks?.data ?? [])
            .filter((row) => matchesTrackFilters(row.track, parsedQuery))
            .map((row) => row.track)
        : [],
    [data, type, parsedQuery]
  );
  const personalizationEnabled = usePersonalizationStore((state) => state.enabled);
  const favoriteTrackIds = useMemo(() => new Set(favorites.map((t) => t.id)), [favorites]);
  const playedTrackIds = useMemo(() => new Set(recentlyPlayed.map((t) => t.id)), [recentlyPlayed]);
  const followedArtistNames = useMemo(
    () => new Set(followedArtists.map((a) => a.name.toLowerCase())),
    [followedArtists]
  );
  const favoriteArtistNames = useMemo(
    () =>
      new Set(favorites.map((t) => t.artists[0]?.name?.toLowerCase()).filter(Boolean) as string[]),
    [favorites]
  );
  const downloadedTrackIds = useMemo(
    () => new Set(downloadedTracks.map((t) => t.id)),
    [downloadedTracks]
  );
  const skippedTrackIds = useMemo(() => new Set(Object.keys(skipStats)), [skipStats]);
  const thumbsDownTrackIds = useMemo(() => new Set(Object.keys(thumbsDown)), [thumbsDown]);
  const hiddenTrackIdSet = useMemo(() => new Set(hiddenTrackIds), [hiddenTrackIds]);
  const hiddenArtistNameSet = useMemo(
    () => new Set(hiddenArtistNames.map((name) => name.toLowerCase())),
    [hiddenArtistNames]
  );

  const parsedSpotify = useMemo(() => {
    return parseSpotifyUrl(input) || parseSpotifyUrl(storedQuery);
  }, [input, storedQuery]);

  const trackRanking = useMemo(() => {
    const catalogRows = new Map(
      (data?.tracks?.data ?? []).map((row) => [row.track.id, row] as const)
    );
    const entries = remoteTracks.map((track) => {
      const row = catalogRows.get(track.id);
      return {
        track,
        score: row?.score,
        confidence: row?.confidence,
        matchReasons: row?.matchReasons,
      };
    });
    // One pipeline: keep the catalog's scores, personalize once with a bounded
    // band, then split the Top Result from the same ranked list the sections use.
    return rankSearchTracks(
      entries,
      localQuery,
      {
        favoriteTrackIds,
        playedTrackIds,
        followedArtistNames,
        favoriteArtistNames,
        downloadedTrackIds,
        skippedTrackIds,
        thumbsDownTrackIds,
        hiddenTrackIds: hiddenTrackIdSet,
        hiddenArtistNames: hiddenArtistNameSet,
        enabled: personalizationEnabled,
      },
      type === 'all'
    );
  }, [
    remoteTracks,
    data,
    localQuery,
    favoriteTrackIds,
    playedTrackIds,
    followedArtistNames,
    favoriteArtistNames,
    downloadedTrackIds,
    skippedTrackIds,
    thumbsDownTrackIds,
    hiddenTrackIdSet,
    hiddenArtistNameSet,
    personalizationEnabled,
    type,
  ]);
  // The catalog decides the Top Result across songs and artists. Personalization
  // may reorder the list, but the card keeps showing the song that was picked.
  const engineTop = data?.topResult;
  const topResult =
    (engineTop?.type === 'track'
      ? trackRanking.rows.find((row) => row.track.id === engineTop.id)
      : undefined) ?? trackRanking.top;
  const allTracks = useMemo(() => trackRanking.rows.map((row) => row.track), [trackRanking]);
  const remoteArtists = useMemo(
    () =>
      type === 'all' || type === 'artists'
        ? (data?.artists?.data ?? []).filter((artist) => matchesArtistFilters(artist, parsedQuery))
        : [],
    [type, data, parsedQuery]
  );
  const remoteAlbums = useMemo(
    () =>
      type === 'all' || type === 'albums'
        ? (data?.albums?.data ?? []).filter((album) => matchesAlbumFilters(album, parsedQuery))
        : [],
    [type, data, parsedQuery]
  );
  const remotePlaylists = useMemo(
    () =>
      type === 'all' || type === 'playlists'
        ? (data?.playlists?.data ?? []).filter((playlist) =>
            matchesPlaylistFilters(playlist, parsedQuery)
          )
        : [],
    [type, data, parsedQuery]
  );

  // Spotify-style entity header: when the query clearly names an artist, lead
  // with that artist instead of burying them in a rail. The catalog's
  // cross-entity Top Result owns the decision whenever it has one, so the
  // header can never disagree with the ranked sections.
  const spotlightArtist = useMemo(() => {
    if (type !== 'all' && type !== 'artists') return null;
    if (engineTop) {
      if (engineTop.type !== 'artist') return null;
      const found = remoteArtists.find((artist) => artist.id === engineTop.id);
      if (found) return found;
    }
    // Still loading: wait for the ranked answer instead of showing a guess.
    if (engineTop || data?.interim) return null;
    const query = normalizeText(providerQuery);
    if (query.length < MIN_QUERY_CHARS) return null;
    // Already ranked by name and popularity; sorting again by spelling alone
    // would put an unknown exact namesake above the star.
    const best = remoteArtists.find((artist) => normalizeText(artist.name).includes(query));
    if (best) return best;
    // Providers may fail the artist entity while still returning their songs:
    // fall back to the lead artist of the best track when it matches the query.
    const lead = allTracks[0]?.artists[0];
    if (!lead) return null;
    const leadName = normalizeText(lead.name);
    return query.startsWith(leadName) || leadName.startsWith(query) ? lead : null;
  }, [type, providerQuery, remoteArtists, allTracks, engineTop, data?.interim]);

  const spotlightFollowed = spotlightArtist
    ? followedArtists.some(
        (artist) => artist.name.trim().toLowerCase() === spotlightArtist.name.trim().toLowerCase()
      )
    : false;

  // Album/playlist Top Result cards reuse the same engine decision as the
  // artist header and track card, so only one entity is ever "top".
  const topAlbumResult =
    engineTop?.type === 'album'
      ? remoteAlbums.find((album) => album.id === engineTop.id)
      : undefined;
  const topPlaylistResult =
    engineTop?.type === 'playlist'
      ? remotePlaylists.find((playlist) => playlist.id === engineTop.id)
      : undefined;
  const topTitle = splitTitleCredits(topResult?.track.title ?? '');
  const showTrackTopResult =
    !spotlightArtist &&
    (engineTop !== undefined || !data?.interim) &&
    topTrackIsConsistent(engineTop, topResult?.track.id);
  // The song on the Top Result card is not repeated right below it.
  const cardTrackId = showTrackTopResult ? topResult?.track.id : undefined;
  const rankedRemoteTracks = allTracks.filter((track) => track.id !== cardTrackId);

  // "Featuring <artist>": albums and playlists already in the result set that
  // belong to the spotted artist. Real provider items only, never invented.
  const featuring = useMemo((): FeaturingItem[] => {
    if (!spotlightArtist) return [];
    const target = normalizeText(spotlightArtist.name);
    const items: FeaturingItem[] = [];
    const seen = new Set<string>();
    const push = (item: FeaturingItem) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      items.push(item);
    };
    for (const album of remoteAlbums) {
      if (normalizeText(album.artist?.name ?? '') !== target) continue;
      push({
        id: `album:${album.id}`,
        title: album.title,
        subtitle: album.artist?.name,
        artworkUri: album.artworkUrl,
        onPress: () => navigation.navigate('Album', { id: album.id, title: album.title }),
      });
    }
    for (const playlist of remotePlaylists) {
      if (!normalizeText(`${playlist.name} ${playlist.owner?.name ?? ''}`).includes(target)) {
        continue;
      }
      push({
        id: `playlist:${playlist.id}`,
        title: playlist.name,
        subtitle: 'Playlist',
        artworkUri: playlist.artworkUrl,
        onPress: () => navigation.navigate('Playlist', { id: playlist.id, name: playlist.name }),
      });
    }
    return items.slice(0, 10);
  }, [spotlightArtist, remoteAlbums, remotePlaylists, navigation]);

  const noResults =
    ready &&
    !search.isLoading &&
    !search.isError &&
    !data?.allProvidersFailed &&
    allTracks.length === 0 &&
    remoteArtists.length === 0 &&
    remoteAlbums.length === 0 &&
    remotePlaylists.length === 0;

  const providerIssues = Object.entries(data?.providers ?? {})
    .filter(([, summary]) => !summary.status.startsWith('SUCCESS'))
    .map(
      ([provider, summary]) => `${provider}: ${summary.status.toLowerCase().split('_').join(' ')}`
    );
  // so typing/chip changes cannot storm source resolution; PlayerService also
  // rate-limits per track and the native layer joins in-flight resolves.
  const likeliestTap = (showTrackTopResult ? topResult?.track : undefined) ?? remoteTracks[0];
  useEffect(() => {
    if (!ready || search.isFetching) return;
    if (!likeliestTap) return;
    const handle = setTimeout(() => playerService.warmUpcoming([likeliestTap]), 400);
    return () => clearTimeout(handle);
  }, [ready, likeliestTap, search.isFetching]);

  const playTrack = (track: CanonicalTrack) => {
    const index = allTracks.findIndex((item) => item.id === track.id);
    void playerService.playQueue(allTracks, index >= 0 ? index : 0);
  };

  const sourceFor = (track: CanonicalTrack): string => {
    const sources = [
      track.providerIds?.audius ? 'Audius' : null,
      track.providerIds?.deezer ? 'Deezer' : null,
      track.providerIds?.itunes ? 'iTunes' : null,
    ].filter((source): source is string => Boolean(source));
    return `${track.artists.map((artist) => artist.name).join(', ')} · ${
      sources.length > 0 ? sources.join(' & ') : 'Sinc'
    }`;
  };

  const sourceForPlaylist = (playlist: CanonicalPlaylist): string => {
    if (playlist.providerIds.spotify) return 'Spotify';
    if (playlist.providerIds.ytmusic) return 'YouTube Music';
    if (playlist.providerIds.audius) return 'Audius';
    if (playlist.providerIds.deezer) return 'Deezer';
    return 'Sinc';
  };

  const sizeOfPlaylist = (playlist: CanonicalPlaylist): string => {
    if (playlist.trackCount > 0) return `${playlist.trackCount} songs`;
    if (playlist.viewCount) return `${formatCompactNumber(playlist.viewCount)} views`;
    return 'Playlist';
  };

  const openPlaylist = (playlist: CanonicalPlaylist) => {
    navigation.navigate('Playlist', { id: playlist.id, name: playlist.name });
  };
  const clearSearch = () => {
    cancelDebounce();
    setInput('');
    setVisibleTracks(PAGE_SIZE);
    setQuery('');
  };

  const openArtist = (artist: CanonicalArtist) => {
    navigation.navigate('Artist', { id: artist.id, name: artist.name });
  };
  const openAlbum = (album: CanonicalAlbum) => {
    navigation.navigate('Album', { id: album.id, title: album.title });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Screen
        scroll
        padded={false}
        light
        scrollProps={{ keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'on-drag' }}
      >
        <View style={{ paddingHorizontal: pageGutter }}>
          <PageTitle
            title="Search"
            subtitle="Songs, artists, albums and playlists"
            style={{ paddingTop: spacing.sm, marginBottom: spacing.lg }}
          />

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            <SearchInput
              containerStyle={{ flex: 1 }}
              value={input}
              onChangeText={(value) => {
                setInput(value);
                if (!value.trim()) {
                  cancelDebounce();
                  setQuery('');
                }
              }}
              onSubmitEditing={() => {
                if (input.trim()) {
                  triggerImmediateSearch(input);
                }
                Keyboard.dismiss();
              }}
              onClear={clearSearch}
              placeholder="What do you want to hear?"
            />
            <IconButton
              icon="options"
              label="Open search filters"
              size={54}
              iconSize={22}
              background={hasSearchFilters(parsedQuery) ? colors.accent : colors.glassStrong}
              color={hasSearchFilters(parsedQuery) ? colors.onAccent : colors.text}
              onPress={openFilters}
            />
          </View>

          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              paddingTop: hasSearchFilters(parsedQuery) ? spacing.sm : 0,
            }}
          >
            {[
              { field: 'artist' as const, value: parsedQuery.artist },
              { field: 'album' as const, value: parsedQuery.album },
              {
                field: 'year' as const,
                value: parsedQuery.year ? String(parsedQuery.year) : undefined,
              },
              { field: 'isrc' as const, value: parsedQuery.isrc },
            ]
              .filter(
                (
                  entry
                ): entry is {
                  field: 'artist' | 'album' | 'year' | 'isrc';
                  value: string;
                } => Boolean(entry.value)
              )
              .map(({ field, value }) => (
                <Pressable
                  key={field}
                  onPress={() => removeFilter(field)}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${field} filter`}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 13,
                    paddingVertical: 8,
                    borderRadius: 999,
                    backgroundColor: colors.accentSoft,
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  <Text variant="small" style={{ color: colors.accentBright, fontWeight: '700' }}>
                    {field}: {value}
                  </Text>
                  <Ionicons name="close" size={12} color={colors.accent} />
                </Pressable>
              ))}
          </View>

          {suggestions.length > 0 && input.trim() !== storedQuery ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                gap: spacing.xs,
                paddingTop: spacing.sm,
                paddingHorizontal: pageGutter,
              }}
              style={{ marginHorizontal: -pageGutter }}
            >
              {suggestions.map((item) => (
                <Pressable
                  key={`${item.kind}-${item.label}`}
                  onPress={() => triggerImmediateSearch(item.label)}
                  accessibilityRole="button"
                  accessibilityLabel={`Search for ${item.label}`}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    backgroundColor: colors.glass,
                    paddingHorizontal: 13,
                    paddingVertical: 9,
                    borderRadius: 999,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Ionicons
                    name={
                      item.kind === 'recent'
                        ? 'time-outline'
                        : item.kind === 'artist'
                          ? 'person-outline'
                          : item.kind === 'album'
                            ? 'disc-outline'
                            : item.kind === 'playlist'
                              ? 'list-outline'
                              : item.kind === 'correction'
                                ? 'sparkles-outline'
                                : 'musical-note-outline'
                    }
                    size={13}
                    color={colors.textSecondary}
                  />
                  <Text variant="small" numberOfLines={1}>
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {ready ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              style={{ marginHorizontal: -pageGutter }}
              contentContainerStyle={{
                gap: spacing.xs,
                paddingVertical: spacing.md,
                paddingHorizontal: pageGutter,
              }}
            >
              {FILTERS.map((filter) => (
                <FilterChip
                  key={filter.value}
                  label={filter.label}
                  active={type === filter.value}
                  onPress={() => {
                    setType(filter.value);
                    setVisibleTracks(PAGE_SIZE);
                    setSearchMode('full');
                  }}
                />
              ))}
            </ScrollView>
          ) : (
            <View style={{ height: spacing.xl }} />
          )}

          {!ready ? (
            <>
              {recentSearches.length > 0 ? (
                <Rise style={{ marginBottom: 36 }}>
                  <SectionHeader
                    title="Recent searches"
                    actionLabel="Clear"
                    onAction={clearRecent}
                  />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                    {recentSearches.map((value) => (
                      <Springy
                        key={value}
                        onPress={() => {
                          setInput(value);
                          setVisibleTracks(PAGE_SIZE);
                          submit(value);
                        }}
                        label={`Search for ${value}`}
                        outerStyle={{ maxWidth: '100%' }}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 8,
                          height: 42,
                          paddingLeft: 16,
                          paddingRight: 8,
                          borderRadius: 21,
                          backgroundColor: colors.glassStrong,
                        }}
                      >
                        <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
                          {value}
                        </Text>
                        <Pressable
                          onPress={(event) => {
                            event.stopPropagation();
                            removeRecent(value);
                          }}
                          hitSlop={8}
                          accessibilityRole="button"
                          accessibilityLabel={`Remove ${value} from recent searches`}
                          style={{ padding: 4 }}
                        >
                          <Ionicons name="close" size={16} color={colors.textSecondary} />
                        </Pressable>
                      </Springy>
                    ))}
                  </View>
                </Rise>
              ) : null}

              <Rise delay={70} style={{ gap: spacing.sm, marginBottom: 36 }}>
                <SectionHeader title="Browse" />
                <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: -spacing.sm }}>
                  <CategoryTile
                    title="Made for you"
                    subtitle="Your mixes"
                    color="#1ED760"
                    icon="sparkles"
                    onPress={() =>
                      navigation.navigate('BrowseCategory', {
                        kind: 'made-for-you',
                        title: 'Made for you',
                      })
                    }
                  />
                  <CategoryTile
                    title="Charts"
                    subtitle="Popular now"
                    color="#B27BFF"
                    icon="trending-up"
                    onPress={() =>
                      navigation.navigate('BrowseCategory', { kind: 'charts', title: 'Charts' })
                    }
                  />
                </View>
                <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                  <CategoryTile
                    title="New releases"
                    subtitle="Fresh albums"
                    color="#3DD9F5"
                    icon="albums"
                    onPress={() =>
                      navigation.navigate('BrowseCategory', {
                        kind: 'new-releases',
                        title: 'New releases',
                      })
                    }
                  />
                  <CategoryTile
                    title="Moods"
                    subtitle="Match the moment"
                    color="#F5B83D"
                    icon="partly-sunny"
                    onPress={() =>
                      navigation.navigate('BrowseCategory', { kind: 'moods', title: 'Moods' })
                    }
                  />
                </View>
              </Rise>
            </>
          ) : null}

          {ready ? (
            <>
              {parsedSpotify ? (
                <View
                  style={{
                    backgroundColor: colors.glass,
                    borderRadius: radii.xl,
                    padding: spacing.lg,
                    marginBottom: spacing.lg,
                  }}
                >
                  <Text variant="headline" style={{ fontWeight: '800' }}>
                    {parsedSpotify.type === 'playlist'
                      ? 'That’s a Spotify playlist'
                      : `That’s a Spotify ${parsedSpotify.type} link`}
                  </Text>
                  <Text color="textSecondary" style={{ marginTop: 4, marginBottom: spacing.md }}>
                    {parsedSpotify.type === 'playlist'
                      ? 'Bring it into your Sinc library. No Spotify account needed.'
                      : 'Open it in Spotify, or pick a matching song below.'}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                    {parsedSpotify.type === 'playlist' ? (
                      <PrimaryButton
                        label="Import to Sinc Library"
                        icon="download-outline"
                        onPress={() => {
                          navigation.navigate('SpotifyImport', { initialUrl: parsedSpotify.url });
                        }}
                      />
                    ) : (
                      <PrimaryButton
                        label="Open in Spotify"
                        icon="open-outline"
                        onPress={() => void openSpotifyUrl(parsedSpotify.url)}
                      />
                    )}
                  </View>
                </View>
              ) : null}

              {search.isLoading ? (
                <View style={{ marginTop: spacing.md }}>
                  <ListSkeleton rows={6} />
                </View>
              ) : null}

              {search.isError && !data ? (
                <ErrorState
                  title="Search failed"
                  message={
                    search.error instanceof Error
                      ? search.error.message
                      : 'Check your connection and try again.'
                  }
                  onRetry={() => void search.refetch()}
                />
              ) : null}

              {data?.allProvidersFailed ? (
                <ErrorState
                  title="Search is offline"
                  message={
                    providerIssues.length > 0
                      ? providerIssues.join(' · ')
                      : 'Check your connection and try again. Your saved music is in Your Library.'
                  }
                  onRetry={() => void search.refetch()}
                />
              ) : null}

              {data?.partial && providerIssues.length > 0 && !data.allProvidersFailed ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <Notice>Showing partial results · {providerIssues.join(' · ')}</Notice>
                </View>
              ) : null}

              {data?.correction ? (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    marginBottom: spacing.md,
                  }}
                >
                  <Ionicons name="sparkles-outline" size={14} color={colors.textMuted} />
                  <Text variant="small" style={{ color: colors.textSecondary, flex: 1 }}>
                    Showing results for “{data.correction.corrected}” · searched “
                    {data.correction.original}”
                  </Text>
                </View>
              ) : null}

              {spotlightArtist ? (
                <Rise style={{ marginBottom: 32 }}>
                  <TopResult
                    round
                    title={spotlightArtist.name}
                    subtitle="Artist"
                    artworkUri={spotlightArtist.artworkUrl}
                    onPress={() => openArtist(spotlightArtist)}
                    onPlay={() => {
                      const target = normalizeText(spotlightArtist.name);
                      const artistTracks = allTracks.filter((track) =>
                        track.artists.some((artist) => normalizeText(artist.name) === target)
                      );
                      if (artistTracks.length > 0) {
                        void playerService.playQueue(artistTracks, 0);
                      } else {
                        openArtist(spotlightArtist);
                      }
                    }}
                  >
                    <PillButton
                      label={spotlightFollowed ? 'Following' : 'Follow'}
                      accessibilityLabel={`${
                        spotlightFollowed ? 'Unfollow' : 'Follow'
                      } ${spotlightArtist.name}`}
                      active={spotlightFollowed}
                      onPress={() => toggleFollowArtist(spotlightArtist)}
                    />
                  </TopResult>
                </Rise>
              ) : null}

              {spotlightArtist && featuring.length > 0 ? (
                <View style={{ marginBottom: 32 }}>
                  <SectionHeader title={`Featuring ${spotlightArtist.name}`} />
                  <SectionRail bleed={pageGutter}>
                    {featuring.map((item) => (
                      <MediaCard
                        key={item.id}
                        kind="record"
                        title={item.title}
                        subtitle={item.subtitle}
                        artworkUri={item.artworkUri}
                        onPress={item.onPress}
                      />
                    ))}
                  </SectionRail>
                </View>
              ) : null}

              {data?.lowConfidence ? (
                <View style={{ marginBottom: spacing.md }}>
                  <Text variant="small" style={{ color: colors.textMuted }}>
                    No strong match – showing approximate results.
                  </Text>
                </View>
              ) : null}

              {noResults && !search.isError ? (
                <EmptyState
                  icon="search-outline"
                  title={`No results for “${trimmed}”`}
                  message="Try a different spelling or a shorter search."
                  actionLabel="Clear search"
                  onAction={clearSearch}
                />
              ) : null}

              {topAlbumResult ? (
                <Rise style={{ marginBottom: 32 }}>
                  <TopResult
                    title={topAlbumResult.title}
                    subtitle={`Album · ${topAlbumResult.artist?.name ?? ''}`}
                    artworkUri={topAlbumResult.artworkUrl}
                    onPress={() => openAlbum(topAlbumResult)}
                  >
                    <PillButton label="Open album" onPress={() => openAlbum(topAlbumResult)} />
                  </TopResult>
                </Rise>
              ) : null}

              {topPlaylistResult ? (
                <Rise style={{ marginBottom: 32 }}>
                  <TopResult
                    title={topPlaylistResult.name}
                    subtitle={`${sizeOfPlaylist(topPlaylistResult)} · ${sourceForPlaylist(topPlaylistResult)}`}
                    artworkUri={topPlaylistResult.artworkUrl}
                    onPress={() => openPlaylist(topPlaylistResult)}
                  >
                    <PillButton
                      label="Open playlist"
                      onPress={() => openPlaylist(topPlaylistResult)}
                    />
                  </TopResult>
                </Rise>
              ) : null}

              {showTrackTopResult && topResult ? (
                selection.active ? (
                  <View style={{ marginBottom: spacing.lg }}>
                    <SongRow
                      track={topResult.track}
                      subtitle={sourceFor(topResult.track)}
                      isCurrent={currentTrack?.id === topResult.track.id}
                      isPlaying={playing}
                      selectionMode
                      selected={selection.isSelected(topResult.track.id)}
                      onPress={() => selection.toggle(topResult.track.id)}
                    />
                  </View>
                ) : (
                  <Rise style={{ marginBottom: 32 }}>
                    <TopResult
                      // The guests move next to the artist, so a long list of them
                      // cannot push "(Remix)" off the card.
                      title={topTitle.name}
                      subtitle={[
                        ...topResult.track.artists.map((artist) => artist.name),
                        ...topTitle.credits,
                      ].join(', ')}
                      artworkUri={topResult.track.artworkUrl}
                      playing={playing && currentTrack?.id === topResult.track.id}
                      onPress={() => playTrack(topResult.track)}
                      onPlay={() => {
                        if (playing && currentTrack?.id === topResult.track.id) {
                          void playerService.togglePlayPause();
                        } else {
                          playTrack(topResult.track);
                        }
                      }}
                    >
                      <GlassButton
                        icon="ellipsis-horizontal"
                        label={`More options for ${topResult.track.title}`}
                        size={48}
                        onPress={() => openSongMenu(topResult.track, { sourceLabel: 'Top result' })}
                      />
                    </TopResult>
                  </Rise>
                )
              ) : null}

              {rankedRemoteTracks.length > 0 ? (
                <View style={{ marginBottom: 32 }}>
                  <SectionHeader
                    title="Songs"
                    actionLabel={selection.active ? 'Done' : type === 'all' ? 'See all' : undefined}
                    onAction={
                      selection.active
                        ? selection.cancel
                        : type === 'all'
                          ? () => {
                              setType('tracks');
                              setVisibleTracks(PAGE_SIZE);
                            }
                          : undefined
                    }
                  />
                  {rankedRemoteTracks.slice(0, visibleTracks).map((track) => (
                    <SongRow
                      key={track.id}
                      track={track}
                      subtitle={sourceFor(track)}
                      downloaded={downloadedTrackIds.has(track.id)}
                      showDuration={false}
                      trailing={
                        trackTypeLabel(track) === 'Song' ? undefined : (
                          <View style={{ justifyContent: 'center' }}>
                            <Pill label={trackTypeLabel(track)} />
                          </View>
                        )
                      }
                      isCurrent={currentTrack?.id === track.id}
                      isPlaying={playing}
                      selectionMode={selection.active}
                      selected={selection.isSelected(track.id)}
                      onLongPress={() => selection.toggle(track.id)}
                      onPress={() => {
                        if (selection.active) selection.toggle(track.id);
                        else playTrack(track);
                      }}
                      onMore={
                        selection.active
                          ? undefined
                          : () => openSongMenu(track, { sourceLabel: 'Search result' })
                      }
                    />
                  ))}
                  {rankedRemoteTracks.length > visibleTracks ? (
                    <PrimaryButton
                      label="Load more songs"
                      variant="secondary"
                      compact
                      style={{ alignSelf: 'center', marginTop: spacing.sm }}
                      onPress={() => setVisibleTracks((count) => count + PAGE_SIZE)}
                    />
                  ) : null}
                  {!search.isFetchingNextPage &&
                  search.hasNextPage &&
                  rankedRemoteTracks.length <= visibleTracks ? (
                    <PrimaryButton
                      label="Search more results"
                      variant="secondary"
                      compact
                      style={{ alignSelf: 'center', marginTop: spacing.sm }}
                      onPress={() => {
                        void search.fetchNextPage().then(() => {
                          setVisibleTracks((count) =>
                            Math.max(count + PAGE_SIZE, rankedRemoteTracks.length + PAGE_SIZE)
                          );
                        });
                      }}
                    />
                  ) : null}
                  {search.isFetchingNextPage ? (
                    <View style={{ paddingVertical: spacing.md, alignItems: 'center' }}>
                      <SkeletonBlock height={12} width="35%" />
                    </View>
                  ) : null}
                </View>
              ) : null}

              {remoteArtists.length > 0 ? (
                <View style={{ marginBottom: 32 }}>
                  <SectionHeader
                    title="Artists"
                    subtitle={
                      type === 'artists' ? `${remoteArtists.length} artists found` : undefined
                    }
                    actionLabel={type === 'all' ? 'See all' : undefined}
                    onAction={type === 'all' ? () => setType('artists') : undefined}
                  />
                  {type === 'artists' ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: spacing.sm,
                        rowGap: spacing.lg,
                      }}
                    >
                      {remoteArtists.map((artist) => (
                        <ArtistCard
                          key={artist.id}
                          name={artist.name}
                          artworkUri={artist.artworkUrl}
                          size={Math.floor((width - pageGutter * 2 - spacing.sm * 2) / 3)}
                          onPress={() => openArtist(artist)}
                        />
                      ))}
                    </View>
                  ) : (
                    <SectionRail bleed={pageGutter}>
                      {remoteArtists.map((artist) => (
                        <ArtistCard
                          key={artist.id}
                          name={artist.name}
                          artworkUri={artist.artworkUrl}
                          onPress={() => openArtist(artist)}
                        />
                      ))}
                    </SectionRail>
                  )}
                </View>
              ) : null}

              {remoteAlbums.length > 0 ? (
                <View style={{ marginBottom: 32 }}>
                  <SectionHeader
                    title="Albums"
                    subtitle={type === 'albums' ? `${remoteAlbums.length} albums found` : undefined}
                    actionLabel={type === 'all' ? 'See all' : undefined}
                    onAction={type === 'all' ? () => setType('albums') : undefined}
                  />
                  {type === 'albums' ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: spacing.sm,
                        rowGap: spacing.lg,
                      }}
                    >
                      {remoteAlbums.map((album) => (
                        <MediaCard
                          key={album.id}
                          kind="record"
                          title={album.title}
                          subtitle={album.artist?.name}
                          artworkUri={album.artworkUrl}
                          width={recordGridSize(width)}
                          size={recordGridSize(width)}
                          onPress={() => openAlbum(album)}
                        />
                      ))}
                    </View>
                  ) : (
                    <SectionRail bleed={pageGutter}>
                      {remoteAlbums.map((album) => (
                        <MediaCard
                          kind="record"
                          key={album.id}
                          title={album.title}
                          subtitle={album.artist?.name}
                          artworkUri={album.artworkUrl}
                          onPress={() => openAlbum(album)}
                        />
                      ))}
                    </SectionRail>
                  )}
                </View>
              ) : null}

              {remotePlaylists.length > 0 ? (
                <View style={{ marginBottom: 32 }}>
                  <SectionHeader
                    title="Playlists"
                    actionLabel={type === 'all' ? 'See all' : undefined}
                    onAction={type === 'all' ? () => setType('playlists') : undefined}
                  />
                  {remotePlaylists.map((playlist) => (
                    <MediaRow
                      key={playlist.id}
                      title={playlist.name}
                      subtitle={`${sizeOfPlaylist(playlist)} · ${sourceForPlaylist(playlist)}`}
                      artworkUri={playlist.artworkUrl}
                      onPress={() => openPlaylist(playlist)}
                    />
                  ))}
                </View>
              ) : null}

              {search.isFetching && data ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <SkeletonBlock height={12} width="45%" />
                </View>
              ) : null}
            </>
          ) : null}

          <View style={{ height: spacing.xxl }} />
        </View>
      </Screen>

      {selection.active ? (
        <TrackSelectionFooter selection={selection} tracks={allTracks} bottomInset={spacing.sm} />
      ) : null}

      <BottomSheet
        visible={filtersVisible}
        onClose={() => setFiltersVisible(false)}
        title="Narrow it down"
        subtitle="Works together with whatever you type"
        scroll
      >
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
          {FILTER_FIELDS.map((field) => (
            <Field
              key={field.key}
              label={field.label}
              value={filterDraft[field.key]}
              onChangeText={(value) =>
                setFilterDraft((previous) => ({ ...previous, [field.key]: value }))
              }
              placeholder={field.placeholder}
              keyboardType={field.numeric ? 'number-pad' : 'default'}
              autoCapitalize={field.key === 'isrc' ? 'characters' : 'none'}
              autoCorrect={false}
            />
          ))}
          <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs }}>
            <PrimaryButton
              label="Clear"
              variant="secondary"
              style={{ flex: 1 }}
              onPress={() => setFilterDraft({ artist: '', album: '', year: '', isrc: '' })}
            />
            <PrimaryButton label="Apply" style={{ flex: 1 }} onPress={applyFilters} />
          </View>
        </View>
      </BottomSheet>
    </View>
  );
}
