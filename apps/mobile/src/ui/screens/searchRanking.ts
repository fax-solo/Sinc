/**
 * One ranking pipeline for the Top Result card and the track sections.
 *
 * The previous flow split the Top Result from raw remote rows, then ranked the
 * combined local+remote list separately, so the card and the list could
 * disagree. This combines first, personalizes once, then splits.
 */
import { rankPersonalizedTracks, type CanonicalTrack, type ScoredTrack } from '@sinc/shared';
import { splitTopResult } from './searchLocal';

export type SearchTrackSignals = Parameters<typeof rankPersonalizedTracks>[2];

export interface RankedSearchTracks {
  rows: ScoredTrack[];
  top: ScoredTrack | null;
  rest: ScoredTrack[];
}

export function rankSearchTracks(
  tracks: CanonicalTrack[],
  query: string,
  signals: SearchTrackSignals,
  splitTop: boolean
): RankedSearchTracks {
  const rows: ScoredTrack[] = query
    ? rankPersonalizedTracks(query, tracks, signals)
    : tracks.map((track) => ({
        track,
        score: 0,
        confidence: 'low' as const,
        matchReasons: [],
      }));
  if (!splitTop) return { rows, top: null, rest: rows };
  const { top, rest } = splitTopResult(rows);
  return { rows, top, rest };
}
