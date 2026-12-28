/**
 * YouTube Music playlists: search and contents. Shares the request guard with
 * the stream lookup, so a refusal pauses both.
 */
import type { CanonicalPlaylist, CanonicalTrack } from '@sinc/shared';
import { askYouTubeMusic } from './ytmusic';

/** Search results limited to playlists made by listeners, with view counts. */
const LISTENER_PLAYLISTS = 'EgeKAQQoAEABagwQDhAKEAMQBBAJEAU=';
/** Search results limited to YouTube Music's own playlists. */
const EDITOR_PLAYLISTS = 'EgeKAQQoADgBagwQDhAKEAMQBBAJEAU=';
const EDITOR_NAME = 'YouTube Music';
/** YouTube sends 100 songs at a time. */
const MAX_PAGES = 5;
const ID_PREFIX = 'ytmusic:';

export interface TextRun {
  text?: string;
  navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
}

interface Row {
  playlistItemData?: { videoId?: string };
  navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
  thumbnail?: unknown;
  flexColumns?: {
    musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: TextRun[] } };
  }[];
  fixedColumns?: {
    musicResponsiveListItemFixedColumnRenderer?: { text?: { runs?: TextRun[] } };
  }[];
  badges?: { musicInlineBadgeRenderer?: { icon?: { iconType?: string } } }[];
}

/** Every value stored under a key, anywhere in a response, in reading order. */
export function valuesOf<T>(node: unknown, key: string, found: T[] = []): T[] {
  if (Array.isArray(node)) {
    for (const child of node) valuesOf(child, key, found);
  } else if (typeof node === 'object' && node !== null) {
    for (const [name, child] of Object.entries(node)) {
      if (name === key) found.push(child as T);
      else valuesOf(child, key, found);
    }
  }
  return found;
}

export const textOf = (runs: TextRun[] | undefined): string =>
  (runs ?? []).map((run) => run.text ?? '').join('');
const columnRuns = (row: Row, index: number): TextRun[] =>
  row.flexColumns?.[index]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];

/** A picture large enough for the player. */
function pictureOf(node: unknown): string | undefined {
  const sizes = valuesOf<{ url?: string; width?: number }[]>(node, 'thumbnails')[0] ?? [];
  const url = (sizes.find((size) => (size.width ?? 0) >= 400) ?? sizes[sizes.length - 1])?.url;
  // Songs come with a thumbnail only; the size is part of the address.
  return url?.replace(/=w\d+-h\d+/, '=w544-h544');
}

/** Reads "8.6M views" or "1,204 views". */
function parseCount(text: string, unit: 'views' | 'songs' | 'tracks'): number | undefined {
  const match = new RegExp(`([\\d.,]+)\\s*([KMB]?)\\s+${unit.slice(0, -1)}s?\\b`, 'i').exec(text);
  if (!match) return undefined;
  const scale = { K: 1e3, M: 1e6, B: 1e9 }[match[2].toUpperCase()] ?? 1;
  const value = Number(match[1].replace(/,/g, '')) * scale;
  return Number.isFinite(value) ? Math.round(value) : undefined;
}

function playlistOf(
  id: string,
  name: string,
  owner: string,
  details: string,
  artworkUrl: string | undefined
): CanonicalPlaylist {
  const viewCount = parseCount(details, 'views');
  return {
    id: `${ID_PREFIX}${id}`,
    name,
    artworkUrl,
    owner: { id: `${ID_PREFIX}${owner}`, name: owner },
    isCollaborative: false,
    trackCount: parseCount(details, 'songs') ?? parseCount(details, 'tracks') ?? 0,
    ...(viewCount !== undefined ? { viewCount } : {}),
    providerIds: { ytmusic: id },
    createdAt: '',
    updatedAt: '',
  };
}

export function parsePlaylists(response: unknown): CanonicalPlaylist[] {
  const playlists: CanonicalPlaylist[] = [];
  for (const row of valuesOf<Row>(response, 'musicResponsiveListItemRenderer')) {
    // "VL" marks a playlist; podcasts and albums use other prefixes.
    const id = /^VL(.+)$/.exec(row.navigationEndpoint?.browseEndpoint?.browseId ?? '')?.[1];
    const name = textOf(columnRuns(row, 0)).trim();
    if (!id || !name) continue;
    const details = textOf(columnRuns(row, 1));
    const owner = details.split(' • ')[0]?.trim() || EDITOR_NAME;
    playlists.push(playlistOf(id, name, owner, details, pictureOf(row.thumbnail)));
  }
  return playlists;
}

