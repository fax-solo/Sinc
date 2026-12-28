import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { CanonicalAlbum, CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { listeningJournal } from '../history/listeningJournal';
import { albumsOf, artistsOf, playlistsOf, tracksOf } from './libraryItems';
import { notePlaylistDeleted } from '../online/deletedPlaylists';

export interface LocalPlaylist {
  id: string;
  name: string;
  description?: string;
  /** Explicit user-selected cover. Falls back to the first track artwork. */
  coverArtworkUrl?: string;
  tracks: CanonicalTrack[];
  createdAt: number;
  updatedAt: number;
  /** Set while a link to it exists. */
  share?: PlaylistShare;
}

export interface PlaylistShare {
  id: string;
  /** Lets this listener change or remove the link. */
  key: string;
}

export interface PlayStat {
  count: number;
  completedCount: number;
  lastPlayedAt: number;
}

interface LibraryState {
  favoriteTracks: CanonicalTrack[];
  recentlyPlayed: CanonicalTrack[];
  followedArtists: CanonicalArtist[];
  followedAlbums: CanonicalAlbum[];
  playlists: LocalPlaylist[];
  recentlyPlayedPlaylistIds: string[];

  /** On-device listening signals (the ranking inputs for the server engine). */
  playStats: Record<string, PlayStat>;
  skipStats: Record<string, number>;
  artistPlayStats: Record<string, number>;
  thumbsUp: Record<string, number>;
  thumbsDown: Record<string, number>;
  hiddenTrackIds: string[];
  hiddenArtistNames: string[];
  /** 0 = stay familiar, 1 = always new. */
  discoveryPreference: number;

  favoriteIds: ReadonlySet<string>;
  followedArtistIds: ReadonlySet<string>;
  followedAlbumIds: ReadonlySet<string>;

  isFavorite: (trackId: string) => boolean;
  toggleFavorite: (track: CanonicalTrack) => void;
  recordPlayed: (track: CanonicalTrack) => void;
  removeFromHistory: (trackId: string) => void;
  clearHistory: () => void;
  isFollowedArtist: (artistId: string) => boolean;
  toggleFollowArtist: (artist: CanonicalArtist) => void;
  isFollowedAlbum: (albumId: string) => boolean;
  toggleFollowAlbum: (album: CanonicalAlbum) => void;
  addPlaylist: (name: string, tracks?: CanonicalTrack[], description?: string) => string;
  updatePlaylist: (
    id: string,
    patch: { name?: string; description?: string; coverArtworkUrl?: string }
  ) => void;
  renamePlaylist: (id: string, name: string) => void;
  duplicatePlaylist: (id: string) => string | null;
  setPlaylistCover: (id: string, artworkUrl?: string) => void;
  setPlaylistShare: (id: string, share?: PlaylistShare) => void;
  reorderPlaylistTracks: (id: string, fromIndex: number, toIndex: number) => boolean;
  deletePlaylist: (id: string) => void;
  addToPlaylist: (id: string, track: CanonicalTrack) => void;
  addTracksToPlaylist: (id: string, tracks: CanonicalTrack[]) => number;
  removeFromPlaylist: (id: string, trackId: string) => void;
  recordPlaylistPlayed: (id: string) => void;

  recordPlayStarted: (track: CanonicalTrack) => void;
  recordPlayCompleted: (track: CanonicalTrack) => void;
  recordSkip: (track: CanonicalTrack) => void;
  getThumb: (targetId: string) => 'up' | 'down' | undefined;
  setThumb: (targetId: string, value: 'up' | 'down' | 'none') => void;
  hideTrack: (trackId: string) => void;
  hideArtist: (name: string) => void;
  unhideTrack: (trackId: string) => void;
  unhideArtist: (name: string) => void;
  /** Clears thumbs and hidden items, not listening history. */
  clearRecommendationFeedback: () => void;
  clearListeningStats: () => void;
  setDiscoveryPreference: (value: number) => void;
}

const MAX_RECENT = 100;
const MAX_RECENT_PLAYLISTS = 5;
const MAX_PLAY_STATS = 500;
const MAX_HIDDEN_TRACKS = 200;
const MAX_HIDDEN_ARTISTS = 50;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function prependUnique<T extends { id: string }>(items: T[], item: T, max: number): T[] {
  return [item, ...items.filter((i) => i.id !== item.id)].slice(0, max);
}

function idsOf<T extends { id: string }>(items: T[]): Set<string> {
  return new Set(items.map((i) => i.id));
}

function prunePlayStats(stats: Record<string, PlayStat>): Record<string, PlayStat> {
  const kept = Object.entries(stats)
    .sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt)
    .slice(0, MAX_PLAY_STATS);
  return Object.fromEntries(kept);
}

