import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '@sinc/shared';
import { normalizeText } from '@sinc/shared';
import { Screen, SectionHeader } from '../components/Screen';
import { Text } from '../components/Text';
import { SearchInput, FilterChip } from '../components/Fields';
import { PrimaryButton } from '../components/Buttons';
import { SongRow } from '../components/SongRow';
import { CategoryTile, MediaCard, ArtistCard, SectionRail } from '../components/Cards';
import { EmptyState, ErrorState, ListSkeleton, Pill, SkeletonBlock } from '../components/State';
import { Artwork } from '../components/Artwork';
import { colors, radii, spacing } from '../theme';
import { useSearch } from '../../features/search/useSearch';
import { useSearchStore, MIN_QUERY_CHARS } from '../../features/search/searchStore';
import type { SearchType } from '../../api/music';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { usePlayerStore } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { parseSpotifyUrl, openSpotifyUrl } from '../../services/providers/spotifyUrl';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import { useTrackSelection } from '../selection/useTrackSelection';
import { searchLocalLibrary, topTrackIsConsistent } from './searchLocal';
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
  const [visibleLocalTracks, setVisibleLocalTracks] = useState(PAGE_SIZE);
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
      setVisibleLocalTracks(PAGE_SIZE);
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
    setVisibleLocalTracks(PAGE_SIZE);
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
  const currentTrack = usePlayerStore((state) => state.queue[state.currentIndex] ?? null);
  const playing = usePlayerStore((state) => state.status === 'playing');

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

  // Normalizing every library title on each keystroke is wasted work: the
  // suggestion index is rebuilt only when a source changes, and suggestions
  // never trigger a network request.
  const local = useMemo(
    () =>
      searchLocalLibrary({
        query: localQuery,
        recentlyPlayed,
        favorites,
        downloadedTracks,
        playlists,
        artists: followedArtists,
        albums: followedAlbums,
      }),
    [
      localQuery,
      recentlyPlayed,
      favorites,
      downloadedTracks,
      playlists,
      followedArtists,
      followedAlbums,
    ]
  );

  const search = useSearch(providerQuery, type, true, searchMode);
  const trimmed = storedQuery.trim();
  const ready = providerQuery.trim().length >= MIN_QUERY_CHARS;
  const data = search.data;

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

  const suggestions = useMemo(
    () =>
      buildSearchSuggestions({
        query: input,
        recent: recentSearches,
        entities: suggestionEntities,
      }),
    [input, recentSearches, suggestionEntities]
  );
  const localTrackIds = useMemo(
    () => new Set(local.tracks.map((track) => track.id)),
    [local.tracks]
  );
  const remoteTracks = useMemo(
    () =>
      type === 'all' || type === 'tracks'
        ? (data?.tracks?.data ?? [])
            .filter((row) => !localTrackIds.has(row.track.id))
            .filter((row) => matchesTrackFilters(row.track, parsedQuery))
            .map((row) => row.track)
        : [],
    [data, localTrackIds, type, parsedQuery]
  );
  const localTracks = useMemo(
    () =>
      (type === 'all' || type === 'tracks' ? local.tracks : []).filter((track) =>
        matchesTrackFilters(track, parsedQuery)
      ),
    [type, local.tracks, parsedQuery]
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
    const entries = [
      ...[...localTracks, ...remoteTracks].map((track) => {
        const row = catalogRows.get(track.id);
        // Rows the catalog also returned keep its correction/provider evidence,
        // including songs already in the library; the rest are scored here.
        return row
          ? {
              track,
              score: row.score,
              confidence: row.confidence,
              matchReasons: row.matchReasons,
            }
          : { track };
      }),
    ];
    // One pipeline: merge local + catalog-ranked remote, personalize once with
    // a bounded band, then split the Top Result from the same ranked list the
    // sections use.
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
    localTracks,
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
  const localRankedIds = useMemo(
    () => new Set(localTracks.map((track) => track.id)),
    [localTracks]
  );
  const localRows = useMemo(
    () =>
      trackRanking.rows.filter((row) => localRankedIds.has(row.track.id)).map((row) => row.track),
    [trackRanking, localRankedIds]
  );
  const remoteRows = useMemo(
    () =>
      trackRanking.rows.filter((row) => !localRankedIds.has(row.track.id)).map((row) => row.track),
    [trackRanking, localRankedIds]
  );
  const localPlaylists = useMemo(
    () =>
      (type === 'all' || type === 'playlists' ? local.playlists : []).filter((playlist) =>
        matchesPlaylistFilters(playlist, parsedQuery)
      ),
    [type, local.playlists, parsedQuery]
  );
  const localArtists = useMemo(
    () =>
      (type === 'all' || type === 'artists' ? local.artists : []).filter((artist) =>
        matchesArtistFilters(artist, parsedQuery)
      ),
    [type, local.artists, parsedQuery]
  );
  const localAlbums = useMemo(
    () =>
      (type === 'all' || type === 'albums' ? local.albums : []).filter((album) =>
        matchesAlbumFilters(album, parsedQuery)
      ),
    [type, local.albums, parsedQuery]
  );
  const localArtistIds = useMemo(
    () => new Set(local.artists.map((artist) => artist.id)),
    [local.artists]
  );
  const localAlbumIds = useMemo(
    () => new Set(local.albums.map((album) => album.id)),
    [local.albums]
  );
  const localPlaylistIds = useMemo(
    () => new Set(local.playlists.map((playlist) => playlist.id)),
    [local.playlists]
  );
  const remoteArtists = useMemo(
    () =>
      type === 'all' || type === 'artists'
        ? (data?.artists?.data ?? [])
            .filter((artist) => !localArtistIds.has(artist.id))
            .filter((artist) => matchesArtistFilters(artist, parsedQuery))
        : [],
    [type, data, localArtistIds, parsedQuery]
  );
  const remoteAlbums = useMemo(
    () =>
      type === 'all' || type === 'albums'
        ? (data?.albums?.data ?? [])
            .filter((album) => !localAlbumIds.has(album.id))
            .filter((album) => matchesAlbumFilters(album, parsedQuery))
        : [],
    [type, data, localAlbumIds, parsedQuery]
  );
  const remotePlaylists = useMemo(
    () =>
      type === 'all' || type === 'playlists'
        ? (data?.playlists?.data ?? [])
            .filter((playlist) => !localPlaylistIds.has(playlist.id))
            .filter((playlist) => matchesPlaylistFilters(playlist, parsedQuery))
        : [],
    [type, data, localPlaylistIds, parsedQuery]
  );

  // Spotify-style entity header: when the query clearly names an artist, lead
  // with that artist instead of burying them in a rail. The catalog's
  // cross-entity Top Result owns the decision whenever it has one, so the
  // header can never disagree with the ranked sections.
  const spotlightArtist = useMemo(() => {
    if (type !== 'all' && type !== 'artists') return null;
    if (engineTop) {
      if (engineTop.type !== 'artist') return null;
      const found = [...localArtists, ...remoteArtists].find(
        (artist) => artist.id === engineTop.id
      );
      if (found) return found;
    }
    // Still loading: wait for the ranked answer instead of showing a guess.
    if (engineTop || data?.interim) return null;
    const query = normalizeText(providerQuery);
    if (query.length < MIN_QUERY_CHARS) return null;
    // Already ranked by name and popularity; sorting again by spelling alone
    // would put an unknown exact namesake above the star.
    const best = [...localArtists, ...remoteArtists].find((artist) =>
      normalizeText(artist.name).includes(query)
    );
    if (best) return best;
    // Providers may fail the artist entity while still returning their songs:
    // fall back to the lead artist of the best track when it matches the query.
    const lead = allTracks[0]?.artists[0];
    if (!lead) return null;
    const leadName = normalizeText(lead.name);
    return query.startsWith(leadName) || leadName.startsWith(query) ? lead : null;
  }, [type, providerQuery, localArtists, remoteArtists, allTracks, engineTop, data?.interim]);

  const spotlightFollowed = spotlightArtist
    ? followedArtists.some(
        (artist) => artist.name.trim().toLowerCase() === spotlightArtist.name.trim().toLowerCase()
      )
    : false;

  // Album/playlist Top Result cards reuse the same engine decision as the
  // artist header and track card, so only one entity is ever "top".
  const topAlbumResult =
    engineTop?.type === 'album'
      ? [...localAlbums, ...remoteAlbums].find((album) => album.id === engineTop.id)
      : undefined;
  const topPlaylistResult =
    engineTop?.type === 'playlist'
      ? remotePlaylists.find((playlist) => playlist.id === engineTop.id)
      : undefined;
  const showTrackTopResult =
    !spotlightArtist &&
    (engineTop !== undefined || !data?.interim) &&
    topTrackIsConsistent(engineTop, topResult?.track.id);
  // The song on the Top Result card is not repeated right below it.
  const cardTrackId = showTrackTopResult ? topResult?.track.id : undefined;
  const rankedLocalTracks = localRows.filter((track) => track.id !== cardTrackId);
  const rankedRemoteTracks = remoteRows.filter((track) => track.id !== cardTrackId);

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
    for (const album of [...localAlbums, ...remoteAlbums]) {
      if (normalizeText(album.artist?.name ?? '') !== target) continue;
      push({
        id: `album:${album.id}`,
        title: album.title,
        subtitle: album.artist?.name,
        artworkUri: album.artworkUrl,
        onPress: () => navigation.navigate('Album', { id: album.id, title: album.title }),
      });
    }
    for (const playlist of localPlaylists) {
      if (!normalizeText(playlist.name).includes(target)) continue;
      push({
        id: `playlist:${playlist.id}`,
        title: playlist.name,
        subtitle: 'Playlist',
        artworkUri:
          playlist.coverArtworkUrl ?? playlist.tracks.find((track) => track.artworkUrl)?.artworkUrl,
        onPress: () => navigation.navigate('LocalPlaylist', { id: playlist.id }),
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
  }, [spotlightArtist, localAlbums, remoteAlbums, localPlaylists, remotePlaylists, navigation]);

  const noResults =
    ready &&
    !search.isLoading &&
    !search.isError &&
    !data?.allProvidersFailed &&
    allTracks.length === 0 &&
    remoteArtists.length + localArtists.length === 0 &&
    remoteAlbums.length + localAlbums.length === 0 &&
    remotePlaylists.length + localPlaylists.length === 0;

  const providerIssues = Object.entries(data?.providers ?? {})
    .filter(([, summary]) => !summary.status.startsWith('SUCCESS'))
    .map(
      ([provider, summary]) => `${provider}: ${summary.status.toLowerCase().split('_').join(' ')}`
    );
  // so typing/chip changes cannot storm source resolution; PlayerService also
  // rate-limits per track and the native layer joins in-flight resolves.
  useEffect(() => {
    if (!ready || search.isFetching) return;
    const top = remoteTracks[0];
    if (!top) return;
    const handle = setTimeout(() => playerService.warmUpcoming([top]), 700);
    return () => clearTimeout(handle);
  }, [ready, remoteTracks, search.isFetching]);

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
    if (playlist.providerIds.audius) return 'Audius';
    if (playlist.providerIds.deezer) return 'Deezer';
    return 'Sinc';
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
        scrollProps={{ keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'on-drag' }}
      >
        <View style={{ paddingHorizontal: 20 }}>
          <View style={{ paddingTop: spacing.sm, marginBottom: spacing.lg }}>
            <Text variant="display">Search</Text>
            <Text variant="small" style={{ marginTop: 3 }}>
              Songs, artists and playlists from iTunes, Deezer and Audius, plus your library.
            </Text>
          </View>

          <SearchInput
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
            onClear={() => {
              cancelDebounce();
              setInput('');
              setVisibleTracks(PAGE_SIZE);
              setVisibleLocalTracks(PAGE_SIZE);
              setQuery('');
            }}
            placeholder="What do you want to listen to?"
          />

          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              paddingTop: spacing.xs,
            }}
          >
            <Pressable
              onPress={openFilters}
              accessibilityRole="button"
              accessibilityLabel="Open search filters"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: hasSearchFilters(parsedQuery) ? colors.accent : colors.borderSoft,
                backgroundColor: hasSearchFilters(parsedQuery) ? colors.accentSoft : colors.card,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Ionicons
                name="options-outline"
                size={13}
                color={hasSearchFilters(parsedQuery) ? colors.accent : colors.textSecondary}
              />
              <Text
                variant="caption"
                style={{
                  fontWeight: '700',
                  color: hasSearchFilters(parsedQuery) ? colors.accent : colors.textSecondary,
                }}
              >
                Filters
              </Text>
            </Pressable>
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
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    backgroundColor: colors.accentSoft,
                    borderWidth: 1,
                    borderColor: colors.accent,
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  <Text variant="caption" style={{ color: colors.accent, fontWeight: '700' }}>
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
                paddingTop: spacing.xs,
                paddingBottom: spacing.xs,
              }}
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
                    backgroundColor: colors.input,
                    borderWidth: 1,
                    borderColor: colors.borderSoft,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 16,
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
              contentContainerStyle={{ gap: spacing.xs, paddingVertical: spacing.md }}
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
                <View style={{ marginBottom: spacing.xxl }}>
                  <SectionHeader
                    title="Recent searches"
                    actionLabel="Clear"
                    onAction={clearRecent}
                  />
                  {recentSearches.map((value) => (
                    <Pressable
                      key={value}
                      onPress={() => {
                        setInput(value);
                        setVisibleTracks(PAGE_SIZE);
                        submit(value);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Search for ${value}`}
                      style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: spacing.sm,
                        minHeight: 44,
                        opacity: pressed ? 0.6 : 1,
                      })}
                    >
                      <Ionicons name="time-outline" size={19} color={colors.textMuted} />
                      <Text variant="body" style={{ flex: 1 }} numberOfLines={1}>
                        {value}
                      </Text>
                      <Pressable
                        onPress={(event) => {
                          event.stopPropagation();
                          removeRecent(value);
                        }}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${value} from recent searches`}
                      >
                        <Ionicons name="close" size={18} color={colors.textMuted} />
                      </Pressable>
                    </Pressable>
                  ))}
                </View>
              ) : null}

              <SectionHeader title="Browse" subtitle="Pick a lane and start listening" />
              <View style={{ gap: spacing.sm, marginBottom: spacing.xl }}>
                <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                  <CategoryTile
                    title="Made for you"
                    subtitle="Your mixes"
                    colors={['#145A35', '#1ED760']}
                    icon={<Ionicons name="sparkles" size={28} color="rgba(255,255,255,0.6)" />}
                    onPress={() =>
                      navigation.navigate('BrowseCategory', {
                        kind: 'made-for-you',
                        title: 'Made for you',
                      })
                    }
                  />
                  <CategoryTile
                    title="Charts"
                    subtitle="What’s hot now"
                    colors={['#2A1A55', '#7B5CFF']}
                    icon={<Ionicons name="trending-up" size={28} color="rgba(255,255,255,0.55)" />}
                    onPress={() =>
                      navigation.navigate('BrowseCategory', { kind: 'charts', title: 'Charts' })
                    }
                  />
                </View>
                <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                  <CategoryTile
                    title="New releases"
                    subtitle="Fresh albums"
                    colors={['#123C4D', '#26B7D9']}
                    icon={<Ionicons name="albums" size={28} color="rgba(255,255,255,0.55)" />}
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
                    colors={['#5A3416', '#F5C451']}
                    icon={<Ionicons name="partly-sunny" size={28} color="rgba(255,255,255,0.55)" />}
                    onPress={() =>
                      navigation.navigate('BrowseCategory', { kind: 'moods', title: 'Moods' })
                    }
                  />
                </View>
              </View>

              {local.tracks.length > 0 ? (
                <View style={{ marginBottom: spacing.xl }}>
                  <SectionHeader
                    title="From your library"
                    subtitle="Liked, recent and downloaded songs"
                  />
                  {local.tracks.slice(0, 4).map((track) => (
                    <SongRow
                      key={track.id}
                      track={track}
                      subtitle={`${track.artists.map((artist) => artist.name).join(', ')} · ${
                        local.downloadedIds.has(track.id) ? 'Downloaded' : 'In your library'
                      }`}
                      downloaded={local.downloadedIds.has(track.id)}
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
                          : () => openSongMenu(track, { sourceLabel: 'From your library' })
                      }
                    />
                  ))}
                </View>
              ) : null}
            </>
          ) : null}

          {ready ? (
            <>
              {parsedSpotify ? (
                <View
                  style={{
                    backgroundColor: colors.card,
                    borderRadius: radii.lg,
                    borderWidth: 1,
                    borderColor: '#1DB954',
                    padding: spacing.md,
                    marginTop: spacing.sm,
                    marginBottom: spacing.md,
                  }}
                >
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.sm,
                      marginBottom: spacing.xs,
                    }}
                  >
                    <Ionicons name="musical-notes" size={20} color="#1DB954" />
                    <Text variant="bodyStrong">
                      {parsedSpotify.type === 'playlist'
                        ? 'Spotify Playlist Detected'
                        : `Spotify ${parsedSpotify.type.charAt(0).toUpperCase() + parsedSpotify.type.slice(1)} Link`}
                    </Text>
                    <Pill label="Spotify" />
                  </View>
                  <Text
                    variant="small"
                    style={{ color: colors.textSecondary, marginBottom: spacing.md }}
                  >
                    {parsedSpotify.type === 'playlist'
                      ? 'Import and convert this playlist into your Sinc library without a Spotify account.'
                      : 'Open directly in Spotify or search matched songs in Sinc.'}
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
                rankedLocalTracks.length +
                  localArtists.length +
                  localAlbums.length +
                  localPlaylists.length >
                0 ? (
                  <View
                    style={{
                      backgroundColor: colors.card,
                      borderRadius: radii.md,
                      borderWidth: 1,
                      borderColor: colors.borderSoft,
                      padding: spacing.sm,
                      marginBottom: spacing.md,
                    }}
                  >
                    <Text variant="small">
                      Offline — showing library matches only
                      {providerIssues.length > 0 ? ` · ${providerIssues.join(' · ')}` : ''}
                    </Text>
                  </View>
                ) : (
                  <ErrorState
                    title="Search providers unavailable"
                    message={
                      providerIssues.length > 0
                        ? providerIssues.join(' · ')
                        : 'No search provider could be reached. Check your connection and try again.'
                    }
                    onRetry={() => void search.refetch()}
                  />
                )
              ) : null}

              {data?.partial && providerIssues.length > 0 && !data.allProvidersFailed ? (
                <View
                  style={{
                    backgroundColor: colors.card,
                    borderRadius: radii.md,
                    borderWidth: 1,
                    borderColor: colors.borderSoft,
                    padding: spacing.sm,
                    marginBottom: spacing.md,
                  }}
                >
                  <Text variant="small">
                    Showing partial results · {providerIssues.join(' · ')}
                  </Text>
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
                <View
                  style={{
                    backgroundColor: colors.card,
                    borderRadius: radii.lg,
                    borderWidth: 1,
                    borderColor: colors.borderSoft,
                    padding: spacing.md,
                    marginBottom: spacing.md,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                    <Pressable
                      onPress={() => openArtist(spotlightArtist)}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${spotlightArtist.name}`}
                    >
                      <Artwork uri={spotlightArtist.artworkUrl} size={64} radius={32} />
                    </Pressable>
                    <Pressable
                      onPress={() => openArtist(spotlightArtist)}
                      style={{ flex: 1 }}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${spotlightArtist.name}`}
                    >
                      <Text variant="headline" numberOfLines={1}>
                        {spotlightArtist.name}
                      </Text>
                      <Text variant="small" style={{ color: colors.textSecondary }}>
                        Artist
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => toggleFollowArtist(spotlightArtist)}
                      accessibilityRole="button"
                      accessibilityLabel={`${
                        spotlightFollowed ? 'Unfollow' : 'Follow'
                      } ${spotlightArtist.name}`}
                      style={({ pressed }) => ({
                        paddingHorizontal: 14,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: spotlightFollowed ? colors.accent : colors.borderSoft,
                        backgroundColor: spotlightFollowed ? colors.accentSoft : 'transparent',
                        opacity: pressed ? 0.6 : 1,
                      })}
                    >
                      <Text variant="small" style={{ fontWeight: '700' }}>
                        {spotlightFollowed ? 'Following' : 'Follow'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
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
                      accessibilityRole="button"
                      accessibilityLabel={`Play ${spotlightArtist.name}`}
                      style={({ pressed }) => ({
                        width: 44,
                        height: 44,
                        borderRadius: 22,
                        backgroundColor: colors.accent,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: pressed ? 0.75 : 1,
                      })}
                    >
                      <Ionicons name="play" size={22} color={colors.onAccent} />
                    </Pressable>
                  </View>
                </View>
              ) : null}

              {spotlightArtist && featuring.length > 0 ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <SectionHeader title={`Featuring ${spotlightArtist.name}`} />
                  <SectionRail>
                    {featuring.map((item) => (
                      <MediaCard
                        key={item.id}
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
                  message="Try a different spelling, a shorter search, or look in your own library instead."
                  actionLabel="Clear search"
                  onAction={() => {
                    cancelDebounce();
                    setInput('');
                    setVisibleTracks(PAGE_SIZE);
                    setVisibleLocalTracks(PAGE_SIZE);
                    setQuery('');
                  }}
                />
              ) : null}

              {topAlbumResult ? (
                <View style={{ marginTop: spacing.md, marginBottom: spacing.lg }}>
                  <SectionHeader title="Top result" />
                  <MediaCard
                    title={topAlbumResult.title}
                    subtitle={topAlbumResult.artist?.name}
                    artworkUri={topAlbumResult.artworkUrl}
                    onPress={() => openAlbum(topAlbumResult)}
                  />
                </View>
              ) : null}

              {topPlaylistResult ? (
                <View style={{ marginTop: spacing.md, marginBottom: spacing.lg }}>
                  <SectionHeader title="Top result" />
                  <Pressable
                    onPress={() =>
                      navigation.navigate('Playlist', {
                        id: topPlaylistResult.id,
                        name: topPlaylistResult.name,
                      })
                    }
                    accessibilityRole="button"
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.sm,
                      paddingVertical: 7,
                      opacity: pressed ? 0.65 : 1,
                    })}
                  >
                    <Artwork uri={topPlaylistResult.artworkUrl} size={48} radius={8} />
                    <View style={{ flex: 1 }}>
                      <Text variant="bodyStrong" numberOfLines={1}>
                        {topPlaylistResult.name}
                      </Text>
                      <Text variant="small">
                        {topPlaylistResult.trackCount > 0
                          ? `${topPlaylistResult.trackCount} songs`
                          : 'Playlist'}{' '}
                        · {sourceForPlaylist(topPlaylistResult)}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
                  </Pressable>
                </View>
              ) : null}

              {showTrackTopResult && topResult ? (
                <View style={{ marginTop: spacing.md, marginBottom: spacing.lg }}>
                  <SectionHeader title="Top result" />
                  <SongRow
                    track={topResult.track}
                    subtitle={sourceFor(topResult.track)}
                    isCurrent={currentTrack?.id === topResult.track.id}
                    isPlaying={playing}
                    selectionMode={selection.active}
                    selected={selection.isSelected(topResult.track.id)}
                    onLongPress={() => selection.toggle(topResult.track.id)}
                    onPress={() => {
                      if (selection.active) selection.toggle(topResult.track.id);
                      else playTrack(topResult.track);
                    }}
                    onMore={
                      selection.active
                        ? undefined
                        : () => openSongMenu(topResult.track, { sourceLabel: 'Top result' })
                    }
                  />
                </View>
              ) : null}

              {rankedLocalTracks.length > 0 ? (
                <View style={{ marginTop: spacing.md, marginBottom: spacing.lg }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.xs,
                      marginBottom: spacing.xs,
                    }}
                  >
                    <Text variant="bodyStrong">From your library</Text>
                    <Pill label="Saved" />
                  </View>
                  {rankedLocalTracks.slice(0, visibleLocalTracks).map((track) => (
                    <SongRow
                      key={track.id}
                      track={track}
                      subtitle={`${track.artists.map((artist) => artist.name).join(', ')} · ${
                        local.downloadedIds.has(track.id) ? 'Downloaded' : 'In your library'
                      }`}
                      downloaded={local.downloadedIds.has(track.id)}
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
                          : () => openSongMenu(track, { sourceLabel: 'From your library' })
                      }
                    />
                  ))}
                  {rankedLocalTracks.length > visibleLocalTracks ? (
                    <Pressable
                      onPress={() => setVisibleLocalTracks((count) => count + PAGE_SIZE)}
                      accessibilityRole="button"
                      style={{ paddingVertical: spacing.md, alignItems: 'center' }}
                    >
                      <Text variant="small" style={{ color: colors.accent, fontWeight: '700' }}>
                        Show more from your library
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {rankedRemoteTracks.length > 0 ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <SectionHeader
                    title="Songs"
                    subtitle={type === 'all' ? 'Results from iTunes, Deezer and Audius' : undefined}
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
                      showDuration={false}
                      trailing={<Pill label={trackTypeLabel(track)} />}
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
                    <Pressable
                      onPress={() => setVisibleTracks((count) => count + PAGE_SIZE)}
                      accessibilityRole="button"
                      style={{ paddingVertical: spacing.md, alignItems: 'center' }}
                    >
                      <Text variant="small" style={{ color: colors.accent, fontWeight: '700' }}>
                        Load more songs
                      </Text>
                    </Pressable>
                  ) : null}
                  {!search.isFetchingNextPage &&
                  search.hasNextPage &&
                  rankedRemoteTracks.length <= visibleTracks ? (
                    <Pressable
                      onPress={() => {
                        void search.fetchNextPage().then(() => {
                          setVisibleTracks((count) =>
                            Math.max(count + PAGE_SIZE, rankedRemoteTracks.length + PAGE_SIZE)
                          );
                        });
                      }}
                      accessibilityRole="button"
                      style={{ paddingVertical: spacing.md, alignItems: 'center' }}
                    >
                      <Text variant="small" style={{ color: colors.accent, fontWeight: '700' }}>
                        Search more results
                      </Text>
                    </Pressable>
                  ) : null}
                  {search.isFetchingNextPage ? (
                    <View style={{ paddingVertical: spacing.md, alignItems: 'center' }}>
                      <SkeletonBlock height={12} width="35%" />
                    </View>
                  ) : null}
                </View>
              ) : null}

              {localArtists.length + remoteArtists.length > 0 ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <SectionHeader
                    title="Artists"
                    subtitle={
                      type === 'artists'
                        ? `${localArtists.length + remoteArtists.length} artists found`
                        : undefined
                    }
                    actionLabel={type === 'all' ? 'See all' : undefined}
                    onAction={type === 'all' ? () => setType('artists') : undefined}
                  />
                  {type === 'artists' ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: spacing.md,
                        paddingTop: spacing.xs,
                      }}
                    >
                      {[...localArtists, ...remoteArtists].map((artist) => (
                        <View key={artist.id} style={{ width: '47%' }}>
                          <ArtistCard
                            name={artist.name}
                            artworkUri={artist.artworkUrl}
                            onPress={() => openArtist(artist)}
                          />
                        </View>
                      ))}
                    </View>
                  ) : (
                    <SectionRail>
                      {localArtists.map((artist) => (
                        <View key={`local-${artist.id}`}>
                          <ArtistCard
                            name={artist.name}
                            artworkUri={artist.artworkUrl}
                            onPress={() => openArtist(artist)}
                          />
                        </View>
                      ))}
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

              {localAlbums.length + remoteAlbums.length > 0 ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <SectionHeader
                    title="Albums"
                    subtitle={
                      type === 'albums'
                        ? `${localAlbums.length + remoteAlbums.length} albums found`
                        : undefined
                    }
                    actionLabel={type === 'all' ? 'See all' : undefined}
                    onAction={type === 'all' ? () => setType('albums') : undefined}
                  />
                  {type === 'albums' ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: spacing.md,
                        paddingTop: spacing.xs,
                      }}
                    >
                      {[...localAlbums, ...remoteAlbums].map((album) => (
                        <View key={album.id} style={{ width: '47%' }}>
                          <MediaCard
                            title={album.title}
                            subtitle={album.artist?.name}
                            artworkUri={album.artworkUrl}
                            onPress={() => openAlbum(album)}
                          />
                        </View>
                      ))}
                    </View>
                  ) : (
                    <SectionRail>
                      {localAlbums.map((album) => (
                        <MediaCard
                          key={`local-${album.id}`}
                          title={album.title}
                          subtitle={album.artist?.name}
                          artworkUri={album.artworkUrl}
                          onPress={() => openAlbum(album)}
                        />
                      ))}
                      {remoteAlbums.map((album) => (
                        <MediaCard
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

              {localPlaylists.length + remotePlaylists.length > 0 ? (
                <View style={{ marginBottom: spacing.lg }}>
                  <SectionHeader
                    title="Playlists"
                    subtitle="From Deezer, Audius and your library"
                    actionLabel={type === 'all' ? 'See all' : undefined}
                    onAction={type === 'all' ? () => setType('playlists') : undefined}
                  />
                  {localPlaylists.map((playlist) => (
                    <Pressable
                      key={playlist.id}
                      onPress={() => navigation.navigate('LocalPlaylist', { id: playlist.id })}
                      accessibilityRole="button"
                      style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: spacing.sm,
                        paddingVertical: 7,
                        opacity: pressed ? 0.65 : 1,
                      })}
                    >
                      <Artwork
                        uri={
                          playlist.coverArtworkUrl ??
                          playlist.tracks.find((track) => track.artworkUrl)?.artworkUrl
                        }
                        size={48}
                        radius={8}
                      />
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyStrong" numberOfLines={1}>
                          {playlist.name}
                        </Text>
                        <Text variant="small">{playlist.tracks.length} songs · On this device</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
                    </Pressable>
                  ))}
                  {remotePlaylists.map((playlist) => (
                    <Pressable
                      key={playlist.id}
                      onPress={() =>
                        navigation.navigate('Playlist', { id: playlist.id, name: playlist.name })
                      }
                      accessibilityRole="button"
                      style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: spacing.sm,
                        paddingVertical: 7,
                        opacity: pressed ? 0.65 : 1,
                      })}
                    >
                      <Artwork uri={playlist.artworkUrl} size={48} radius={8} />
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyStrong" numberOfLines={1}>
                          {playlist.name}
                        </Text>
                        <Text variant="small">
                          {playlist.trackCount > 0 ? `${playlist.trackCount} songs` : 'Playlist'} ·{' '}
                          {sourceForPlaylist(playlist)}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
                    </Pressable>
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

      <Modal
        visible={filtersVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setFiltersVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' }}>
          <Pressable style={{ flex: 1 }} onPress={() => setFiltersVisible(false)} />
          <View
            style={{
              backgroundColor: colors.background,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: spacing.lg,
              paddingBottom: spacing.xxl,
              gap: spacing.sm,
            }}
          >
            <Text variant="headline">Search filters</Text>
            <Text variant="caption" style={{ color: colors.textSecondary }}>
              Combine with free text, e.g. “after dark artist:mr kitty”.
            </Text>
            {FILTER_FIELDS.map((field) => (
              <View key={field.key} style={{ gap: 4 }}>
                <Text variant="caption" style={{ color: colors.textSecondary }}>
                  {field.label}
                </Text>
                <TextInput
                  value={filterDraft[field.key]}
                  onChangeText={(value) =>
                    setFilterDraft((previous) => ({ ...previous, [field.key]: value }))
                  }
                  placeholder={field.placeholder}
                  placeholderTextColor={colors.textMuted}
                  keyboardType={field.numeric ? 'number-pad' : 'default'}
                  autoCapitalize={field.key === 'isrc' ? 'characters' : 'none'}
                  autoCorrect={false}
                  style={{
                    backgroundColor: colors.card,
                    borderRadius: radii.md,
                    borderWidth: 1,
                    borderColor: colors.borderSoft,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    color: colors.text,
                    fontSize: 15,
                  }}
                />
              </View>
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
        </View>
      </Modal>
    </View>
  );
}
