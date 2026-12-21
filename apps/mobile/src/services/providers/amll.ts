/**
 * AMLL TTML DB provider - word-level TTML lyrics from the free, CC0 community
 * database (https://github.com/amll-dev/amll-ttml-db).
 *
 * The repository is addressed by exact platform id, so no fuzzy search is
 * involved: a track's Spotify or Apple Music id maps straight to a file. A miss
 * (404) costs one request and is negative-cached by the lyrics store.
 */
import type { CanonicalTrack, LyricLine, TrackLyrics } from '@sinc/shared';
import { providerFetchText } from './http';
import { parseTtmlDocument } from '../lyrics/importLyrics';

const BASE_URL = 'https://raw.githubusercontent.com/amll-dev/amll-ttml-db/refs/heads/main';
export const AMLL_TIMEOUT_MS = 6_000;
export const AMLL_SOURCE_URL = 'https://github.com/amll-dev/amll-ttml-db';

export interface AmllLookup {
  folder: 'am-lyrics' | 'spotify-lyrics';
  id: string;
}

/** Exact platform ids in preference order (Spotify first: it is release-specific). */
export function amllLookupIds(track: CanonicalTrack): AmllLookup[] {
  const lookups: AmllLookup[] = [];
  const spotify = track.providerIds['spotify'];
  if (spotify) lookups.push({ folder: 'spotify-lyrics', id: spotify });
  const apple =
    track.providerIds['itunes'] ??
    track.providerIds['appleMusic'] ??
    track.providerIds['apple_music'];
  if (apple) lookups.push({ folder: 'am-lyrics', id: apple });
  return lookups;
}

export function amllUrl(lookup: AmllLookup): string {
  return `${BASE_URL}/${lookup.folder}/${encodeURIComponent(lookup.id)}.ttml`;
}

/**
 * Rejects files whose duration is wildly off the track: a reused id or a
 * different master must not hijack the lyrics. Deliberately loose because TTML
 * often stops before the outro.
 */
export function durationPlausible(track: CanonicalTrack, lines: LyricLine[]): boolean {
  if (track.durationMs <= 0 || lines.length === 0) return true;
  const last = lines[lines.length - 1];
  if (!last) return true;
  const endMs = last.endMs ?? last.timeMs;
  if (endMs <= 0) return true;
  if (endMs > track.durationMs + 45_000) return false;
  return endMs >= track.durationMs * 0.35;
}

/** Resolves word-level TTML for a track, or null when the database has none. */
export async function fetchAmllLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  for (const lookup of amllLookupIds(track)) {
    let ttml: string;
    try {
      ttml = await providerFetchText(amllUrl(lookup), undefined, AMLL_TIMEOUT_MS);
    } catch {
      // 404 or a transport failure: try the other id, then give up quietly.
      continue;
    }
    const document = parseTtmlDocument(ttml);
    if (document.lines.length === 0) continue;
    if (!durationPlausible(track, document.lines)) continue;
    return {
      trackId: track.id,
      provider: 'amll-ttml-db',
      synced: true,
      lines: document.lines,
      ...(document.language ? { language: document.language } : {}),
      attribution: { provider: 'AMLL TTML DB', sourceUrl: AMLL_SOURCE_URL },
      license: 'CC0-1.0 (community contributions; upstream sources may differ)',
      confidence: 0.9,
    };
  }
  return null;
}