function addCapped(list: string[], value: string, cap: number): string[] {
  return list.includes(value) ? list : [...list, value].slice(-cap);
}

function emptyState(): Pick<
  LibraryState,
  | 'favoriteTracks'
  | 'recentlyPlayed'
  | 'followedArtists'
  | 'followedAlbums'
  | 'playlists'
  | 'recentlyPlayedPlaylistIds'
  | 'favoriteIds'
  | 'followedArtistIds'
  | 'followedAlbumIds'
  | 'playStats'
  | 'skipStats'
  | 'artistPlayStats'
  | 'thumbsUp'
  | 'thumbsDown'
  | 'hiddenTrackIds'
  | 'hiddenArtistNames'
  | 'discoveryPreference'
> {
  return {
    favoriteTracks: [],
    recentlyPlayed: [],
    followedArtists: [],
    followedAlbums: [],
    playlists: [],
    recentlyPlayedPlaylistIds: [],
    favoriteIds: new Set<string>(),
    followedArtistIds: new Set<string>(),
    followedAlbumIds: new Set<string>(),
    playStats: {},
    skipStats: {},
    artistPlayStats: {},
    thumbsUp: {},
    thumbsDown: {},
    hiddenTrackIds: [],
    hiddenArtistNames: [],
    discoveryPreference: 0.5,
  };
}

