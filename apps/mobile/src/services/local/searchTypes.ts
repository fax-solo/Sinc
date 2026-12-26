import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
  ProviderOutcomeStatus,
  SearchConfidence,
  SearchIntent,
} from '@sinc/shared';

/** Per-provider status shown to the UI (never collapsed into "no results"). */
export interface ProviderStatusSummary {
  status: ProviderOutcomeStatus;
  error?: string;
  fromCache?: boolean;
}

export interface SearchPageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  /** True when at least one provider returned a full page for this category. */
  hasMore: boolean;
}

export interface SearchResults {
  tracks?: {
    data: Array<{
      track: CanonicalTrack;
      score: number;
      confidence?: SearchConfidence;
      matchReasons?: string[];
      /** Relevance before popularity/provider tie-breaks, for diagnostics. */
      baseScore?: number;
      /** Pool-relative popularity in [0,1]; 0.5 is neutral. */
      popularity?: number;
      /** The supported correction applied to this row, if any. */
      correction?: string;
    }>;
    meta: SearchPageMeta;
  };
  artists?: {
    data: CanonicalArtist[];
    meta: SearchPageMeta;
  };
  albums?: {
    data: CanonicalAlbum[];
    meta: SearchPageMeta;
  };
  playlists?: {
    data: CanonicalPlaylist[];
    meta: SearchPageMeta;
  };
  providers?: Record<string, ProviderStatusSummary>;
  /** Set when typo correction changed the query used for ranking. */
  correction?: { original: string; corrected: string };
  /** Query intent inferred by the planner (artist, track, mixed...). */
  intent?: SearchIntent;
  /**
   * Cross-entity Top Result, normalized across categories. The UI must not
   * invent a different winner from raw category scores.
   */
  topResult?: {
    type: 'track' | 'artist' | 'album' | 'playlist';
    id: string;
    title: string;
    subtitle?: string;
    confidence: number;
  };
  /** Providers are still answering; the final result follows. */
  interim?: boolean;
  /** At least one provider succeeded and at least one failed. */
  partial?: boolean;
  /** Every provider failed: the UI must show an error, not an empty state. */
  allProvidersFailed?: boolean;
  /**
   * No candidate cleared the relevance bar; the rows shown are the closest
   * approximations (or empty). The UI should say so instead of pretending.
   */
  lowConfidence?: boolean;
}

export type SearchType = 'all' | 'tracks' | 'artists' | 'albums' | 'playlists';
