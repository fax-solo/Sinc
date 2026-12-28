/**
 * What Spotify shows everybody on an artist's public page: exact monthly
 * listeners and followers, play counts, the artist's own words and links.
 * No account and no private endpoint; a change of the page only means that
 * these numbers go missing.
 */
import { decodeBase64Text } from '../../utils/base64';
import { providerFetchText } from './http';

const TIMEOUT_MS = 12_000;

export interface PlayedSong {
  title: string;
  playCount: number;
}

export interface SpotifyArtist {
  id: string;
  name: string;
  url: string;
  monthlyListeners?: number;
  followers?: number;
  biography?: string;
  /** Pages the artist lists there, such as Instagram. */
  links: { name: string; url: string }[];
  topSongs: PlayedSong[];
  /** Titles of songs and releases, to tell artists of the same name apart. */
  titles: string[];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** The words of a small piece of HTML. */
export function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) => {
      if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? whole;
      const hex = /^#x/i.test(name);
      const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Reads "121.5M", "93M plays" or "39,346,221,342 views". */
export function countIn(text: string | undefined): number | undefined {
  const match = /(\d[\d.,]*)\s*([KMB]?)(?![\w])/i.exec(text ?? '');
  if (!match) return undefined;
  const scale = { K: 1e3, M: 1e6, B: 1e9 }[match[2].toUpperCase()] ?? 1;
  const value = Number(match[1].replace(/,/g, '')) * scale;
  return Number.isFinite(value) ? Math.round(value) : undefined;
}

const count = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && value ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : undefined;
};

interface NamedList {
  items?: { name?: string; releases?: { items?: { name?: string }[] } }[];
}

interface PageArtist {
  __typename?: string;
  uri?: string;
  profile?: {
    name?: string;
    biography?: { text?: string };
    externalLinks?: { items?: { name?: string; url?: string }[] };
  };
  stats?: { monthlyListeners?: unknown; followers?: unknown };
  discography?: {
    latest?: { name?: string };
    popularReleasesAlbums?: NamedList;
    albums?: NamedList;
    singles?: NamedList;
    topTracks?: { items?: { track?: { name?: string; playcount?: unknown } }[] };
  };
}

function artistOf(html: string, id: string): PageArtist | undefined {
  const state = /<script\b[^>]*\bid="initialState"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!state) return undefined;
  try {
    const page = JSON.parse(decodeBase64Text(state)) as {
      entities?: { items?: Record<string, PageArtist> };
    };
    return page.entities?.items?.[`spotify:artist:${id}`];
  } catch {
    return undefined;
  }
}

const metaOf = (html: string, property: string): string =>
  plainText(new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(html)?.[1] ?? '');

export function parseSpotifyArtist(html: string, id: string): SpotifyArtist | null {
  const artist = artistOf(html, id);
  const name = artist?.profile?.name ?? metaOf(html, 'og:title');
  if (!name) return null;
  // The preview for messengers has the rounded number even without the rest.
  const preview = /([\d.,]+[KMB]?) monthly listeners/i.exec(metaOf(html, 'og:description'))?.[1];
  const discography = artist?.discography;
  const songs = (discography?.topTracks?.items ?? []).flatMap(({ track }) =>
    track?.name ? [{ title: track.name, playCount: count(track.playcount) }] : []
  );
  const releases = [
    discography?.popularReleasesAlbums,
    discography?.albums,
    discography?.singles,
  ].flatMap((list) =>
    (list?.items ?? []).flatMap((item) => [
      item.name,
      ...(item.releases?.items ?? []).map((release) => release.name),
    ])
  );
  return {
    id,
    name,
    url: `https://open.spotify.com/artist/${id}`,
    monthlyListeners: count(artist?.stats?.monthlyListeners) ?? countIn(preview),
    followers: count(artist?.stats?.followers),
    biography: plainText(artist?.profile?.biography?.text ?? '') || undefined,
    links: (artist?.profile?.externalLinks?.items ?? []).flatMap((link) =>
      link.name && /^https:\/\//.test(link.url ?? '') ? [{ name: link.name, url: link.url! }] : []
    ),
    topSongs: songs.flatMap(({ title, playCount }) => (playCount ? [{ title, playCount }] : [])),
    titles: [
      ...songs.map((song) => song.title),
      ...[discography?.latest?.name, ...releases].filter((title): title is string =>
        Boolean(title)
      ),
    ],
  };
}

export async function lookupSpotifyArtist(
  id: string,
  signal?: AbortSignal
): Promise<SpotifyArtist | null> {
  if (!/^[A-Za-z0-9]{22}$/.test(id)) return null;
  const html = await providerFetchText(
    `https://open.spotify.com/artist/${id}`,
    { headers: { Accept: 'text/html' }, signal },
    TIMEOUT_MS
  );
  return parseSpotifyArtist(html, id);
}