/** "Not Like Us (Official Music Video)" is the song "Not Like Us". */
export function songTitle(title: string): string {
  const clean = title
    .replace(
      /\s*[([](?:the\s+)?(?:official\s+)?(?:(?:music|lyrics?|hd|4k)\s+)?(?:video|audio|visuali[sz]er)(?:\s+(?:hd|4k))?[)\]]/gi,
      ''
    )
    .trim();
  return clean || title;
}

export function parsePlaylistTracks(response: unknown): CanonicalTrack[] {
  const tracks: CanonicalTrack[] = [];
  for (const row of valuesOf<Row>(response, 'musicResponsiveListItemRenderer')) {
    // Removed and blocked videos stay listed without an id.
    const videoId = row.playlistItemData?.videoId;
    const title = songTitle(textOf(columnRuns(row, 0)).trim());
    if (!videoId || !title) continue;
    const credits = columnRuns(row, 1);
    const linked = credits.filter((run) => run.navigationEndpoint?.browseEndpoint?.browseId);
    const names = (linked.length > 0 ? linked.map((run) => run.text ?? '') : [textOf(credits)])
      .map((name) => name.trim())
      .filter(Boolean);
    const artists = (names.length > 0 ? names : ['Unknown Artist']).map((name) => ({
      id: `${ID_PREFIX}${name}`,
      name,
      providerIds: {},
      genres: [],
    }));
    const length = textOf(
      row.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs
    );
    const seconds = /^\d+(?::\d{2}){1,2}$/.test(length)
      ? length.split(':').reduce((total, part) => total * 60 + Number(part), 0)
      : 0;
    const artworkUrl = pictureOf(row.thumbnail);
    const album = textOf(columnRuns(row, 2)).trim();
    tracks.push({
      id: `${ID_PREFIX}${videoId}`,
      title,
      artists,
      ...(album
        ? {
            album: {
              id: `${ID_PREFIX}${album}`,
              title: album,
              artist: artists[0],
              artworkUrl,
              trackCount: 0,
              providerIds: {},
              type: 'album' as const,
            },
          }
        : {}),
      durationMs: seconds * 1000,
      artworkUrl,
      providerIds: { ytmusic: videoId },
      explicit: (row.badges ?? []).some(
        (badge) => badge.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
      ),
    });
  }
  return tracks;
}

interface PageHeader {
  title?: { runs?: TextRun[] };
  facepile?: { avatarStackViewModel?: { text?: { content?: string } } };
  secondSubtitle?: { runs?: TextRun[] };
  description?: unknown;
  thumbnail?: unknown;
}

function nextPageToken(response: unknown): string | undefined {
  // Only the song list's own token: others load related playlists.
  const items = valuesOf<unknown>(response, 'continuationItemRenderer');
  return valuesOf<{ token?: string }>(items, 'continuationCommand')[0]?.token;
}

export const ytmusicPlaylists = {
  /** Playlists by listeners, the ones with view counts. */
  async search(query: string): Promise<CanonicalPlaylist[]> {
    return parsePlaylists(await askYouTubeMusic('search', { query, params: LISTENER_PLAYLISTS }));
  },

  /** YouTube Music's own playlists, which rarely repeat the words searched for. */
  async searchOfficial(query: string): Promise<CanonicalPlaylist[]> {
    return parsePlaylists(await askYouTubeMusic('search', { query, params: EDITOR_PLAYLISTS }));
  },

  async lookup(id: string): Promise<{ playlist: CanonicalPlaylist; tracks: CanonicalTrack[] }> {
    let page = await askYouTubeMusic('browse', { browseId: `VL${id}` });
    const visitor = page.responseContext?.visitorData;
    const header = valuesOf<PageHeader>(page, 'musicResponsiveHeaderRenderer')[0] ?? {};
    const tracks = parsePlaylistTracks(page);
    for (let count = 1; count < MAX_PAGES; count += 1) {
      const continuation = nextPageToken(page);
      if (!continuation) break;
      try {
        page = await askYouTubeMusic('browse', { continuation }, { visitor });
      } catch {
        break; // The songs already read are still a usable playlist.
      }
      tracks.push(...parsePlaylistTracks(page));
    }
    // A song listed twice would give two rows the same key.
    const unique = [...new Map(tracks.map((track) => [track.id, track])).values()];
    const playlist = playlistOf(
      id,
      textOf(header.title?.runs) || 'Playlist',
      header.facepile?.avatarStackViewModel?.text?.content?.trim() || EDITOR_NAME,
      textOf(header.secondSubtitle?.runs),
      pictureOf(header.thumbnail) ?? unique[0]?.artworkUrl
    );
    return { playlist: { ...playlist, trackCount: unique.length }, tracks: unique };
  },
};

export function isYtMusicId(id: string): boolean {
  return id.startsWith(ID_PREFIX);
}

export function stripYtMusicPrefix(id: string): string {
  return id.slice(ID_PREFIX.length);
}
