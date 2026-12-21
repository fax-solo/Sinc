/**
 * Field-aware search queries.
 *
 * Supports `artist:`, `album:`, `year:` and `isrc:` with optional quotes:
 * `artist:"daft punk" around the world year:2001`. Unknown fields stay in the
 * free text so a normal query is never mangled.
 */
import { normalizeText, type CanonicalTrack } from '@sinc/shared';

export interface ParsedSearchQuery {
  /** Free text with field tokens removed. */
  text: string;
  artist?: string;
  album?: string;
  year?: number;
  isrc?: string;
}

const FIELD_TOKEN = /^(artist|album|year|isrc):(.+)$/i;
// Keeps `field:"quoted value"` together, and plain quoted phrases too.
const TOKEN = /(?:\w+:)?("[^"]*")|\S+/g;

function unquote(value: string): string {
  return value.replace(/^"|"$/g, '').trim();
}

export function parseSearchQuery(input: string): ParsedSearchQuery {
  const tokens = input.match(TOKEN) ?? [];
  const free: string[] = [];
  const parsed: ParsedSearchQuery = { text: '' };

  for (const token of tokens) {
    const match = FIELD_TOKEN.exec(token);
    if (!match) {
      free.push(token);
      continue;
    }
    const value = unquote(match[2]);
    if (!value) {
      free.push(token);
      continue;
    }
    switch (match[1].toLowerCase()) {
      case 'artist':
        parsed.artist = value;
        break;
      case 'album':
        parsed.album = value;
        break;
      case 'year': {
        const year = Number.parseInt(value, 10);
        if (Number.isFinite(year)) parsed.year = year;
        else free.push(token);
        break;
      }
      case 'isrc':
        parsed.isrc = value.toUpperCase();
        break;
      default:
        free.push(token);
    }
  }

  parsed.text = free.map(unquote).join(' ').trim();
  return parsed;
}

export function hasSearchFilters(query: ParsedSearchQuery): boolean {
  return Boolean(query.artist || query.album || query.year || query.isrc);
}

/** Text sent to providers: free text, or the filter values when there is none. */
export function providerQueryFor(query: ParsedSearchQuery): string {
  if (query.text) return query.text;
  return [query.artist, query.album, query.year ? String(query.year) : undefined]
    .filter(Boolean)
    .join(' ')
    .trim();
}

/** Rebuilds the input string from a parsed query (used by filter chips). */
export function serializeSearchQuery(query: ParsedSearchQuery): string {
  const parts: string[] = [];
  if (query.text) parts.push(query.text);
  if (query.artist) parts.push(`artist:"${query.artist}"`);
  if (query.album) parts.push(`album:"${query.album}"`);
  if (query.year) parts.push(`year:${query.year}`);
  if (query.isrc) parts.push(`isrc:${query.isrc}`);
  return parts.join(' ');
}

function textMatches(value: string | undefined, wanted: string): boolean {
  if (!value) return false;
  const a = normalizeText(value);
  const b = normalizeText(wanted);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function yearOfTrack(track: CanonicalTrack): number | undefined {
  if (track.album?.year) return track.album.year;
  const raw = track.album?.releaseDate ?? track.releaseDate;
  if (!raw) return undefined;
  const year = Number.parseInt(raw.slice(0, 4), 10);
  return Number.isFinite(year) ? year : undefined;
}

export function matchesTrackFilters(track: CanonicalTrack, query: ParsedSearchQuery): boolean {
  if (query.artist && !track.artists.some((artist) => textMatches(artist.name, query.artist!))) {
    return false;
  }
  if (query.album && !textMatches(track.album?.title, query.album)) return false;
  if (query.year && yearOfTrack(track) !== query.year) return false;
  if (query.isrc && (track.isrc ?? '').toUpperCase() !== query.isrc) return false;
  return true;
}

export function matchesArtistFilters(artist: { name?: string }, query: ParsedSearchQuery): boolean {
  if (query.artist && !textMatches(artist.name, query.artist)) return false;
  return true;
}

export function matchesAlbumFilters(
  album: {
    title?: string;
    artist?: { name?: string };
    year?: number;
    releaseDate?: string;
  },
  query: ParsedSearchQuery
): boolean {
  if (query.artist && !textMatches(album.artist?.name, query.artist)) return false;
  if (query.album && !textMatches(album.title, query.album)) return false;
  if (query.year) {
    const year =
      album.year ??
      (album.releaseDate ? Number.parseInt(album.releaseDate.slice(0, 4), 10) : undefined);
    if (year !== query.year) return false;
  }
  return true;
}

export function matchesPlaylistFilters(
  playlist: { name?: string; owner?: { name?: string } },
  query: ParsedSearchQuery
): boolean {
  if (query.artist && !textMatches(playlist.owner?.name, query.artist)) return false;
  if (query.album && !textMatches(playlist.name, query.album)) return false;
  return true;
}
