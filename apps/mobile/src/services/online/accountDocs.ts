/**
 * What an account saves, as separate documents: one per playlist, plus likes,
 * follows, the profile with its settings, and the profile photo.
 *
 * Listening history and downloads stay on the phone.
 */
import type { CanonicalAlbum, CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import {
  ACCENT_COLORS,
  MAX_BADGE_LENGTH,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  useProfileStore,
  type UserProfileData,
} from '../../features/profile/profileStore';
import { useLibraryStore, type LocalPlaylist } from '../library/libraryStore';
import { withPersonalizationSyncSuppressed } from '../local/personalizationStore';
import { nativeBridge } from '../native';
import { hashText } from './hashText';
import type { SyncDocs } from './syncEngine';

const PLAYLIST = 'playlist:';
const AVATAR_SIZE = 512;

/** The server only takes simple ids; a playlist from an old backup may have another. */
export function playlistKey(id: string): string {
  return PLAYLIST + (/^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : `x${hashText(id)}`);
}

// ---- Smaller copies ---------------------------------------------------------

function webUrl(value: string | undefined): string | undefined {
  return value && /^https?:\/\//i.test(value) ? value : undefined;
}

function slimArtist({ id, name, artworkUrl, providerIds, genres }: CanonicalArtist) {
  return { id, name, artworkUrl: webUrl(artworkUrl), providerIds, genres };
}

function slimAlbum(album: CanonicalAlbum) {
  return { ...album, artist: slimArtist(album.artist), artworkUrl: webUrl(album.artworkUrl) };
}

function slimTrack(track: CanonicalTrack): CanonicalTrack {
  return {
    ...track,
    artists: track.artists.map(slimArtist),
    album: track.album ? slimAlbum(track.album) : undefined,
    artworkUrl: webUrl(track.artworkUrl),
    // Expires within a day, and is looked up again when needed.
    previewUrl: undefined,
    popularityScore: undefined,
    // Audius songs need theirs to play.
    providerMetadata: track.id.startsWith('audius:') ? track.providerMetadata : undefined,
  };
}

// ---- Reading saved documents ------------------------------------------------

type Json = Record<string, unknown>;

function parse(body: string): Json {
  const value: unknown = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Bad document');
  return value as Json;
}

function list<T>(value: unknown, valid: (item: Json) => boolean): T[] {
  return (Array.isArray(value) ? value : []).filter(
    (item): item is T => Boolean(item) && typeof item === 'object' && valid(item as Json)
  );
}

const isTrack = (item: Json) =>
  typeof item.id === 'string' && typeof item.title === 'string' && Array.isArray(item.artists);
const isArtist = (item: Json) => typeof item.id === 'string' && typeof item.name === 'string';
const isAlbum = (item: Json) =>
  typeof item.id === 'string' && typeof item.title === 'string' && Boolean(item.artist);

/** A song from an old library may lack its ids. Dropping it would delete it from the account. */
const tracksOf = (value: unknown) =>
  list<CanonicalTrack>(value, isTrack).map((track) =>
    track.providerIds ? track : { ...track, providerIds: {} }
  );

function playlistOf(body: string): LocalPlaylist | null {
  const raw = parse(body);
  if (typeof raw.id !== 'string' || typeof raw.name !== 'string') return null;
  return { ...(raw as unknown as LocalPlaylist), tracks: tracksOf(raw.tracks) };
}

/** Everything in `first`, then what only `second` has. */
export function union<T extends { id: string }>(first: T[], second: T[]): T[] {
  const ids = new Set(first.map((item) => item.id));
  return [...first, ...second.filter((item) => !ids.has(item.id))];
}

// ---- Profile ----------------------------------------------------------------

type ProfileDoc = Omit<
  UserProfileData,
  'username' | 'streakDays' | 'lastActiveDate' | 'downloadFolder'
>;

/** The username belongs to the account; the download folder belongs to the phone. */
function profileDoc(profile: UserProfileData): ProfileDoc {
  return {
    displayName: profile.displayName,
    bio: profile.bio,
    avatarId: profile.avatarId,
    customAvatarUri: webUrl(profile.customAvatarUri),
    badge: profile.badge,
    theme: profile.theme,
    accentColor: profile.accentColor,
    dynamicColor: profile.dynamicColor,
    reduceMotion: profile.reduceMotion,
    textSize: profile.textSize,
    downloadQuality: profile.downloadQuality,
    downloadOnWifiOnly: profile.downloadOnWifiOnly,
    autoDownload: profile.autoDownload,
    autoplaySimilar: profile.autoplaySimilar,
  };
}

function applyProfile(body: string): void {
  const raw = parse(body);
  const patch: Partial<UserProfileData> = {};
  const texts = {
    displayName: MAX_DISPLAY_NAME_LENGTH,
    bio: MAX_BIO_LENGTH,
    badge: MAX_BADGE_LENGTH,
  };
  for (const [field, max] of Object.entries(texts) as Array<[keyof typeof texts, number]>) {
    const value = raw[field];
    if (typeof value === 'string') patch[field] = value.slice(0, max);
  }
  if (typeof raw.avatarId === 'string') patch.avatarId = raw.avatarId;
  if (ACCENT_COLORS.some((item) => item.color === raw.accentColor)) {
    patch.accentColor = raw.accentColor as string;
  }
  const choices = {
    theme: ['dark', 'light', 'system'],
    textSize: ['small', 'normal', 'large'],
    downloadQuality: ['standard', 'high', 'lossless'],
  } as const;
  for (const [field, allowed] of Object.entries(choices)) {
    if ((allowed as readonly unknown[]).includes(raw[field])) {
      Object.assign(patch, { [field]: raw[field] });
    }
  }
  for (const field of [
    'dynamicColor',
    'reduceMotion',
    'downloadOnWifiOnly',
    'autoDownload',
    'autoplaySimilar',
  ] as const) {
    if (typeof raw[field] === 'boolean') patch[field] = raw[field];
  }
  // A photo stored on this phone is the avatar document's business.
  const current = useProfileStore.getState().customAvatarUri;
  const linked = typeof raw.customAvatarUri === 'string' ? webUrl(raw.customAvatarUri) : undefined;
  if (linked) patch.customAvatarUri = linked;
  else if (webUrl(current)) patch.customAvatarUri = undefined;
  useProfileStore.getState().updateProfile(patch);
}

// ---- Photo ------------------------------------------------------------------

let photo: { uri: string; body: string } | null = null;

async function readPhoto(): Promise<string | undefined> {
  const uri = useProfileStore.getState().customAvatarUri ?? '';
  if (!uri.startsWith('file:')) return JSON.stringify({ base64: '' });
  if (photo?.uri === uri) return photo.body;
  const base64 = await nativeBridge.backup.readAvatarThumbnail?.(AVATAR_SIZE);
  if (!base64) return undefined;
  photo = { uri, body: JSON.stringify({ base64 }) };
  return photo.body;
}

async function applyPhoto(body: string): Promise<void> {
  const { base64 } = parse(body);
  const { customAvatarUri, updateProfile } = useProfileStore.getState();
  if (typeof base64 === 'string' && base64) {
    const uri = await nativeBridge.backup.restoreCustomAvatar(base64);
    if (uri) updateProfile({ customAvatarUri: uri });
  } else if (customAvatarUri?.startsWith('file:')) {
    updateProfile({ customAvatarUri: undefined });
  }
}

// ---- The documents ----------------------------------------------------------

/** Keeps this phone's fuller copy of a song it already knows. */
function known(tracks: CanonicalTrack[]): CanonicalTrack[] {
  const { favoriteTracks, playlists } = useLibraryStore.getState();
  const byId = new Map(
    [...favoriteTracks, ...playlists.flatMap((item) => item.tracks)].map((track) => [
      track.id,
      track,
    ])
  );
  return tracks.map((track) => byId.get(track.id) ?? track);
}

function setLibrary(patch: Partial<ReturnType<typeof useLibraryStore.getState>>): void {
  // Not something the listener just did, so it teaches the recommendations nothing.
  withPersonalizationSyncSuppressed(() => useLibraryStore.setState(patch));
}

const idsOf = (items: Array<{ id: string }>) => new Set(items.map((item) => item.id));

let writes = 0;

/** True while a sync puts things in place, which is no change by the listener. */
export const isApplying = () => writes > 0;

async function applying(work: () => Promise<void>): Promise<void> {
  writes += 1;
  try {
    await work();
  } finally {
    writes -= 1;
  }
}

async function writeDoc(key: string, body: string): Promise<void> {
  if (key === 'profile') return applyProfile(body);
  if (key === 'avatar') return applyPhoto(body);
  if (key === 'likes') {
    const favoriteTracks = known(tracksOf(parse(body).tracks));
    return setLibrary({ favoriteTracks, favoriteIds: idsOf(favoriteTracks) });
  }
  if (key === 'follows') {
    const raw = parse(body);
    const followedArtists = list<CanonicalArtist>(raw.artists, isArtist);
    const followedAlbums = list<CanonicalAlbum>(raw.albums, isAlbum);
    return setLibrary({
      followedArtists,
      followedAlbums,
      followedArtistIds: idsOf(followedArtists),
      followedAlbumIds: idsOf(followedAlbums),
    });
  }
  const next = playlistOf(body);
  if (!next || playlistKey(next.id) !== key) return;
  next.tracks = known(next.tracks);
  const { playlists } = useLibraryStore.getState();
  setLibrary({
    playlists: playlists.some((item) => item.id === next.id)
      ? playlists.map((item) => (item.id === next.id ? next : item))
      : [...playlists, next],
  });
}

export const accountDocs: SyncDocs = {
  handles: (key) =>
    key !== 'avatar' ||
    (nativeBridge.backup.available() && Boolean(nativeBridge.backup.readAvatarThumbnail)),

  keys: () => [
    'profile',
    'avatar',
    'likes',
    'follows',
    ...useLibraryStore.getState().playlists.map((item) => playlistKey(item.id)),
  ],

  size: () => {
    const { favoriteTracks, followedArtists, followedAlbums, playlists } =
      useLibraryStore.getState();
    return (
      favoriteTracks.length +
      followedArtists.length +
      followedAlbums.length +
      playlists.reduce((sum, item) => sum + 1 + item.tracks.length, 0)
    );
  },

  read: async (key) => {
    const library = useLibraryStore.getState();
    if (key === 'profile') return JSON.stringify(profileDoc(useProfileStore.getState()));
    if (key === 'avatar') return readPhoto();
    if (key === 'likes') return JSON.stringify({ tracks: library.favoriteTracks.map(slimTrack) });
    if (key === 'follows') {
      return JSON.stringify({
        artists: library.followedArtists.map(slimArtist),
        albums: library.followedAlbums.map(slimAlbum),
      });
    }
    const playlist = library.playlists.find((item) => playlistKey(item.id) === key);
    return playlist && JSON.stringify({ ...playlist, tracks: playlist.tracks.map(slimTrack) });
  },

  write: (key, body) => applying(() => writeDoc(key, body)),
  remove: (key) =>
    applying(async () => {
      if (!key.startsWith(PLAYLIST)) return;
      const { playlists } = useLibraryStore.getState();
      setLibrary({ playlists: playlists.filter((item) => playlistKey(item.id) !== key) });
    }),

  merge: (key, local, remote, first) => {
    // A phone that just signed in takes over the account's look.
    if (key === 'profile') return first ? remote : local;
    if (key === 'avatar') return first && parse(remote).base64 ? remote : local;
    const mine = parse(local);
    const theirs = parse(remote);
    if (key === 'likes') {
      return JSON.stringify({ tracks: union(tracksOf(mine.tracks), tracksOf(theirs.tracks)) });
    }
    if (key === 'follows') {
      return JSON.stringify({
        artists: union(
          list<CanonicalArtist>(mine.artists, isArtist),
          list<CanonicalArtist>(theirs.artists, isArtist)
        ),
        albums: union(
          list<CanonicalAlbum>(mine.albums, isAlbum),
          list<CanonicalAlbum>(theirs.albums, isAlbum)
        ),
      });
    }
    const a = playlistOf(local);
    const b = playlistOf(remote);
    if (!a || !b) return a ? local : remote;
    const [newer, older] = a.updatedAt >= b.updatedAt ? [a, b] : [b, a];
    return JSON.stringify({ ...older, ...newer, tracks: union(newer.tracks, older.tracks) });
  },
};
