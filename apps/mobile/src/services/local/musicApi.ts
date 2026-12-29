/**
 * The local music API. Replaces the server HTTP client with direct provider
 * access: iTunes + Deezer for the catalog, LRCLIB for lyrics, the on-device
 * yt-dlp module for streaming/download sources, and an Internet Archive /
 * Jamendo / FMA chain for keyless downloads. Play/mix history and "Made for
 * you" sections are computed on-device from the library store.
 *
 * Screens keep importing from `../../api/music`, which re-exports this module.
 */
import type {
  ArtistDetail,
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
  TrackLyrics,
} from '@sinc/shared';
import { config } from '../../app/config';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { deezer, isDeezerId, stripDeezerPrefix } from '../../services/providers/deezer';
import { audius } from '../../services/providers/audius';
import { itunes, stripItunesPrefix } from '../../services/providers/itunes';
import { artistHubService, type ArtistDetailOptions } from './artistHubService';
import { lrclib } from '../../services/providers/lrclib';
import {
  findArchiveSource,
  findFmaSource,
  findJamendoSource,
} from '../../services/providers/download-source';
import {
  markDirectFailed,
  resolvePlaybackSource,
  resolveSpeculatively,
} from '../../services/providers/playbackSource';
import { resolveStream } from '../../services/providers/yt';
import {
  isYtMusicId,
  stripYtMusicPrefix,
  ytmusicPlaylists,
} from '../../services/providers/ytmusicPlaylists';
import { blacklistedTrackIds, computeArtistAffinity, hasUsefulAffinity } from './affinity';
import { usePersonalizationStore } from './personalizationStore';
import { searchCatalog } from './searchEngine';
import { searchTaste } from './searchTaste';
import type { SearchResults, SearchType } from './searchTypes';

export type {
  SearchResults,
  SearchPageMeta,
  SearchType,
  ProviderStatusSummary,
} from './searchTypes';

export interface PlaybackSource {
  uri: string;
  headers?: Record<string, string>;
  mimeType?: string;
  quality: 'low' | 'medium' | 'high' | 'lossless';
  provider: string;
  expiresIn?: number;
  /** Only a short preview: shown as one, and never remembered as the song. */
  preview?: boolean;
  /** The YouTube upload behind this address. */
  videoId?: string;
}

export interface HomeFeed {
  popularTracks: CanonicalTrack[];
  newAlbums: CanonicalAlbum[];
  topPlaylists: CanonicalPlaylist[];
  topArtists: CanonicalArtist[];
  starterMixes: DailyMix[];
}

export type MixKind = 'daily' | 'favorites' | 'discovery' | 'artist' | 'mood' | 'weekly';

export interface DailyMix {
  id: string;
  name: string;
  kind: MixKind;
  genre: string;
  description?: string;
  artworkUrl?: string;
  trackCount: number;
  tracks: CanonicalTrack[];
}

export type HomeSection =
  | { kind: 'quick-access'; title: string; playlists: CanonicalPlaylist[] }
  | { kind: 'recently-played'; title: string; tracks: CanonicalTrack[] }
  | { kind: 'mixes'; title: string; mixes: DailyMix[] }
  | { kind: 'tracks'; title: string; explanation?: string; tracks: CanonicalTrack[] }
  | { kind: 'albums'; title: string; explanation?: string; albums: CanonicalAlbum[] }
  | { kind: 'artists'; title: string; explanation?: string; artists: CanonicalArtist[] }
  | { kind: 'playlists'; title: string; explanation?: string; playlists: CanonicalPlaylist[] };

export interface PersonalizedHomeFeed {
  sections: HomeSection[];
  personalized: boolean;
}

export interface LibrarySignals {
  playCounts: Array<{ trackId: string; count: number; lastPlayedAt: number }>;
  artistPlayCounts: Array<{ name: string; count: number }>;
  skipCounts: Array<{ trackId: string; count: number }>;
  completedCounts: Array<{ trackId: string; count: number }>;
  thumbs: Array<{ targetId: string; value: 'up' | 'down' }>;
  hiddenTrackIds: string[];
  hiddenArtistNames: string[];
  discoveryPreference: number;
}

export interface LibraryPayload {
  playlists: Array<{
    id: string;
    name: string;
    artworkUrl?: string;
    trackCount: number;
    updatedAt: number;
  }>;
  recentlyPlayedPlaylistIds: string[];
  downloadedTracks: CanonicalTrack[];
  followedArtists: CanonicalArtist[];
  followedAlbums: CanonicalAlbum[];
  signals?: LibrarySignals;
}

/** --- daily mix building (deterministic; see mixSelection.ts) --------------- */

