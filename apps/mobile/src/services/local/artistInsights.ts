/**
 * What Spotify, YouTube Music and Wikidata know about an artist, on top of the
 * catalog's page. Loaded separately, so that the page never waits for it.
 *
 * Two artists can share a name. A page found by name alone only counts when it
 * lists a song or release that the catalog has for this artist as well.
 */
import type { ArtistDetail, CanonicalTrack } from '@sinc/shared';
import { extractBaseStem, normalizeText } from '@sinc/shared';
import { storage } from '../../utils/storage';
import { MAX_NUMBERS, savePage } from './pageCache';
import {
  lookupSpotifyArtist,
  type PlayedSong,
  type SpotifyArtist,
} from '../providers/spotifyArtist';
import { lookupArtistFacts, type ArtistFacts } from '../providers/wikidata';
import { youtubeArtists, type YouTubeArtist } from '../providers/ytmusicArtist';

/** Monthly numbers move slowly. */
const TTL_MS = 12 * 60 * 60 * 1000;
/** One source did not answer: ask again soon. */
const INCOMPLETE_TTL_MS = 5 * 60 * 1000;
const PREFIX = 'hub:artist_insights_v1:';

export interface ArtistProfile {
  spotify?: SpotifyArtist;
  facts?: ArtistFacts;
}

interface Remembered<T> {
  at: number;
  value: T;
  complete: boolean;
}

interface Options {
  forceRefresh?: boolean;
}

const underway = new Map<string, Promise<Remembered<unknown>>>();

function recall<T>(key: string): Remembered<T> | null {
  const saved = storage.getObject<Remembered<T>>(PREFIX + key);
  if (!saved || typeof saved.at !== 'number') return null;
  const age = Date.now() - saved.at;
  return age >= 0 && age < (saved.complete ? TTL_MS : INCOMPLETE_TTL_MS) ? saved : null;
}

async function remembered<T>(
  key: string,
  options: Options | undefined,
  load: () => Promise<{ value: T; complete: boolean }>
): Promise<T> {
  const known = options?.forceRefresh ? null : recall<T>(key);
  if (known) return known.value;
  // Yesterday's numbers beat none, offline or when a source does not answer.
  const before = storage.getObject<Remembered<T>>(PREFIX + key);
  let pending = underway.get(key) as Promise<Remembered<T>> | undefined;
  if (!pending) {
    pending = load()
      .then((loaded) => {
        if (before && !loaded.complete) return before;
        const entry = { ...loaded, at: Date.now() };
        try {
          savePage(PREFIX, key, entry, MAX_NUMBERS);
        } catch {
          // A full disk only costs another request next time.
        }
        return entry;
      })
      .catch((error: unknown) => {
        if (before) return before;
        throw error;
      })
      .finally(() => underway.delete(key));
    underway.set(key, pending);
  }
  return (await pending).value;
}

/** "Starboy (feat. Daft Punk)" and "Starboy" are the same song here. */
const stem = (title: string): string => extractBaseStem(title) || normalizeText(title);

export function sharedTitles(ours: Iterable<string>, theirs: Iterable<string>): number {
  const known = new Set([...ours].map(stem).filter(Boolean));
  return new Set([...theirs].map(stem).filter((title) => known.has(title))).size;
}

export function titlesOf(detail: ArtistDetail): string[] {
  const { albums, singles, eps, compilations } = detail.discography;
  return [...detail.topTracks, ...albums, ...singles, ...eps, ...compilations].map(
    (item) => item.title
  );
}

const sameName = (a: string, b: string): boolean => normalizeText(a) === normalizeText(b);
const isLatin = (name: string): boolean => /[a-z]/i.test(name);

/** Whether a page found by its name belongs to the artist whose titles these are. */
export function isSamePerson(
  name: string,
  titles: string[],
  page: { name: string; titles: string[] }
): boolean {
  const shared = sharedTitles(titles, page.titles);
  if (sameName(name, page.name)) return shared > 0;
  // "عمرو دياب" and "Amr Diab" cannot be compared; their songs can.
  return isLatin(name) !== isLatin(page.name) && shared > 1;
}

