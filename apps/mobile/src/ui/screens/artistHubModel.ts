/**
 * Pure presentation helpers for the Artist Hub screen.
 *
 * Kept free of React Native imports so the rules that matter (metric labels,
 * honest source attribution, discography sorting, biography expansion) are
 * unit-testable in Node.
 */
import type {
  ArtistDetail,
  ArtistDiscography,
  ArtistMetric,
  ArtistMetricType,
  ArtistStatistics,
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalTrack,
} from '@sinc/shared';
import { formatCompactNumber, normalizeText } from '@sinc/shared';

export type DiscographyTab = 'all' | 'albums' | 'singles' | 'compilations';
export type DiscographySort = 'newest' | 'oldest' | 'az';

export interface ArtistStatTile {
  key: string;
  label: string;
  sourceLabel: string;
  value: string;
  accessibilityLabel: string;
}

const METRIC_TYPE_LABELS: Record<ArtistMetricType, string> = {
  followers: 'Followers',
  fans: 'Fans',
  monthly_listeners: 'Monthly listeners',
  total_listeners: 'Listeners',
  play_count: 'Scrobbles',
  popularity: 'Popularity',
};

const SOURCE_LABELS: Record<string, string> = {
  deezer: 'Deezer',
  lastfm: 'Last.fm',
  audius: 'Audius',
  sinc: 'Sinc',
  itunes: 'iTunes',
  musicbrainz: 'MusicBrainz',
};

/** Priority: Sinc-native metrics first, then provider audience metrics. */
const METRIC_PRIORITY: Record<ArtistMetricType, number> = {
  monthly_listeners: 0,
  followers: 1,
  fans: 2,
  total_listeners: 3,
  play_count: 4,
  popularity: 5,
};

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source.toLowerCase()] ?? source;
}

export function metricLabel(metric: Pick<ArtistMetric, 'type' | 'source'>): string {
  const base = METRIC_TYPE_LABELS[metric.type];
  return `${base} · ${sourceLabel(metric.source)}`;
}

/**
 * Builds the visible statistic tiles from real, source-aware metrics only.
 * Missing metrics produce no tile; a provider metric is never relabeled as a
 * different provider's or as monthly listeners.
 */
export function buildStatTiles(statistics: ArtistStatistics | undefined): ArtistStatTile[] {
  const metrics = statistics?.metrics ?? [];
  const seen = new Set<string>();
  return [...metrics]
    .filter((metric) => Number.isFinite(metric.value) && metric.value >= 0 && metric.source)
    .sort((a, b) => {
      const byType = METRIC_PRIORITY[a.type] - METRIC_PRIORITY[b.type];
      if (byType !== 0) return byType;
      return a.source.localeCompare(b.source);
    })
    .flatMap((metric) => {
      const key = `${metric.type}:${metric.source}:${metric.period ?? ''}`;
      if (seen.has(key)) return [];
      seen.add(key);
      const value = formatCompactNumber(metric.value);
      if (!value) return [];
      const label = METRIC_TYPE_LABELS[metric.type];
      const provider = sourceLabel(metric.source);
      return [
        {
          key,
          label,
          sourceLabel: provider,
          value,
          accessibilityLabel: `${label} from ${provider}: ${metric.value.toLocaleString()}`,
        },
      ];
    });
}

export function hasAudienceMetrics(statistics: ArtistStatistics | undefined): boolean {
  return (statistics?.metrics ?? []).length > 0;
}

export function releaseCount(detail: ArtistDetail | undefined): number {
  if (!detail) return 0;
  if (detail.statistics.albumCount && detail.statistics.albumCount > 0) {
    return detail.statistics.albumCount;
  }
  const d = detail.discography;
  return d.albums.length + d.singles.length + d.eps.length + d.compilations.length;
}

/** Hero meta line: country, genres and release count, omitting unknowns. */
export function heroMetaParts(detail: ArtistDetail): string[] {
  const parts: string[] = [];
  if (detail.country) parts.push(detail.country);
  const releases = releaseCount(detail);
  if (releases > 0) parts.push(`${releases} release${releases === 1 ? '' : 's'}`);
  return parts;
}

export function isLongBiography(text: string | undefined, threshold = 220): boolean {
  return typeof text === 'string' && text.trim().length > threshold;
}

const ALBUM_TYPE_LABELS: Record<CanonicalAlbum['type'], string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  compilation: 'Compilation',
};