/**
 * Cold-start mixes rotate through MOOD_POOL with a day-seeded rotation, so a
 * brand-new user (no listening history) still gets fresh variety instead of
 * the same four hardcoded moods every single day. Selection itself is
 * seeded, so the mixes are stable within the day and change tomorrow.
 */
export interface StarterMixExclusions {
  /** Tracks the listener hid or thumbs-downed. */
  trackIds?: ReadonlySet<string>;
  /** Lower-cased artist names the listener hid. */
  artistNames?: ReadonlySet<string>;
}

export * from './homeRecommendations';
import {
  buildLocalEvidence,
  buildPersonalizedSections,
  dedupeSections,
  getHomeFeedLocal,
  MAX_SECTIONS,
} from './homeRecommendations';
import { lookupSharedPlaylist, SHARED_PREFIX } from '../online/sharedLookup';
function localSearchVocabulary(): string[] {
  const library = useLibraryStore.getState();
  const downloads = useDownloadsStore.getState().downloads;
  const vocabulary: string[] = [];
  for (const track of [...library.favoriteTracks, ...library.recentlyPlayed]) {
    vocabulary.push(track.title, ...track.artists.map((artist) => artist.name));
    if (track.album?.title) vocabulary.push(track.album.title);
  }
  for (const record of downloads) {
    if (!record.track) continue;
    vocabulary.push(record.track.title, ...record.track.artists.map((artist) => artist.name));
  }
  for (const artist of library.followedArtists) vocabulary.push(artist.name);
  for (const album of library.followedAlbums) {
    vocabulary.push(album.title);
    if (album.artist?.name) vocabulary.push(album.artist.name);
  }
  for (const playlist of library.playlists) vocabulary.push(playlist.name);
  return vocabulary;
}

/** --- the local musicApi object -------------------------------------------- */