const spotifyIdOf = (url: string | undefined): string | undefined =>
  /open\.spotify\.com\/artist\/([A-Za-z0-9]{22})/.exec(url ?? '')?.[1];

export const artistInsights = {
  /** Spotify's numbers and the facts of Wikidata. */
  profile(detail: ArtistDetail, options?: Options): Promise<ArtistProfile> {
    const { name, providerIds } = detail.artist;
    // MusicBrainz answers late and may know a page that Wikidata does not.
    const linkedId = spotifyIdOf(detail.externalLinks.spotify);
    return remembered(`profile:${detail.artist.id}:${linkedId ?? ''}`, options, async () => {
      const titles = titlesOf(detail);
      let complete = true;
      const people = await lookupArtistFacts(name, providerIds.deezer).catch((error: unknown) => {
        if (!linkedId) throw error;
        complete = false;
        return [];
      });
      const open = async (id: string): Promise<SpotifyArtist | null> => {
        try {
          return await lookupSpotifyArtist(id);
        } catch {
          complete = false;
          return null;
        }
      };

      const certain = people.find((person) => person.certain);
      if (certain) {
        const id = certain.spotifyId ?? linkedId;
        const spotify = id ? await open(id) : null;
        const trusted =
          spotify && (certain.spotifyId || isSamePerson(name, titles, spotify)) ? spotify : null;
        return { value: { facts: certain, ...(trusted ? { spotify: trusted } : {}) }, complete };
      }

      const tried = new Set<string>();
      for (const id of [linkedId, ...people.map((person) => person.spotifyId)]) {
        if (!id || tried.has(id)) continue;
        tried.add(id);
        const spotify = await open(id);
        if (!spotify || !isSamePerson(name, titles, spotify)) continue;
        const facts = people.find((person) => person.spotifyId === id);
        return { value: { spotify, ...(facts ? { facts } : {}) }, complete };
      }
      return { value: {}, complete };
    });
  },

  /** YouTube's numbers, videos and live performances. */
  youtube(detail: ArtistDetail, options?: Options): Promise<YouTubeArtist | null> {
    const { id, name } = detail.artist;
    return remembered(`youtube:${id}`, options, async () => {
      const titles = titlesOf(detail);
      const found = await youtubeArtists.search(name);
      const named = found.filter((candidate) => sameName(candidate.name, name)).slice(0, 2);
      const translated = found.slice(0, 1).filter((first) => isLatin(first.name) !== isLatin(name));
      for (const candidate of named.length > 0 ? named : translated) {
        const page = await youtubeArtists.lookup(candidate.channelId);
        if (page && isSamePerson(name, titles, page)) return { value: page, complete: true };
      }
      return { value: null, complete: true };
    });
  },

  /** Play counts of up to a hundred songs. A large answer, so only asked for when needed. */
  songPlays(youtube: YouTubeArtist): Promise<PlayedSong[]> {
    const { allSongs, channelId, topSongs } = youtube;
    if (!allSongs) return Promise.resolve(topSongs);
    return remembered(`plays:${channelId}`, undefined, async () => ({
      value: await youtubeArtists.songPlays(allSongs),
      complete: true,
    }));
  },
};

export interface SongPlays {
  count: number;
  source: 'Spotify' | 'YouTube Music';
}

/** How often each popular song was played. Spotify counts exactly, so it goes first. */
export function playsBySong(
  tracks: CanonicalTrack[],
  spotify: PlayedSong[] | undefined,
  youtube: PlayedSong[] | undefined
): Map<string, SongPlays> {
  const plays = new Map<string, SongPlays>();
  // Remixes keep their own count: only the names of guests are set aside.
  const exact = (title: string) =>
    normalizeText(title.replace(/[([]\s*(?:feat|ft|with)\b[^)\]]*[)\]]/gi, ' '));
  for (const [source, songs] of [
    ['YouTube Music', youtube ?? []],
    ['Spotify', spotify ?? []],
  ] as const) {
    const counts = new Map(songs.map((song) => [exact(song.title), song.playCount]));
    for (const track of tracks) {
      const count = counts.get(exact(track.title));
      if (count) plays.set(track.id, { count, source });
    }
  }
  return plays;
}