export function albumTypeLabel(type: CanonicalAlbum['type']): string {
  return ALBUM_TYPE_LABELS[type] ?? 'Release';
}

/** Year shown on a release card; never invents one when the date is unknown. */
export function albumYear(album: CanonicalAlbum): string | undefined {
  if (album.releaseDate) {
    const match = /^(\d{4})/.exec(album.releaseDate);
    if (match) return match[1];
  }
  if (typeof album.year === 'number' && album.year > 0) return String(album.year);
  return undefined;
}

export function albumSubtitle(album: CanonicalAlbum): string {
  const year = albumYear(album);
  const type = albumTypeLabel(album.type);
  return year ? `${type} · ${year}` : type;
}

function releaseTimestamp(album: CanonicalAlbum): number {
  if (album.releaseDate) {
    const normalized =
      album.releaseDate.length === 4 ? `${album.releaseDate}-01-01` : album.releaseDate;
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof album.year === 'number' && album.year > 0) {
    return Date.UTC(album.year, 0, 1);
  }
  return 0;
}

function compareByReleaseDate(a: CanonicalAlbum, b: CanonicalAlbum, sort: DiscographySort): number {
  if (sort === 'az') return a.title.localeCompare(b.title);
  const aTs = releaseTimestamp(a);
  const bTs = releaseTimestamp(b);
  // Unknown dates always go last, whichever direction is selected.
  if (aTs === 0 && bTs === 0) return a.title.localeCompare(b.title);
  if (aTs === 0) return 1;
  if (bTs === 0) return -1;
  return sort === 'newest' ? bTs - aTs : aTs - bTs;
}

export function collectDiscography(
  discography: ArtistDiscography,
  tab: DiscographyTab
): CanonicalAlbum[] {
  const pool =
    tab === 'albums'
      ? discography.albums
      : tab === 'singles'
        ? [...discography.singles, ...discography.eps]
        : tab === 'compilations'
          ? discography.compilations
          : [
              ...discography.albums,
              ...discography.singles,
              ...discography.eps,
              ...discography.compilations,
            ];
  const unique = new Map<string, CanonicalAlbum>();
  for (const album of pool) {
    if (!unique.has(album.id)) unique.set(album.id, album);
  }
  return Array.from(unique.values());
}

export function sortDiscography(albums: CanonicalAlbum[], sort: DiscographySort): CanonicalAlbum[] {
  return [...albums].sort((a, b) => compareByReleaseDate(a, b, sort));
}

export function discographyCounts(discography: ArtistDiscography): Record<DiscographyTab, number> {
  const singles = collectDiscography(discography, 'singles').length;
  return {
    all: collectDiscography(discography, 'all').length,
    albums: collectDiscography(discography, 'albums').length,
    singles,
    compilations: collectDiscography(discography, 'compilations').length,
  };
}

/**
 * Real per-track play count, only when a provider reported one. Deezer ranks
 * are not play counts and are deliberately not shown here.
 */
export function trackPlayCount(track: CanonicalTrack): number | undefined {
  const raw = track.providerMetadata?.audiusPlayCount;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
}

export function trackPlayCountLabel(track: CanonicalTrack): string | undefined {
  const count = trackPlayCount(track);
  if (count === undefined) return undefined;
  const formatted = formatCompactNumber(count);
  return formatted ? `${formatted} plays` : undefined;
}

/** Follow matching tolerates provider-id differences for the same artist name. */
export function isArtistFollowed(
  followed: CanonicalArtist[],
  artist: Pick<CanonicalArtist, 'id' | 'name'> | undefined
): boolean {
  if (!artist) return false;
  const name = normalizeText(artist.name);
  return followed.some((item) => item.id === artist.id || normalizeText(item.name) === name);
}

/** Responsive hero title size, clamped for small phones and tablets. */
export function heroNameSize(screenWidth: number): number {
  if (screenWidth < 340) return 28;
  if (screenWidth < 400) return 32;
  if (screenWidth < 600) return 36;
  return 42;
}

/** Responsive hero height, clamped so the actions stay above the fold. */
export function heroHeight(screenHeight: number): number {
  return Math.round(Math.min(400, Math.max(260, screenHeight * 0.4)));
}

/** Discography card width for phones vs. wide screens. */
export function releaseCardWidth(screenWidth: number): number {
  if (screenWidth >= 720) return 176;
  if (screenWidth >= 480) return 160;
  return 144;
}