export const musicApi = {
  async getHomeFeed(): Promise<HomeFeed> {
    return getHomeFeedLocal();
  },

  async getPersonalizedHomeFeed(library: LibraryPayload): Promise<PersonalizedHomeFeed> {
    const isPersonalizationEnabled = usePersonalizationStore.getState().enabled;
    if (!isPersonalizationEnabled) {
      return { sections: [], personalized: false };
    }
    const signals = library.signals;
    const local = buildLocalEvidence(Date.now());
    const affinity = computeArtistAffinity(signals, {
      trackArtists: local.trackArtists,
      familiarArtistNames: local.familiarArtistNames,
      favoriteArtistNames: local.favoriteArtistNames,
      downloadedArtistNames: local.downloadedArtistNames,
      seedArtistNames: local.seedArtistNames,
      knownTracks: local.knownTracks,
      recentEvents: local.recentEvents,
      // Top of Recently played approximates the current session; the full
      // list is history, not fresh evidence.
      recentTracks: local.recentTracks.slice(0, 20),
      nowMs: local.nowMs,
    });
    const discovery = Math.min(1, Math.max(0, signals?.discoveryPreference ?? 0.5));
    let sections = await buildPersonalizedSections(affinity, signals, local, discovery);
    // Last-resort zero-network fallback: still show something sensible, while
    // honoring hides/thumbs-down so controls work even when providers fail.
    if (sections.length === 0 && local.favoriteTracks.length > 0) {
      const blocked = blacklistedTrackIds(signals);
      const hiddenLower = new Set(
        (signals?.hiddenArtistNames ?? []).map((name) => name.toLowerCase())
      );
      const fallbackTracks = local.favoriteTracks
        .filter((track) => {
          if (blocked.has(track.id)) return false;
          const lead = track.artists[0]?.name ?? '';
          return lead.length > 0 && !hiddenLower.has(lead.toLowerCase());
        })
        .slice(0, 12);
      if (fallbackTracks.length > 0) {
        sections.push({
          kind: 'tracks',
          title: 'Jump back in',
          tracks: fallbackTracks,
        });
      }
    }
    sections = sections.slice(0, MAX_SECTIONS);
    return { sections: dedupeSections(sections), personalized: hasUsefulAffinity(affinity) };
  },

  async search(
    query: string,
    type: SearchType = 'all',
    signal?: AbortSignal,
    options?: {
      page?: number;
      limit?: number;
      mode?: 'live' | 'full';
      onPartial?: (results: SearchResults) => void;
      onInterim?: (rank: () => SearchResults | null) => void;
    }
  ): Promise<SearchResults> {
    return searchCatalog(query, type, signal, {
      ...options,
      // Library/downloads/follows power "did you mean" corrections; the
      // engine reads it lazily and only when a correction is considered.
      vocabulary: localSearchVocabulary,
      taste: searchTaste(),
    });
  },

  async getTrack(id: string): Promise<{ track: CanonicalTrack; sources: PlaybackSource[] }> {
    const track = await lookupTrack(id);
    if (!track) throw new Error(`Track not found: ${id}`);
    return { track, sources: [] };
  },

  async resolvePlayback(id: string): Promise<PlaybackSource> {
    const track = await lookupTrack(id);
    if (!track) throw new Error(`Track not found: ${id}`);
    return musicApi.resolvePlaybackForTrack(track);
  },

  async getAlbum(id: string): Promise<{ album: CanonicalAlbum; tracks: CanonicalTrack[] }> {
    const result = isDeezerId(id)
      ? await deezer.lookupAlbum(stripDeezerPrefix(id))
      : await itunes.lookupAlbum(stripItunesPrefix(id));
    if (!result) throw new Error(`Album not found: ${id}`);
    return result;
  },

  async getArtist(
    id: string
  ): Promise<{ artist: CanonicalArtist; albums: CanonicalAlbum[]; topTracks: CanonicalTrack[] }> {
    const result = isDeezerId(id)
      ? await deezer.lookupArtist(stripDeezerPrefix(id))
      : await itunes.lookupArtist(stripItunesPrefix(id));
    if (!result) throw new Error(`Artist not found: ${id}`);
    return result;
  },

  async getArtistDetail(
    id: string,
    fallbackName?: string,
    options?: ArtistDetailOptions
  ): Promise<ArtistDetail> {
    return artistHubService.getArtistDetail(id, fallbackName, options);
  },

  /** Cached artist profile for instant first paint; never hits the network. */
  peekArtistDetail(id: string): ArtistDetail | null {
    return artistHubService.peekArtistDetail(id);
  },

  async getPlaylist(
    id: string
  ): Promise<{ playlist: CanonicalPlaylist; tracks: CanonicalTrack[] }> {
    if (isDeezerId(id)) {
      const result = await deezer.lookupPlaylist(stripDeezerPrefix(id));
      if (!result) throw new Error(`Playlist not found: ${id}`);
      return result;
    }
    if (isYtMusicId(id)) return ytmusicPlaylists.lookup(stripYtMusicPrefix(id));
    if (id.startsWith('audius:')) {
      const result = await audius.lookupPlaylist(id.slice('audius:'.length));
      if (!result) throw new Error(`Playlist not found: ${id}`);
      return result;
    }
    if (id.startsWith(SHARED_PREFIX)) return lookupSharedPlaylist(id);
    // iTunes has no playlist entity; albums are never relabeled as playlists.
    if (id.startsWith('itunes:')) {
      throw new Error('iTunes does not provide playlists');
    }
    throw new Error(`Playlist not found: ${id}`);
  },

  async getLyrics(id: string, track: CanonicalTrack): Promise<TrackLyrics> {
    return lrclib.getLyrics(id, track);
  },

  /** Resolves a stream for a track we already hold (avoids a lookup hop). */
  async resolvePlaybackForTrack(
    track: CanonicalTrack,
    signal?: AbortSignal,
    options?: {
      /** Quick lookup only, for a song that may never be played. */
      speculative?: boolean;
      /** A quick lookup for this song that is taking its time. */
      underway?: Promise<PlaybackSource | null>;
    }
  ): Promise<PlaybackSource> {
    const directUrl =
      typeof track.providerIds.soundcloud === 'string' && track.providerIds.soundcloud.length > 0
        ? track.providerIds.soundcloud
        : typeof track.providerIds.youtube === 'string' && track.providerIds.youtube.length > 0
          ? track.providerIds.youtube
          : null;
    if (options?.speculative) {
      if (directUrl) throw new Error('Only the tool can open this song');
      return resolveSpeculatively(track, signal);
    }
    if (directUrl) return resolveStream(directUrl, signal);
    return resolvePlaybackSource(track, signal, options?.underway);
  },

  /** The player could not play the quick lookup's address: use the tool next. */
  rejectQuickSource(trackId: string): void {
    markDirectFailed(trackId);
  },

  /** Direct download sources, in server chain order. */
  async findDownloadSource(
    track: CanonicalTrack
  ): Promise<{ url: string; provider: string; mimeType: string } | null> {
    const archive = await findArchiveSource(track);
    if (archive) return archive;
    if (config.jamendoClientId) {
      const jamendo = await findJamendoSource(track, config.jamendoClientId);
      if (jamendo) return jamendo;
    }
    if (config.fmaApiKey) {
      const fma = await findFmaSource(track, config.fmaApiKey);
      if (fma) return fma;
    }
    return null;
  },
};

/** --- lookup helpers ---------------------------------------------------------- */

async function lookupTrack(id: string): Promise<CanonicalTrack | null> {
  if (isDeezerId(id)) return deezer.lookupTrack(stripDeezerPrefix(id));
  if (id.startsWith('itunes:')) {
    return itunes.lookupTrack(id.slice(7)).catch(() => null);
  }
  return null;
}

export * from './spotifyImport';