function rebuildLookupSets(
  state: Pick<LibraryState, 'favoriteTracks' | 'followedArtists' | 'followedAlbums'>
): Pick<LibraryState, 'favoriteIds' | 'followedArtistIds' | 'followedAlbumIds'> {
  return {
    favoriteIds: idsOf(state.favoriteTracks),
    followedArtistIds: idsOf(state.followedArtists),
    followedAlbumIds: idsOf(state.followedAlbums),
  };
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
      ...emptyState(),

      isFavorite: (trackId) => get().favoriteIds.has(trackId),

      toggleFavorite: (track) => {
        const { favoriteTracks } = get();
        const has = favoriteTracks.some((t) => t.id === track.id);
        const next = has
          ? favoriteTracks.filter((t) => t.id !== track.id)
          : [track, ...favoriteTracks];
        set({ favoriteTracks: next, favoriteIds: idsOf(next) });
        try {
          const now = Date.now();
          listeningJournal.append({
            id: `pref_${now}_${Math.random().toString(36).slice(2, 8)}`,
            sessionId: `pref_${now}`,
            trackId: track.id,
            trackTitle: track.title,
            artistId: track.artists[0]?.id,
            artistName: track.artists[0]?.name ?? 'Unknown Artist',
            albumId: track.album?.id,
            albumTitle: track.album?.title,
            genres: track.artists[0]?.genres,
            eventType: has ? 'track_unliked' : 'track_liked',
            timestamp: now,
            positionMs: 0,
            playbackDurationMs: 0,
            trackDurationMs: track.durationMs || 0,
            completionRatio: 0,
            idempotencyId: `pref_${has ? 'unliked' : 'liked'}_${track.id}_${now}`,
          });
        } catch {
          // Journal persistence is best-effort
        }
      },

      recordPlayed: (track) => {
        set({ recentlyPlayed: prependUnique(get().recentlyPlayed, track, MAX_RECENT) });
      },

      removeFromHistory: (trackId) =>
        set({ recentlyPlayed: get().recentlyPlayed.filter((track) => track.id !== trackId) }),

      clearHistory: () => set({ recentlyPlayed: [] }),

      isFollowedArtist: (artistId) => get().followedArtistIds.has(artistId),

      toggleFollowArtist: (artist) => {
        const { followedArtists } = get();
        const artistName = artist.name.trim().toLowerCase();
        // Provider ids can differ for the same artist (Deezer vs iTunes vs
        // Audius); a name match prevents duplicate follow rows and makes the
        // button state consistent across navigation paths.
        const has = followedArtists.some(
          (a) => a.id === artist.id || a.name.trim().toLowerCase() === artistName
        );
        const next = has
          ? followedArtists.filter(
              (a) => a.id !== artist.id && a.name.trim().toLowerCase() !== artistName
            )
          : [artist, ...followedArtists];
        set({ followedArtists: next, followedArtistIds: idsOf(next) });
        try {
          const now = Date.now();
          listeningJournal.append({
            id: `pref_${now}_${Math.random().toString(36).slice(2, 8)}`,
            sessionId: `pref_${now}`,
            trackId: `art-${artist.id}`,
            artistId: artist.id,
            artistName: artist.name,
            genres: artist.genres,
            eventType: has ? 'artist_unfollowed' : 'artist_followed',
            timestamp: now,
            positionMs: 0,
            playbackDurationMs: 0,
            trackDurationMs: 0,
            completionRatio: 0,
            idempotencyId: `pref_${has ? 'unfollowed' : 'followed'}_${artist.id}_${now}`,
          });
        } catch {
          // Journal persistence is best-effort
        }
      },

      isFollowedAlbum: (albumId) => get().followedAlbumIds.has(albumId),

      toggleFollowAlbum: (album) => {
        const { followedAlbums } = get();
        const has = followedAlbums.some((a) => a.id === album.id);
        const next = has
          ? followedAlbums.filter((a) => a.id !== album.id)
          : [album, ...followedAlbums];
        set({ followedAlbums: next, followedAlbumIds: idsOf(next) });
        try {
          const now = Date.now();
          listeningJournal.append({
            id: `pref_${now}_${Math.random().toString(36).slice(2, 8)}`,
            sessionId: `pref_${now}`,
            trackId: `alb-${album.id}`,
            albumId: album.id,
            albumTitle: album.title,
            artistId: album.artist?.id,
            artistName: album.artist?.name ?? 'Unknown Artist',
            eventType: has ? 'album_unsaved' : 'album_saved',
            timestamp: now,
            positionMs: 0,
            playbackDurationMs: 0,
            trackDurationMs: 0,
            completionRatio: 0,
            idempotencyId: `pref_${has ? 'unsaved' : 'saved'}_${album.id}_${now}`,
          });
        } catch {
          // Journal persistence is best-effort
        }
      },

      addPlaylist: (name, tracks = [], description) => {
        const now = Date.now();
        const id = `playlist-${now}-${Math.random().toString(36).slice(2, 8)}`;
        set({
          playlists: [
            ...get().playlists,
            {
              id,
              name: name.trim() || 'New playlist',
              description: description?.trim() || undefined,
              tracks,
              createdAt: now,
              updatedAt: now,
            },
          ],
        });
        try {
          listeningJournal.append({
            id: `pref_${now}_${Math.random().toString(36).slice(2, 8)}`,
            sessionId: `pref_${now}`,
            trackId: `pl-${id}`,
            trackTitle: name.trim() || 'New playlist',
            artistName: 'You',
            eventType: 'playlist_saved',
            timestamp: now,
            positionMs: 0,
            playbackDurationMs: 0,
            trackDurationMs: 0,
            completionRatio: 0,
            idempotencyId: `pref_saved_playlist_${id}_${now}`,
          });
        } catch {
          // Journal persistence is best-effort
        }
        return id;
      },

      updatePlaylist: (id, patch) => {
        set({
          playlists: get().playlists.map((p) => {
            if (p.id !== id) return p;
            const nextName = patch.name === undefined ? p.name : patch.name.trim() || p.name;
            return {
              ...p,
              name: nextName,
              description:
                patch.description === undefined
                  ? p.description
                  : patch.description.trim() || undefined,
              coverArtworkUrl:
                patch.coverArtworkUrl === undefined ? p.coverArtworkUrl : patch.coverArtworkUrl,
              updatedAt: Date.now(),
            };
          }),
        });
      },

      renamePlaylist: (id, name) => {
        set({
          playlists: get().playlists.map((p) =>
            p.id === id ? { ...p, name: name.trim() || p.name, updatedAt: Date.now() } : p
          ),
        });
      },

      duplicatePlaylist: (id) => {
        const source = get().playlists.find((p) => p.id === id);
        if (!source) return null;
        const now = Date.now();
        const nextId = `playlist-${now}-${Math.random().toString(36).slice(2, 8)}`;
        set({
          playlists: [
            ...get().playlists,
            {
              ...source,
              share: undefined,
              id: nextId,
              name: `${source.name} copy`,
              tracks: [...source.tracks],
              createdAt: now,
              updatedAt: now,
            },
          ],
        });
        return nextId;
      },

      setPlaylistCover: (id, artworkUrl) => {
        set({
          playlists: get().playlists.map((p) =>
            p.id === id
              ? { ...p, coverArtworkUrl: artworkUrl || undefined, updatedAt: Date.now() }
              : p
          ),
        });
      },

      reorderPlaylistTracks: (id, fromIndex, toIndex) => {
        const playlist = get().playlists.find((p) => p.id === id);
        if (!playlist) return false;
        if (
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= playlist.tracks.length ||
          toIndex >= playlist.tracks.length ||
          fromIndex === toIndex
        ) {
          return false;
        }
        const tracks = [...playlist.tracks];
        const [moved] = tracks.splice(fromIndex, 1);
        if (!moved) return false;
        tracks.splice(toIndex, 0, moved);
        set({
          playlists: get().playlists.map((p) =>
            p.id === id ? { ...p, tracks, updatedAt: Date.now() } : p
          ),
        });
        return true;
      },

      setPlaylistShare: (id, share) => {
        set({ playlists: get().playlists.map((p) => (p.id === id ? { ...p, share } : p)) });
      },

      deletePlaylist: (id) => {
        notePlaylistDeleted(id);
        set({
          playlists: get().playlists.filter((p) => p.id !== id),
          recentlyPlayedPlaylistIds: get().recentlyPlayedPlaylistIds.filter((pid) => pid !== id),
        });
      },

      addToPlaylist: (id, track) => {
        set({
          playlists: get().playlists.map((p) =>
            p.id === id && !p.tracks.some((t) => t.id === track.id)
              ? { ...p, tracks: [...p.tracks, track], updatedAt: Date.now() }
              : p
          ),
        });
      },

      addTracksToPlaylist: (id, tracks) => {
        const playlist = get().playlists.find((p) => p.id === id);
        if (!playlist) return 0;
        const seen = new Set(playlist.tracks.map((t) => t.id));
        const additions = tracks.filter((t) => {
          if (seen.has(t.id)) return false;
          seen.add(t.id);
          return true;
        });
        if (additions.length === 0) return 0;
        set({
          playlists: get().playlists.map((p) =>
            p.id === id ? { ...p, tracks: [...p.tracks, ...additions], updatedAt: Date.now() } : p
          ),
        });
        return additions.length;
      },

      removeFromPlaylist: (id, trackId) => {
        set({
          playlists: get().playlists.map((p) =>
            p.id === id
              ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId), updatedAt: Date.now() }
              : p
          ),
        });
      },

      recordPlaylistPlayed: (id) => {
        const ids = get().recentlyPlayedPlaylistIds;
        const next = [id, ...ids.filter((i) => i !== id)].slice(0, MAX_RECENT_PLAYLISTS);
        set({ recentlyPlayedPlaylistIds: next });
      },

      recordPlayStarted: (track) => {
        set((state) => {
          const prev = state.playStats[track.id] ?? {
            count: 0,
            completedCount: 0,
            lastPlayedAt: 0,
          };
          const playStats = prunePlayStats({
            ...state.playStats,
            [track.id]: {
              ...prev,
              count: prev.count + 1,
              lastPlayedAt: Date.now(),
            },
          });
          const artist = track.artists[0]?.name;
          const artistPlayStats = artist
            ? {
                ...state.artistPlayStats,
                [artist]: (state.artistPlayStats[artist] ?? 0) + 1,
              }
            : state.artistPlayStats;
          return { playStats, artistPlayStats };
        });
      },

      recordPlayCompleted: (track) => {
        set((state) => {
          const prev = state.playStats[track.id] ?? {
            count: 1,
            completedCount: 0,
            lastPlayedAt: Date.now(),
          };
          return {
            playStats: {
              ...state.playStats,
              [track.id]: { ...prev, completedCount: prev.completedCount + 1 },
            },
          };
        });
      },

      recordSkip: (track) => {
        set((state) => ({
          skipStats: {
            ...state.skipStats,
            [track.id]: (state.skipStats[track.id] ?? 0) + 1,
          },
        }));
      },

      getThumb: (targetId) =>
        get().thumbsUp[targetId] ? 'up' : get().thumbsDown[targetId] ? 'down' : undefined,

      setThumb: (targetId, value) => {
        set((state) => {
          const thumbsUp = { ...state.thumbsUp };
          const thumbsDown = { ...state.thumbsDown };
          delete thumbsUp[targetId];
          delete thumbsDown[targetId];
          if (value === 'up') thumbsUp[targetId] = Date.now();
          else if (value === 'down') thumbsDown[targetId] = Date.now();
          // An explicit "more like this" wipes the accumulated skip strikes so
          // the song can come back instead of staying blacklisted.
          let skipStats = state.skipStats;
          if (value === 'up' && skipStats[targetId] !== undefined) {
            skipStats = { ...skipStats };
            delete skipStats[targetId];
          }
          return { thumbsUp, thumbsDown, skipStats };
        });
      },

      hideTrack: (trackId) =>
        set((state) => ({
          hiddenTrackIds: addCapped(state.hiddenTrackIds, trackId, MAX_HIDDEN_TRACKS),
        })),

      hideArtist: (name) =>
        set((state) => ({
          hiddenArtistNames: addCapped(state.hiddenArtistNames, name, MAX_HIDDEN_ARTISTS),
        })),

      unhideTrack: (trackId) =>
        set((state) => {
          // Leaving a stale thumbs-down or skip count would keep the song
          // filtered even after the listener explicitly asks to see it again.
          const thumbsDown = { ...state.thumbsDown };
          delete thumbsDown[trackId];
          const skipStats = { ...state.skipStats };
          delete skipStats[trackId];
          return {
            hiddenTrackIds: state.hiddenTrackIds.filter((id) => id !== trackId),
            thumbsDown,
            skipStats,
          };
        }),

      unhideArtist: (name) =>
        set((state) => ({
          hiddenArtistNames: state.hiddenArtistNames.filter((n) => n !== name),
        })),

      clearRecommendationFeedback: () =>
        set({
          thumbsUp: {},
          thumbsDown: {},
          hiddenTrackIds: [],
          hiddenArtistNames: [],
        }),

      clearListeningStats: () =>
        set({
          playStats: {},
          skipStats: {},
          artistPlayStats: {},
        }),

      setDiscoveryPreference: (value) => set({ discoveryPreference: clamp(value, 0, 1) }),
    }),
    {
      name: STORAGE_KEYS.LIBRARY,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      version: 4,
      partialize: (state) => ({
        favoriteTracks: state.favoriteTracks,
        recentlyPlayed: state.recentlyPlayed,
        followedArtists: state.followedArtists,
        followedAlbums: state.followedAlbums,
        playlists: state.playlists,
        recentlyPlayedPlaylistIds: state.recentlyPlayedPlaylistIds,
        playStats: state.playStats,
        skipStats: state.skipStats,
        artistPlayStats: state.artistPlayStats,
        thumbsUp: state.thumbsUp,
        thumbsDown: state.thumbsDown,
        hiddenTrackIds: state.hiddenTrackIds,
        hiddenArtistNames: state.hiddenArtistNames,
        discoveryPreference: state.discoveryPreference,
      }),
      // One bad item would crash the app at every start.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<LibraryState>;
        return {
          ...current,
          ...saved,
          favoriteTracks: tracksOf(saved.favoriteTracks),
          recentlyPlayed: tracksOf(saved.recentlyPlayed),
          followedArtists: artistsOf(saved.followedArtists),
          followedAlbums: albumsOf(saved.followedAlbums),
          playlists: playlistsOf(saved.playlists),
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.favoriteIds = rebuildLookupSets(state).favoriteIds;
          state.followedArtistIds = rebuildLookupSets(state).followedArtistIds;
          state.followedAlbumIds = rebuildLookupSets(state).followedAlbumIds;
        }
      },
      migrate: (persisted) => {
        const state = persisted as Partial<LibraryState>;
        const oldPlaylists = (
          persisted as { playlists?: Array<LocalPlaylist & { trackIds?: string[] }> }
        ).playlists;
        const now = Date.now();
        return {
          ...emptyState(),
          ...state,
          playlists: (oldPlaylists ?? []).map((p) => ({
            ...p,
            tracks: Array.isArray(p.tracks) ? p.tracks : [],
            description: typeof p.description === 'string' ? p.description : undefined,
            coverArtworkUrl: typeof p.coverArtworkUrl === 'string' ? p.coverArtworkUrl : undefined,
            createdAt: typeof p.createdAt === 'number' ? p.createdAt : now,
            updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : now,
          })),
        };
      },
    }
  )
);
