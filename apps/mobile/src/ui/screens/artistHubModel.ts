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
import type { ArtistProfile } from '../../services/local/artistInsights';
import type { YouTubeArtist } from '../../services/providers/ytmusicArtist';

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

/**
 * "4.5M fans on Deezer", for the sources that only report one number. Audius
 * accounts are found by name alone and are often a fan's, so they only count
 * for artists nobody else knows.
 */
export function otherAudience(statistics: ArtistStatistics | undefined): string {
  const metrics = statistics?.metrics ?? [];
  const known = metrics.filter((metric) => metric.source !== 'audius');
  return buildStatTiles({ sourceProviders: [], metrics: known.length > 0 ? known : metrics })
    .map((tile) => `${tile.value} ${tile.label.toLowerCase()} on ${tile.sourceLabel}`)
    .join(' · ');
}

export interface AudiencePane {
  source: 'Spotify' | 'YouTube Music';
  url: string;
  value: string;
  label: string;
  details: string[];
}

const counted = (value: number | undefined, unit: string): string[] =>
  value ? [`${formatCompactNumber(value)} ${unit}`] : [];

/** The first number known becomes the large one; the others stand below it. */
function audiencePane(
  source: AudiencePane['source'],
  url: string,
  numbers: [value: number | undefined, unit: string][]
): AudiencePane | null {
  const known = numbers.filter(([value]) => value);
  if (known.length === 0) return null;
  const [[value, label], ...rest] = known;
  return {
    source,
    url,
    value: formatCompactNumber(value!),
    label,
    details: rest.flatMap(([number, unit]) => counted(number, unit)),
  };
}

export const spotifyPane = (artist: ArtistProfile['spotify']): AudiencePane | null =>
  artist
    ? audiencePane('Spotify', artist.url, [
        [artist.monthlyListeners, 'monthly listeners'],
        [artist.followers, 'followers'],
      ])
    : null;

export const youtubePane = (artist: YouTubeArtist | null | undefined): AudiencePane | null =>
  artist
    ? audiencePane('YouTube Music', artist.url, [
        [artist.monthlyAudience, 'monthly audience'],
        [artist.subscribers, 'subscribers'],
        [artist.views, 'total views'],
      ])
    : null;

export function releaseCount(detail: ArtistDetail | undefined): number {
  if (!detail) return 0;
  if (detail.statistics.albumCount && detail.statistics.albumCount > 0) {
    return detail.statistics.albumCount;
  }
  const d = detail.discography;
  return d.albums.length + d.singles.length + d.eps.length + d.compilations.length;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "February 16, 1990", or the year alone when the day is not known. */
export function longDate(date: string | undefined): string | undefined {
  const match = /^(\d{4})(?:-(\d{2})-(\d{2}))?/.exec(date ?? '');
  if (!match) return undefined;
  const [, year, month, day] = match;
  // Catalogs write January 1 for "some time that year".
  if (!month || (month === '01' && day === '01')) return year;
  const name = MONTHS[Number(month) - 1];
  return name ? `${name} ${Number(day)}, ${year}` : year;
}

function ageOn(born: string, at: Date): number | undefined {
  const [year, month, day] = born.split('-').map(Number);
  if (month === 1 && day === 1) return undefined;
  const hadBirthday =
    at.getMonth() + 1 > month || (at.getMonth() + 1 === month && at.getDate() >= day);
  const age = at.getFullYear() - year - (hadBirthday ? 0 : 1);
  return age > 0 && age < 120 ? age : undefined;
}

export interface ArtistFactRow {
  label: string;
  value: string;
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What is known about the person or band. Unknown rows are left out. */
export function artistFactRows(
  detail: ArtistDetail,
  facts: ArtistProfile['facts'],
  now = new Date()
): ArtistFactRow[] {
  const rows: [string, string | undefined][] = [];
  const age = facts?.born && !facts.died ? ageOn(facts.born, now) : undefined;
  rows.push(['Born', [longDate(facts?.born), age && `age ${age}`].filter(Boolean).join(', ')]);
  rows.push(['Died', longDate(facts?.died)]);
  rows.push(['From', [facts?.hometown, facts?.country].filter(Boolean).join(', ')]);
  rows.push(['Active since', facts?.activeSince?.slice(0, 4)]);
  const genres = facts?.genres.length ? facts.genres : detail.artist.genres;
  rows.push(['Genres', genres.slice(0, 4).map(capitalized).join(', ')]);
  const releases = releaseCount(detail);
  rows.push(['Releases', releases > 0 ? String(releases) : undefined]);
  return rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

export interface ArtistStory {
  text: string;
  source: string;
  url?: string;
}

/** The best description there is, together with who wrote it. */
export function artistStory(
  detail: ArtistDetail,
  profile: ArtistProfile | undefined,
  youtube: YouTubeArtist | null | undefined
): ArtistStory | null {
  if (youtube?.description && youtube.descriptionSource === 'Wikipedia') {
    return {
      text: youtube.description,
      source: 'Wikipedia, CC BY-SA',
      url: profile?.facts?.wikipediaUrl,
    };
  }
  if (profile?.spotify?.biography) {
    return { text: profile.spotify.biography, source: 'Spotify', url: profile.spotify.url };
  }
  if (youtube?.description) {
    return { text: youtube.description, source: 'YouTube Music', url: youtube.url };
  }
  const text = detail.biography?.trim();
  if (!text) return null;
  return detail.externalLinks.lastfm
    ? { text, source: 'Last.fm', url: detail.externalLinks.lastfm }
    : { text, source: 'MusicBrainz', url: detail.externalLinks.musicbrainz };
}

/** The newest single, EP or album, for the top of the page. */
export function latestRelease(
  discography: ArtistDiscography,
  now = new Date()
): { album: CanonicalAlbum; isNew: boolean; date: string } | null {
  const [album] = sortDiscography(
    [...discography.albums, ...discography.singles, ...discography.eps],
    'newest'
  );
  const date = longDate(album?.releaseDate) ?? (album && albumYear(album));
  if (!album || !date) return null;
  const age = now.getTime() - releaseTimestamp(album);
  return { album, date, isNew: /^\d{4}-\d{2}/.test(album.releaseDate ?? '') && age < NEW_FOR_MS };
}

/** A release counts as new for a month. */
const NEW_FOR_MS = 30 * 24 * 60 * 60 * 1000;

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
  if (screenWidth < 340) return 36;
  if (screenWidth < 400) return 44;
  if (screenWidth < 600) return 48;
  return 56;
}

/** Responsive hero height, clamped so the actions stay above the fold. */
export function heroHeight(screenHeight: number): number {
  return Math.round(Math.min(480, Math.max(280, screenHeight * 0.5)));
}

/** Discography card width for phones vs. wide screens. */
export function releaseCardWidth(screenWidth: number): number {
  if (screenWidth >= 720) return 176;
  if (screenWidth >= 480) return 160;
  return 144;
}
