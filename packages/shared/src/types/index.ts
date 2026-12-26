export interface CanonicalArtist {
  id: string;
  name: string;
  artworkUrl?: string;
  providerIds: Record<string, string>;
  genres: string[];
  popularityScore?: number;
  /**
   * Provider-attributed metrics (e.g. `deezerFans`, `audiusFollowers`).
   * Values from different providers are normalized separately and never
   * compared as raw counts.
   */
  providerMetadata?: Record<string, unknown>;
}

export interface CanonicalAlbum {
  id: string;
  title: string;
  artist: CanonicalArtist;
  artworkUrl?: string;
  releaseDate?: string;
  year?: number;
  trackCount: number;
  providerIds: Record<string, string>;
  type: 'album' | 'single' | 'compilation' | 'ep';
}

export interface CanonicalTrack {
  id: string;
  title: string;
  artists: CanonicalArtist[];
  album?: CanonicalAlbum;
  durationMs: number;
  trackNumber?: number;
  artworkUrl?: string;
  /**
   * Short, provider-hosted preview of the selected recording. Downloads
   * fingerprint this clip and require the finished file to contain the same
   * audio before it is saved.
   */
  previewUrl?: string;
  providerIds: Record<string, string>;
  releaseDate?: string;
  popularityScore?: number;
  explicit: boolean;
  isrc?: string;
  /**
   * Provider-specific metadata (availability flags, licence, permalink,
   * stream capability). Never used for identity or deduplication; provider
   * identifiers stay in `providerIds`.
   */
  providerMetadata?: Record<string, unknown>;
}

export interface CanonicalPlaylist {
  id: string;
  name: string;
  description?: string;
  artworkUrl?: string;
  owner: { id: string; name: string };
  isCollaborative: boolean;
  trackCount: number;
  /** Times it was opened, where the provider says so. */
  viewCount?: number;
  providerIds: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

/**
 * A provider-hosted music video. Deliberately a separate entity from
 * `CanonicalTrack`: video results are never merged into audio recordings or
 * treated as playable audio.
 */
export interface CanonicalVideo {
  id: string;
  provider: 'youtube';
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  thumbnailUrl?: string;
  publishedAt?: string;
}

export type UserRole = 'user' | 'admin';
export type UserStatus = 'active' | 'suspended';

export interface CanonicalUser {
  id: string;
  email: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  settings: UserSettings;
}

export interface UserSettings {
  theme: 'light' | 'dark' | 'system';
  playbackQuality: 'low' | 'medium' | 'high' | 'lossless';
  downloadQuality: 'low' | 'medium' | 'high' | 'lossless';
  downloadOverWifiOnly: boolean;
  autoDownloadFavorites: boolean;
  autoplay: boolean;
  shuffleDefault: boolean;
  repeatDefault: 'off' | 'one' | 'all';
  notifications: {
    downloads: boolean;
    recommendations: boolean;
    account: boolean;
  };
  biometricLock: boolean;
  analyticsEnabled: boolean;
  /** Optional profile presentation stored with the account settings. */
  bio?: string;
  badge?: string;
  avatarId?: string;
  accentColor?: string;
}

export interface PlaybackSource {
  uri: string;
  headers?: Record<string, string>;
  mimeType?: string;
  quality: 'low' | 'medium' | 'high' | 'lossless';
  provider: string;
}

export interface SearchResult {
  tracks: Array<{ track: CanonicalTrack; score: number }>;
  artists: CanonicalArtist[];
  albums: CanonicalAlbum[];
  playlists: CanonicalPlaylist[];
}

export interface SearchSuggestion {
  id: string;
  text: string;
  type: 'song' | 'artist' | 'album' | 'playlist';
  subtitle?: string;
  artworkUrl?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface QueueTrack {
  trackId: string;
  source: 'local' | 'remote' | 'cached';
  title?: string;
  artist?: string;
  artworkUrl?: string;
}

export interface LyricWord {
  /** Start time in milliseconds. */
  timeMs: number;
  /** End time in milliseconds when the source provides it. */
  endMs?: number;
  text: string;
  /** Speaker/agent id when the source marks multiple vocalists. */
  speaker?: string;
  /** Romanization of this word when the source provides it. */
  romanization?: string;
  /** True for harmony/background vocals when the source marks them. */
  background?: boolean;
}

export interface LyricLine {
  /** Start time in milliseconds (0 for unsynced lines). */
  timeMs: number;
  text: string;
  /** End time of the line when the source provides it. */
  endMs?: number;
  /**
   * Word/syllable timing when the source provides it (TTML, enhanced LRC).
   * Entries are timed units: a TTML span may be a syllable of a word.
   */
  words?: LyricWord[];
  /** Background vocal words, timed separately when the source provides it. */
  background?: LyricWord[];
  /** Translation of this line when the source provides one. */
  translation?: string;
  /** Romanization/transliteration of this line when the source provides one. */
  romanization?: string;
  /** Speaker/agent id for duet or multi-vocalist lyrics. */
  speaker?: string;
  /** True for an instrumental/interlude marker rather than sung text. */
  instrumental?: boolean;
}

/** Where a lyric document came from, for on-screen credit. */
export interface LyricsAttribution {
  /** Human-readable provider name, e.g. "Spicy Lyrics" or "Apple Music". */
  provider: string;
  /** Provider or repository link. */
  sourceUrl?: string;
  /** Raw source identifier from the provider (e.g. "spicy_lyrics"). */
  source?: string;
  /** Raw intermediary identifier when the provider reports one. */
  sourceVia?: string;
  uploader?: { name: string; url?: string };
  maker?: { name: string; url?: string };
}

export interface TrackLyrics {
  trackId: string;
  /** Provider that resolved the lyrics (e.g. "lrclib"), or "none". */
  provider: string;
  synced: boolean;
  language?: string | null;
  /** Synced lines, or [] when only plain text is available. */
  lines: LyricLine[];
  /** Full plain text for unsynced lyrics (may be multi-line). */
  plain?: string;
  /** Optional richer credit than the provider id alone. */
  attribution?: LyricsAttribution;
  /** License or terms note for the source, when known. */
  license?: string;
  /** Match confidence 0..1 when the provider can express it. */
  confidence?: number;
}

// ---------------------------------------------------------------------------
// Personalization & Music Intelligence System Types
// ---------------------------------------------------------------------------

export type ListeningEventType =
  | 'track_started'
  | 'playback_progress'
  | 'track_completed'
  | 'track_skipped'
  | 'track_replayed'
  | 'track_liked'
  | 'track_unliked'
  | 'artist_followed'
  | 'artist_unfollowed'
  | 'album_saved'
  | 'album_unsaved'
  | 'playlist_saved'
  | 'playlist_add'
  | 'playlist_remove'
  | 'album_played';

export interface ListeningEvent {
  id: string;
  userId?: string;
  sessionId?: string;
  trackId: string;
  trackTitle?: string;
  artistId?: string;
  artistName: string;
  albumId?: string;
  albumTitle?: string;
  genres?: string[];
  eventType: ListeningEventType;
  timestamp: number;
  positionMs?: number;
  playbackDurationMs: number;
  trackDurationMs: number;
  completionRatio: number;
  meaningfulPlayQualified?: boolean;
  playbackSource?: 'stream' | 'download' | 'local' | 'unknown' | string;
  idempotencyId?: string;
}

export type DiscoveryMode = 'familiar' | 'balanced' | 'exploration';

export interface TasteScore {
  id: string;
  name: string;
  score: number;
  shortTermScore: number;
  longTermScore: number;
  playCount: number;
  completionCount: number;
  skipCount: number;
  lastPlayedAt: number;
}

export interface MusicTasteProfile {
  topArtists: TasteScore[];
  topGenres: TasteScore[];
  topAlbums: TasteScore[];
  favoriteGenres: string[];
  favoriteArtists: string[];
  frequentlyPlayedTracks?: Array<{
    trackId: string;
    title: string;
    artistName: string;
    count: number;
  }>;
  recentlyPlayedTracks?: Array<{
    trackId: string;
    title: string;
    artistName: string;
    lastPlayedAt: number;
  }>;
  repeatedlyPlayedTracks?: Array<{
    trackId: string;
    title: string;
    artistName: string;
    count: number;
  }>;
  skippedTracks?: Array<{ trackId: string; title: string; artistName: string; count: number }>;
  discoveryMode: DiscoveryMode;
  discoveryPreference: number;
  personalizationEnabled: boolean;
  totalListeningTimeMs: number;
  totalQualifiedPlays?: number;
  totalCompletions?: number;
  totalSkips?: number;
  isEmpty?: boolean;
  lastUpdated: number;
}

export type ListeningTimeRange = '7d' | '30d' | '90d' | 'all';

export interface ListeningInsights {
  timeRange: ListeningTimeRange;
  totalMinutes: number;
  playCount: number;
  completionRate: number;
  topArtists: Array<{ name: string; minutes: number; playCount: number }>;
  topGenres: Array<{ name: string; minutes: number; playCount: number }>;
  topTracks: Array<{ trackId: string; title: string; artistName: string; playCount: number }>;
  recentlyDiscoveredArtists: Array<{ name: string; firstPlayedAt: number }>;
}

// ---------------------------------------------------------------------------
// Artist Hub, Music Discovery & Metadata Types
// ---------------------------------------------------------------------------

/**
 * A single artist statistic. `source` is mandatory: metrics from different
 * providers are never combined or relabeled (Deezer fans are not monthly
 * listeners, Last.fm listeners are not followers).
 */
export type ArtistMetricType =
  'followers' | 'fans' | 'monthly_listeners' | 'total_listeners' | 'play_count' | 'popularity';

export interface ArtistMetric {
  type: ArtistMetricType;
  value: number;
  /** Provider or system that reported the value ('deezer', 'lastfm', 'audius', 'sinc'). */
  source: string;
  /** Original provider artist id, preserved for traceability. */
  providerArtistId?: string;
  /** ISO timestamp of when the value was fetched. */
  fetchedAt: string;
  period?: 'monthly' | 'all_time';
  confidence?: 'verified' | 'provider_reported' | 'estimated';
}

export interface ArtistStatistics {
  /** Normalized, source-aware metrics. May be empty when nothing is known. */
  metrics: ArtistMetric[];
  /** @deprecated Legacy Deezer fan count; mirrored from `metrics` for old consumers. */
  deezerFans?: number;
  /** @deprecated Legacy Last.fm listener count; mirrored from `metrics`. */
  lastFmListeners?: number;
  /** @deprecated Legacy Last.fm scrobble count; mirrored from `metrics`. */
  lastFmPlayCount?: number;
  /** @deprecated Legacy Audius follower count; mirrored from `metrics`. */
  audiusFollowers?: number;
  albumCount?: number;
  trackCount?: number;
  releaseCount?: number;
  sourceProviders: string[];
}

/** Payload of the Sinc-native `GET /artists/:artistId/statistics` endpoint. */
export interface ArtistStatisticsResponse {
  artistId: string;
  metrics: ArtistMetric[];
  updatedAt: string;
}

/** Public, privacy-safe follower row (never includes email or history). */
export interface ArtistFollowerSummary {
  id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  followedAt: string;
}

export interface ArtistFollowState {
  artistId: string;
  following: boolean;
  followerCount: number;
}

export interface ExternalLinks {
  deezer?: string;
  spotify?: string;
  musicbrainz?: string;
  lastfm?: string;
  wikidata?: string;
  discogs?: string;
  homepage?: string;
}

export interface ArtistDiscography {
  albums: CanonicalAlbum[];
  singles: CanonicalAlbum[];
  eps: CanonicalAlbum[];
  compilations: CanonicalAlbum[];
}

export interface ArtistDetail {
  artist: CanonicalArtist;
  biography?: string;
  country?: string;
  lifeSpan?: { begin?: string; end?: string; ended?: boolean };
  isVerified?: boolean;
  statistics: ArtistStatistics;
  externalLinks: ExternalLinks;
  topTracks: CanonicalTrack[];
  discography: ArtistDiscography;
  relatedArtists: CanonicalArtist[];
  playlists: CanonicalPlaylist[];
}

export type SpotifyUrlType = 'track' | 'album' | 'artist' | 'playlist';

export interface SpotifyUrlInfo {
  type: SpotifyUrlType;
  id: string;
  url: string;
}
