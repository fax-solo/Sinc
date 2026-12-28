/**
 * On-device home feed and recommendation engine.
 *
 * Extracted from musicApi: local evidence collection, artist affinity inputs,
 * deterministic mix building, personalized rails and the offline home feed.
 */
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '@sinc/shared';
import { deezer } from '../../services/providers/deezer';
import { itunes } from '../../services/providers/itunes';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { usePersonalizationStore } from './personalizationStore';
import { listeningJournal } from '../../services/history/listeningJournal';
import {
  blacklistedTrackIds,
  hashString,
  hasUsefulAffinity,
  localDayKey,
  localWeekKey,
  mulberry32,
  shuffled,
  type AffinityEvidence,
  type ArtistAffinity,
} from './affinity';
import { hasNewHomePicks, homePicksKey } from './homePicks';
import {
  freshRatioFor,
  MIN_MIX_SIZE,
  MIX_SIZE,
  MOOD_POOL,
  NO_GENRE_CHART,
  pickMoodsForDay,
  selectFreshAwareMixTracks,
  selectMixTracks,
  trackQualityScore,
  type MoodEntry,
  type TrackQualitySignals,
} from './mixSelection';
import type {
  DailyMix,
  HomeFeed,
  HomeSection,
  LibrarySignals,
  MixKind,
  StarterMixExclusions,
} from './musicApi';

export async function buildStarterMixes(
  nowMs?: number,
  exclusions: StarterMixExclusions = {},
  preferredGenres: string[] = []
): Promise<DailyMix[]> {
  const dayKey = homePicksKey(nowMs ?? Date.now());
  const rotated = pickMoodsForDay(MOOD_POOL, hashString(dayKey), 4);
  // Onboarding genres lead the rotation; genres without a Deezer
  // chart still work through the search fallback.
  const preferred: MoodEntry[] = [];
  const seenMoods = new Set<string>();
  for (const name of preferredGenres) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seenMoods.has(key)) continue;
    seenMoods.add(key);
    preferred.push(
      MOOD_POOL.find((mood) => mood.name.toLowerCase() === key) ?? {
        genreId: genreIdFor(trimmed) ?? NO_GENRE_CHART,
        name: trimmed,
        search: trimmed,
      }
    );
  }
  const moods = [
    ...preferred,
    ...rotated.filter((mood) => !seenMoods.has(mood.name.toLowerCase())),
  ].slice(0, 4);
  const mixes = await Promise.all(
    moods.map(async (mood): Promise<DailyMix | null> => {
      // A per-mood seed keeps each mix stable even though the four pools are
      // fetched concurrently. A shared generator was consumed in network
      // completion order, which reshuffled "stable" starter mixes.
      const rand = mulberry32(hashString(`sinc-starter:${dayKey}:${mood.genreId}:${mood.name}`));
      try {
        let pool = await deezer
          .genreChartTracks(mood.genreId, 50)
          .catch(() => [] as CanonicalTrack[]);
        if (pool.length < 15) {
          const extra = await deezer
            // Search is the whole pool, not a top-up, when there is no chart.
            .searchTracks(mood.search, mood.genreId === NO_GENRE_CHART ? 50 : 20)
            .catch(() => [] as CanonicalTrack[]);
          pool = dedupePool([...pool, ...extra]);
        }
        if (exclusions.trackIds || exclusions.artistNames) {
          pool = pool.filter((track) => {
            if (exclusions.trackIds?.has(track.id)) return false;
            const lead = (track.artists[0]?.name ?? '').toLowerCase();
            return !lead || !exclusions.artistNames?.has(lead);
          });
        }
        if (pool.length < MIN_MIX_SIZE) return null;
        const tracks = selectMixTracks(shuffled(pool, rand), MIX_SIZE, () => 0);
        if (tracks.length < MIN_MIX_SIZE) return null;
        return {
          id: `mix:starter:${mood.name.toLowerCase().replace(/\s+/g, '-')}`,
          name: `${mood.name}`,
          kind: 'mood' as MixKind,
          genre: mood.name,
          description: `The best of ${mood.name.toLowerCase()} today`,
          artworkUrl: tracks.find((track) => track.artworkUrl)?.artworkUrl,
          trackCount: tracks.length,
          tracks,
        };
      } catch {
        return null;
      }
    })
  );
  return mixes.filter((m): m is DailyMix => m !== null);
}

function dedupePool(tracks: CanonicalTrack[]): CanonicalTrack[] {
  const seen = new Set<string>();
  const out: CanonicalTrack[] = [];
  for (const t of tracks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/** Dedupes items across home sections so nothing repeats on the page. */
export function dedupeSections(sections: HomeSection[]): HomeSection[] {
  const seenTracks = new Set<string>();
  const seenAlbums = new Set<string>();
  const seenArtists = new Set<string>();
  const seenPlaylists = new Set<string>();
  const result: HomeSection[] = [];
  for (const section of sections) {
    let next = section;
    switch (section.kind) {
      case 'tracks':
      case 'recently-played': {
        const tracks = section.tracks.filter((t) => {
          if (seenTracks.has(t.id)) return false;
          seenTracks.add(t.id);
          return true;
        });
        if (tracks.length === 0) continue;
        next = { ...section, tracks };
        break;
      }
      case 'albums': {
        const albums = section.albums.filter((a) => {
          if (seenAlbums.has(a.id)) return false;
          seenAlbums.add(a.id);
          return true;
        });
        if (albums.length === 0) continue;
        next = { ...section, albums };
        break;
      }
      case 'artists': {
        const artists = section.artists.filter((a) => {
          if (seenArtists.has(a.id)) return false;
          seenArtists.add(a.id);
          return true;
        });
        if (artists.length === 0) continue;
        next = { ...section, artists };
        break;
      }
      case 'playlists':
      case 'quick-access': {
        const playlists = section.playlists.filter((p) => {
          if (seenPlaylists.has(p.id)) return false;
          seenPlaylists.add(p.id);
          return true;
        });
        if (playlists.length === 0) continue;
        next = { ...section, playlists };
        break;
      }
      case 'mixes':
        break;
    }
    result.push(next);
  }
  return result;
}

/** --- local home feed (mirror server routes.ts GET /music/home) -------------- */

export async function getHomeFeedLocal(): Promise<HomeFeed> {
  const [chartTracks, chartAlbums, chartPlaylists, chartArtists, starterMixes] = await Promise.all([
    deezer.chartTracks(50).catch(() => [] as CanonicalTrack[]),
    deezer.chartAlbums(25).catch(() => [] as CanonicalAlbum[]),
    deezer.chartPlaylists(10).catch(() => [] as CanonicalPlaylist[]),
    deezer.chartArtists(10).catch(() => [] as CanonicalArtist[]),
    buildStarterMixes(),
  ]);

  const popularTracks =
    chartTracks.length > 0 ? chartTracks : await itunes.searchTracks('trending music', 10);
  const newAlbums =
    chartAlbums.length > 0 ? chartAlbums : await itunes.searchAlbums('new releases', 12);
  const topPlaylists = chartPlaylists.length > 0 ? chartPlaylists : [];
  const topArtists =
    chartArtists.length > 0 ? chartArtists : await itunes.searchArtists('popular artists', 10);

  return { popularTracks, newAlbums, topPlaylists, topArtists, starterMixes };
}

/** --- personalized home feed (on-device approximation of the engine) -------- */

export const MAX_SECTIONS = 12;

/**
 * Apple `primaryGenreName` → Deezer chart genre ids for mix pools. The ids are
 * listed at https://api.deezer.com/genre. Leave out genres without a chart of
 * their own (J-Pop) rather than pointing them at another genre.
 */
const GENRE_IDS: Record<string, number> = {
  chill: 106,
  electronic: 106,
  ambient: 106,
  workout: 113,
  party: 113,
  pop: 132,
  dance: 113,
  rock: 152,
  alternative: 85,
  indie: 85,
  'hip hop': 116,
  'r&b': 165,
  rap: 116,
  'hip-hop': 116,
  folk: 466,
  metal: 464,
  jazz: 129,
  classical: 98,
  country: 84,
  'lo-fi': 106,
  // Additions so common Apple genre names don't silently drop artists
  // (the old table had ~20 entries and anything unmapped fell back to the
  // generic starter mixes).
  rnb: 165,
  soul: 169,
  funk: 169,
  reggae: 144,
  latin: 197,
  'latin pop': 197,
  arabic: 12,
  african: 2,
  afrobeats: 2,
  blues: 153,
  brazilian: 75,
  indian: 81,
  bollywood: 81,
  // Deezer's "Asian Music" chart, which is mostly K-Pop.
  'k-pop': 16,
  kpop: 16,
};

/** Human labels for the Deezer ids returned by genreForArtist(). Kept close to the chart names used elsewhere in this file. */
const GENRE_LABELS: Record<number, string> = {
  0: 'Trending',
  2: 'African',
  12: 'Arabic',
  16: 'K-Pop',
  75: 'Brazilian',
  81: 'Indian',
  84: 'Country',
  85: 'Alternative',
  98: 'Classical',
  106: 'Electronic',
  113: 'Dance',
  116: 'Hip-Hop',
  129: 'Jazz',
  132: 'Pop',
  144: 'Reggae',
  152: 'Rock',
  153: 'Blues',
  165: 'R&B',
  169: 'Soul & Funk',
  173: 'Soundtracks',
  197: 'Latin',
  464: 'Metal',
  466: 'Folk',
};

/** Genre-id lookup that tolerates naming variants ("hip-hop/rap", "Pop Rock"). */
function genreIdFor(genreName: string): number | null {
  const key = genreName.toLowerCase().trim();
  if (GENRE_IDS[key] !== undefined) return GENRE_IDS[key];
  const parent = key.split(/[/-]/)[0]?.trim() ?? key;
  if (GENRE_IDS[parent] !== undefined) return GENRE_IDS[parent];
  const broad = key.replace(/(music|hits|classics|songs)/g, '').trim();
  if (GENRE_IDS[broad] !== undefined) return GENRE_IDS[broad];
  return null;
}

/** Where a top artist's Apple genre label maps on Deezer; null = unmappable. */
function genreLabelFor(genreName: string): { label: string; id: number } | null {
  const id = genreIdFor(genreName);
  if (id === null) return null;
  return { label: genreName, id };
}

interface LocalEvidence extends AffinityEvidence {
  favoriteTracks: CanonicalTrack[];
  recentTracks: CanonicalTrack[];
  downloadedTracks: CanonicalTrack[];
  seedGenres: string[];
}

/** Collects everything on-device that can explain "this listener likes X". */
export function buildLocalEvidence(nowMs: number): LocalEvidence {
  const library = useLibraryStore.getState();
  const personalization = usePersonalizationStore.getState();
  const downloads = useDownloadsStore
    .getState()
    .downloads.filter((d) => d.phase === 'completed' && d.track);

  const trackArtists = new Map<string, string>();
  const knownTracks = new Map<string, CanonicalTrack>();
  const addTracks = (list: CanonicalTrack[]) => {
    for (const t of list) {
      if (!t?.id) continue;
      knownTracks.set(t.id, t);
      const artist = t.artists[0]?.name;
      if (artist && !trackArtists.has(t.id)) trackArtists.set(t.id, artist);
    }
  };
  addTracks(library.recentlyPlayed);
  addTracks(library.favoriteTracks);
  addTracks(downloads.map((d) => d.track));

  const familiarArtistNames = [...library.followedArtists.map((a) => a.name)];
  const favoriteArtistNames = [
    ...new Set(
      library.favoriteTracks.map((t) => t.artists[0]?.name ?? '').filter(Boolean) as string[]
    ),
  ];
  const downloadedArtistNames = [
    ...new Set(downloads.map((d) => d.track.artists[0]?.name ?? '').filter(Boolean) as string[]),
  ];

  return {
    trackArtists,
    knownTracks,
    familiarArtistNames,
    favoriteArtistNames,
    downloadedArtistNames,
    recentTracks: library.recentlyPlayed,
    favoriteTracks: library.favoriteTracks,
    downloadedTracks: downloads.map((d) => d.track),
    // Onboarding picks are durable intent: artists seed affinity, genres seed
    // the starter mixes when there is no listening history yet.
    seedArtistNames: personalization.initialFavoriteArtists,
    seedGenres: personalization.initialFavoriteGenres,
    recentEvents: listeningJournal.exportRecords().map((record) => record.event),
    nowMs,
  };
}

/** Session cache for artist genres — repeated per-day rebuilds used to hit
 *  providers for every top artist on each feed refresh. Successful lookups
 *  are kept for the session; misses are retried after a short cooldown so an
 *  offline minute doesn't permanently hide an artist from mixes. */
interface CachedGenre {
  value: { label: string; id: number } | null;
  at: number;
}
const artistGenreCache = new Map<string, CachedGenre>();
const ARTIST_GENRE_MISS_TTL_MS = 5 * 60 * 1000;

async function artistGenre(name: string): Promise<{ label: string; id: number } | null> {
  const key = name.toLowerCase();
  const cached = artistGenreCache.get(key);
  if (cached) {
    if (cached.value) return cached.value;
    if (Date.now() - cached.at < ARTIST_GENRE_MISS_TTL_MS) return null;
  }

  let mapped: { label: string; id: number } | null = null;
  try {
    // Deezer files Arabic, African or Indian music under its own genres where
    // Apple only says "Worldwide", and it does not use up slow iTunes slots.
    const genreId = await deezer.genreForArtist(name);
    if (genreId != null) mapped = { label: GENRE_LABELS[genreId] ?? 'Mix', id: genreId };
  } catch {
    mapped = null;
  }
  if (!mapped) {
    try {
      const artist = await itunes.findArtist(name);
      if (artist?.genres[0]) mapped = genreLabelFor(artist.genres[0]);
    } catch {
      mapped = null;
    }
  }
  artistGenreCache.set(key, { value: mapped, at: Date.now() });
  return mapped;
}

interface GenreCluster {
  id: number;
  label: string;
  artists: string[];
}

/** Groups the listener's top artists by genre. Runs the lookups in parallel
 *  and preserves affinity order, so mix order stays deterministic. */
async function buildGenreClusters(affinity: ArtistAffinity[]): Promise<GenreCluster[]> {
  const top = affinity.filter((artist) => artist.score > 0).slice(0, 6);
  const mapped = await Promise.all(
    top.map(async (artist) => ({
      artist,
      genre: await artistGenre(artist.name),
    }))
  );
  const clusters = new Map<number, GenreCluster>();
  for (const { artist, genre } of mapped) {
    if (!genre) continue;
    const cluster = clusters.get(genre.id);
    if (cluster) {
      if (cluster.artists.length < 2) cluster.artists.push(artist.name);
    } else {
      clusters.set(genre.id, { id: genre.id, label: genre.label, artists: [artist.name] });
    }
  }
  return [...clusters.values()].slice(0, 4);
}

function mixArtwork(tracks: CanonicalTrack[]): string | undefined {
  return tracks.find((track) => Boolean(track.artworkUrl))?.artworkUrl;
}

/** Songs like the ones by these artists, taking turns between the artists. */
async function similarSongs(artists: ArtistAffinity[]): Promise<CanonicalTrack[]> {
  const pools = await Promise.all(
    artists.map((artist) => deezer.artistRadio(artist.name).catch(() => [] as CanonicalTrack[]))
  );
  const mixed: CanonicalTrack[] = [];
  const longest = Math.max(0, ...pools.map((pool) => pool.length));
  for (let i = 0; i < longest; i += 1) {
    for (const pool of pools) if (pool[i]) mixed.push(pool[i]);
  }
  return dedupePool(mixed);
}

/** How long an album or single counts as new. */
const NEW_RELEASE_DAYS = 120;

/** What the listener's artists released lately, newest first. */
async function newReleases(artists: ArtistAffinity[], nowMs: number): Promise<CanonicalAlbum[]> {
  const today = localDayKey(nowMs);
  const oldest = localDayKey(nowMs - NEW_RELEASE_DAYS * 24 * 60 * 60 * 1000);
  const perArtist = await Promise.all(
    artists.map((artist) =>
      deezer.artistReleases(artist.name, 10).catch(() => [] as CanonicalAlbum[])
    )
  );
  const seen = new Set<string>();
  return perArtist
    .flatMap((albums) =>
      albums
        // Deezer also lists albums that are only announced.
        .filter((album) => !!album.releaseDate && album.releaseDate <= today)
        .filter((album) => album.releaseDate! >= oldest)
        .slice(0, 3)
    )
    .filter((album) => {
      const key = `${album.title.toLowerCase()}|${album.artist?.name.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.releaseDate!.localeCompare(a.releaseDate!));
}

function leadArtistName(track: CanonicalTrack): string {
  return track.artists[0]?.name ?? '';
}

/** One mix per family keeps Home fast and varied: favorites, a daily genre,
 *  an artist, discovery, and a weekly mix. Extra clusters/seeds are fallbacks when a pool
 *  comes back too thin. */
const MAX_MIXES = 5;
const MAX_DAILY_MIXES = 1;
const MAX_ARTIST_MIXES = 1;

/**
 * Builds the four mix families: favorites, daily genre mixes, artist mixes,
 * and a discovery mix. Tracks are excluded across mixes so the rail doesn't
 * repeat the same song four times — favorites are built first, like the
 * server engine, so they are never starved by the daily pools.
 */
async function buildMixesFromSignals(
  affinity: ArtistAffinity[],
  signals: LibrarySignals | undefined,
  local: LocalEvidence,
  discovery: number
): Promise<DailyMix[]> {
  if (!hasUsefulAffinity(affinity)) return [];

  const rand = mulberry32(hashString(`sinc-mix:${homePicksKey(local.nowMs)}`));
  const blocked = blacklistedTrackIds(signals);
  const hiddenLower = new Set((signals?.hiddenArtistNames ?? []).map((h) => h.toLowerCase()));
  const knownArtists = new Set(
    affinity
      .filter((artist) => artist.evidence !== 0 || artist.familiar)
      .map((artist) => artist.name.toLowerCase())
  );
  const favoriteArtists = new Set(
    (local.favoriteArtistNames ?? []).map((name) => name.toLowerCase())
  );
  const downloadedArtists = new Set(
    (local.downloadedArtistNames ?? []).map((name) => name.toLowerCase())
  );
  const scoreByName = new Map(affinity.map((artist) => [artist.name.toLowerCase(), artist.score]));
  const thumbsUpIds = new Set(
    (signals?.thumbs ?? []).filter((thumb) => thumb.value === 'up').map((thumb) => thumb.targetId)
  );
  // Track-level quality: completions, repeated skips and recency refine what
  // the artist score alone cannot distinguish.
  const qualitySignals: TrackQualitySignals = {
    playCounts: new Map((signals?.playCounts ?? []).map((p) => [p.trackId, p.count])),
    completedCounts: new Map((signals?.completedCounts ?? []).map((c) => [c.trackId, c.count])),
    skipCounts: new Map((signals?.skipCounts ?? []).map((s) => [s.trackId, s.count])),
    lastPlayedAt: new Map((signals?.playCounts ?? []).map((p) => [p.trackId, p.lastPlayedAt])),
    nowMs: local.nowMs,
  };
  const recommendableAffinity = affinity.filter(
    (artist) => !hiddenLower.has(artist.name.toLowerCase())
  );
  const used = new Set<string>();
  const usable = (track: CanonicalTrack): boolean => {
    if (blocked.has(track.id) || used.has(track.id)) return false;
    const lead = leadArtistName(track);
    return lead.length > 0 && !hiddenLower.has(lead.toLowerCase());
  };
  // The best songs win every draw. After a pull, luck moves others up as well.
  const picksKey = homePicksKey(local.nowMs);
  const isRepicked = hasNewHomePicks(local.nowMs);
  const chance = (trackId: string): number =>
    isRepicked ? mulberry32(hashString(`${picksKey}:${trackId}`))() : 0;
  const scoreOf = (track: CanonicalTrack): number => {
    const lead = leadArtistName(track).toLowerCase();
    return (
      (scoreByName.get(lead) ?? 0) +
      (favoriteArtists.has(lead) ? 0.4 : 0) +
      (downloadedArtists.has(lead) ? 0.2 : 0) +
      (thumbsUpIds.has(track.id) ? 1.5 : 0) +
      trackQualityScore(track.id, qualitySignals) +
      chance(track.id)
    );
  };
  const remember = (tracks: CanonicalTrack[]) => {
    for (const track of tracks) used.add(track.id);
  };
  const freshRatio = freshRatioFor(discovery);
  const mixes: DailyMix[] = [];

  // 1) Favorites mix — zero-network and always relevant when the listener has
  //    liked enough songs, even if they have never finished a play.
  const favoritePool = shuffled(
    local.favoriteTracks.filter((track) => {
      const lead = leadArtistName(track);
      return !blocked.has(track.id) && lead.length > 0 && !hiddenLower.has(lead.toLowerCase());
    }),
    rand
  );
  if (favoritePool.length >= MIN_MIX_SIZE) {
    // Favorites are explicit likes, so the exploration diversity cap does not
    // apply here; a listener who loves one artist should still get that mix.
    const tracks = selectMixTracks(favoritePool, MIX_SIZE, scoreOf, 99);
    if (tracks.length >= MIN_MIX_SIZE) {
      mixes.push({
        id: 'mix:favorites',
        name: 'Made for you: Favorites',
        kind: 'favorites' as MixKind,
        genre: 'Your favorites',
        description: 'The songs you keep coming back to.',
        artworkUrl: mixArtwork(tracks),
        trackCount: tracks.length,
        tracks,
      });
      remember(tracks);
    }
  }

  // 2) Daily genre mixes — the classic "Made for you" core.
  const clusters = await buildGenreClusters(recommendableAffinity);
  for (const info of clusters) {
    const dailyCount = mixes.filter((mix) => mix.kind === 'daily').length;
    if (mixes.length >= MAX_MIXES || dailyCount >= MAX_DAILY_MIXES) break;
    try {
      // Similar songs to the listener's own artists in this genre. The genre's
      // chart only says what is popular, so it is a filler, not the source.
      const pools = await Promise.all(
        info.artists.flatMap((artistName) => [
          deezer.artistTopTracks(artistName, 15).catch(() => [] as CanonicalTrack[]),
          deezer.artistRadio(artistName).catch(() => [] as CanonicalTrack[]),
        ])
      );
      let pool = dedupePool(pools.flat()).filter(usable);
      if (pool.length < MIX_SIZE) {
        const chart = await deezer
          .genreChartTracks(info.id, 50)
          .catch(() => [] as CanonicalTrack[]);
        pool = dedupePool([...pool, ...chart.filter(usable)]);
      }
      if (pool.length < MIN_MIX_SIZE) continue;
      const tracks = selectFreshAwareMixTracks(shuffled(pool, rand), MIX_SIZE, {
        freshRatio,
        knownArtistNames: knownArtists,
        scoreOf,
      });
      if (tracks.length < MIN_MIX_SIZE) continue;
      const dailyNumber = mixes.filter((mix) => mix.kind === 'daily').length + 1;
      const label = info.label === 'Mix' ? `Mix ${dailyNumber}` : info.label;
      mixes.push({
        id: `mix:${info.id}`,
        name: `Made for you: ${label}`,
        kind: 'daily' as MixKind,
        genre: info.label,
        description: `${label} picks shaped by your listening.`,
        artworkUrl: mixArtwork(tracks),
        trackCount: tracks.length,
        tracks,
      });
      remember(tracks);
    } catch {
      continue;
    }
  }

  // 3) Artist mixes — do not depend on genre mapping at all. They also top up
  //    the rail when the listener's taste is too narrow for genre mixes.
  if (mixes.length < MAX_MIXES) {
    const seeds = recommendableAffinity.filter((artist) => artist.score > 0.08).slice(0, 4);
    let artistCount = 0;
    for (const seed of seeds) {
      if (artistCount >= MAX_ARTIST_MIXES || mixes.length >= MAX_MIXES) break;
      try {
        const seedLower = seed.name.toLowerCase();
        const [ownPool, radio] = await Promise.all([
          deezer.artistTopTracks(seed.name, 30).catch(() => [] as CanonicalTrack[]),
          deezer.artistRadio(seed.name).catch(() => [] as CanonicalTrack[]),
        ]);
        // A handful of tracks by the artist is the core of an artist mix, so
        // the per-artist diversity cap does not apply to these tracks.
        const ownTracks = selectMixTracks(
          dedupePool(ownPool).filter(
            (track) => usable(track) && leadArtistName(track).toLowerCase() === seedLower
          ),
          8,
          scoreOf,
          99
        );
        if (ownTracks.length < 3) continue;

        const fillCandidates = dedupePool(radio).filter(
          (track) => usable(track) && leadArtistName(track).toLowerCase() !== seedLower
        );
        const fill = selectFreshAwareMixTracks(
          shuffled(fillCandidates, rand),
          MIX_SIZE - ownTracks.length,
          { freshRatio, knownArtistNames: knownArtists, scoreOf }
        );
        const tracks = [...ownTracks, ...fill].slice(0, MIX_SIZE);
        if (tracks.length < MIN_MIX_SIZE) continue;
        mixes.push({
          id: `mix:artist:${hashString(seed.name).toString(36)}`,
          name: `Made for you: ${seed.name}`,
          kind: 'artist' as MixKind,
          genre: seed.name,
          description: `More from ${seed.name}, plus a few kindred picks.`,
          artworkUrl: mixArtwork(tracks),
          trackCount: tracks.length,
          tracks,
        });
        remember(tracks);
        artistCount += 1;
      } catch {
        continue;
      }
    }
  }

  // 4) Discovery mix — unfamiliar artists only. This is the top end of the
  //    taste slider, so it stays out of the way when the listener wants
  //    familiar music.
  if (mixes.length < MAX_MIXES && discovery >= 0.35) {
    const unfamiliar = (track: CanonicalTrack): boolean =>
      usable(track) && !knownArtists.has(leadArtistName(track).toLowerCase());
    let freshPool = (await similarSongs(recommendableAffinity.slice(0, 4))).filter(unfamiliar);
    if (freshPool.length < MIN_MIX_SIZE) {
      const chart = await deezer.chartTracks(50).catch(() => [] as CanonicalTrack[]);
      freshPool = dedupePool([...freshPool, ...chart.filter(unfamiliar)]);
    }
    if (freshPool.length >= MIN_MIX_SIZE) {
      const tracks = selectMixTracks(shuffled(freshPool, rand), MIX_SIZE, scoreOf);
      if (tracks.length >= MIN_MIX_SIZE) {
        mixes.push({
          id: 'mix:discovery',
          name: 'Discover mix',
          kind: 'discovery' as MixKind,
          genre: 'Fresh picks',
          description: 'New artists close to the ones you love.',
          artworkUrl: mixArtwork(tracks),
          trackCount: tracks.length,
          tracks,
        });
        remember(tracks);
      }
    }
  }

  // 5) Weekly mix — refreshed weekly based on overall taste
  if (mixes.length < MAX_MIXES && recommendableAffinity.length > 0) {
    const weekRand = mulberry32(hashString(`sinc-weekly-mix:${localWeekKey(local.nowMs)}`));
    const candidatePool = shuffled(
      [...local.favoriteTracks, ...local.recentTracks].filter(usable),
      weekRand
    );
    if (candidatePool.length >= MIN_MIX_SIZE) {
      const tracks = selectMixTracks(candidatePool, MIX_SIZE, scoreOf, 99);
      if (tracks.length >= MIN_MIX_SIZE) {
        mixes.push({
          id: 'mix:weekly',
          name: 'Your Weekly Mix',
          kind: 'weekly' as MixKind,
          genre: 'Weekly Highlights',
          description: 'Refreshed every week with the music that defines your sound.',
          artworkUrl: mixArtwork(tracks),
          trackCount: tracks.length,
          tracks,
        });
        remember(tracks);
      }
    }
  }

  return mixes.slice(0, MAX_MIXES);
}

/**
 * Asks for what the rails below need, all at once. They are built one after the
 * other, and each used to wait for its own requests before the next one began.
 */
function askAhead(artists: string[]): void {
  const requests = [
    ...artists.slice(0, 6).map((name) => deezer.artistReleases(name)),
    ...artists.slice(0, 4).map((name) => deezer.artistRadio(name)),
    ...artists.slice(0, 2).map((name) => deezer.artistTopTracks(name)),
    ...artists.slice(0, 1).map((name) => deezer.relatedArtists(name)),
  ];
  // The rails ask again and handle the failure themselves.
  for (const request of requests) request.catch(() => undefined);
}

/** Builds "Made for you" + recommendations. Now driven by the full signal
 *  set: track starts + completions with recency decay, thumbs, follows, and
 *  the discovery slider. Zero-network rails (favorites/recent, downloads)
 *  keep the feed meaningful even when every provider call fails — the old
 *  version could collapse to just "Trending" on any network outage. */
export async function buildPersonalizedSections(
  affinity: ArtistAffinity[],
  signals: LibrarySignals | undefined,
  local: LocalEvidence,
  discovery: number
): Promise<HomeSection[]> {
  const sections: HomeSection[] = [];
  const blocked = blacklistedTrackIds(signals);
  const hiddenLower = new Set((signals?.hiddenArtistNames ?? []).map((h) => h.toLowerCase()));
  const usable = (t: CanonicalTrack): boolean => {
    if (blocked.has(t.id)) return false;
    const lead = t.artists[0]?.name ?? '';
    return lead.length > 0 && !hiddenLower.has(lead.toLowerCase());
  };
  const knownArtistNames = new Set(
    [
      ...local.familiarArtistNames,
      ...(local.favoriteArtistNames ?? []),
      ...(local.downloadedArtistNames ?? []),
      ...affinity.map((artist) => artist.name),
    ].map((name) => name.toLowerCase())
  );
  // Hidden artists must not seed a "Because you listen to" or album rail even
  // though their affinity still exists in the score map.
  const recommendableAffinity = affinity.filter(
    (artist) => !hiddenLower.has(artist.name.toLowerCase())
  );

  askAhead(recommendableAffinity.map((artist) => artist.name));
  const charts = Promise.all([
    deezer.chartTracks(20).catch(() => [] as CanonicalTrack[]),
    deezer.chartArtists(10).catch(() => [] as CanonicalArtist[]),
    deezer.chartPlaylists(8).catch(() => [] as CanonicalPlaylist[]),
  ]);
  // Other picks after a pull, the usual order otherwise.
  const picksRandom = mulberry32(hashString(`sinc-rails:${homePicksKey(local.nowMs)}`));
  const repick = <T>(items: T[]): T[] =>
    hasNewHomePicks(local.nowMs) ? shuffled(items, picksRandom) : items;

  // 1) Personal mixes. Always fall back to rotating starters when every
  //    personal pool came back thin — previously an unmappable genre left
  //    listeners with no "Made for you" rail at all.
  let mixes = await buildMixesFromSignals(affinity, signals, local, discovery);
  if (mixes.length === 0) {
    mixes = await buildStarterMixes(
      local.nowMs,
      {
        trackIds: blocked,
        artistNames: hiddenLower,
      },
      local.seedGenres
    );
  }
  if (mixes.length > 0) {
    sections.push({ kind: 'mixes', title: 'Made for you', mixes });
  }

  const seenIds = new Set<string>();

  // 2) Rediscover your favorites (tracks favorited or played before, but not in top 15 recent)
  const recentTopIds = new Set(local.recentTracks.slice(0, 15).map((t) => t.id));
  const rediscoveryCandidates = repick(
    local.favoriteTracks.filter((t) => usable(t) && !recentTopIds.has(t.id) && !seenIds.has(t.id))
  );
  if (rediscoveryCandidates.length >= 3) {
    const rediscovery = rediscoveryCandidates.slice(0, 10);
    for (const t of rediscovery) seenIds.add(t.id);
    sections.push({
      kind: 'tracks',
      title: 'Rediscover your favorites',
      explanation: 'Songs you loved that you haven’t played recently',
      tracks: rediscovery,
    });
  }

  // 3) Zero-network rail: jump back in (favorites first, then recent).
  const revisit: CanonicalTrack[] = [];
  for (const t of [...local.favoriteTracks, ...local.recentTracks]) {
    if (revisit.length >= 12) break;
    if (seenIds.has(t.id)) continue;
    seenIds.add(t.id);
    if (!usable(t)) continue;
    revisit.push(t);
  }
  if (revisit.length >= 3) {
    sections.push({ kind: 'tracks', title: 'Jump back in', tracks: revisit });
  }

  // 4) "Because you listen to" rails, ranked by affinity, not raw count.
  for (const a of recommendableAffinity.slice(0, 2)) {
    try {
      const [tracks, albums] = await Promise.all([
        deezer.artistRadio(a.name).catch(() => [] as CanonicalTrack[]),
        deezer.artistReleases(a.name, 10).catch(() => [] as CanonicalAlbum[]),
      ]);
      const usableTracks = repick(
        dedupePool(tracks).filter((t) => usable(t) && !seenIds.has(t.id))
      ).slice(0, 12);
      if (usableTracks.length > 0) {
        for (const t of usableTracks) seenIds.add(t.id);
        sections.push({
          kind: 'tracks',
          title: 'Because you listen to',
          explanation: a.name,
          tracks: usableTracks,
        });
      }
      if (albums.length > 0) {
        sections.push({
          kind: 'albums',
          title: `From ${a.name}`,
          albums: albums.slice(0, 10),
        });
      }
    } catch {
      continue;
    }
  }

  // 5) More from your favorite artists (deeper catalog)
  if (recommendableAffinity.length > 0) {
    const topArtist = recommendableAffinity[0];
    try {
      const extraTracks = (
        await deezer.artistTopTracks(topArtist.name, 40).catch(() => [] as CanonicalTrack[])
      )
        .filter((t) => usable(t) && !seenIds.has(t.id))
        .slice(0, 10);
      if (extraTracks.length >= 3) {
        for (const t of extraTracks) seenIds.add(t.id);
        sections.push({
          kind: 'tracks',
          title: `More from ${topArtist.name}`,
          explanation: `Deep cuts & catalog from ${topArtist.name}`,
          tracks: extraTracks,
        });
      }
    } catch {
      // ignore
    }
  }

  // 6) Hidden gems — the smaller names among similar artists.
  if (recommendableAffinity.length > 0) {
    const top = recommendableAffinity[0];
    try {
      const related = (await deezer.relatedArtists(top.name)).filter(
        (artist) =>
          !knownArtistNames.has(artist.name.toLowerCase()) &&
          !hiddenLower.has(artist.name.toLowerCase())
      );
      const fansOf = (artist: CanonicalArtist): number =>
        Number(artist.providerMetadata?.deezerFans ?? 0);
      const smaller = [...related].sort((a, b) => fansOf(a) - fansOf(b)).slice(0, 5);
      const songs = await Promise.all(
        smaller.map((artist) =>
          deezer.artistTopTracks(artist.name, 2).catch(() => [] as CanonicalTrack[])
        )
      );
      const gemCandidates = dedupePool(songs.flat()).filter((t) => usable(t) && !seenIds.has(t.id));
      if (gemCandidates.length >= 3) {
        for (const t of gemCandidates) seenIds.add(t.id);
        sections.push({
          kind: 'tracks',
          title: 'Hidden gems for you',
          explanation: `Smaller artists similar to ${top.name}`,
          tracks: gemCandidates,
        });
      }
    } catch {
      // ignore
    }
  }

  // 7) New releases for you
  const releases = (await newReleases(recommendableAffinity.slice(0, 6), local.nowMs)).slice(0, 10);
  if (releases.length > 0) {
    sections.push({
      kind: 'albums',
      title: 'New releases for you',
      explanation: `Releases from artists you listen to`,
      albums: releases,
    });
  }

  // 8) Fresh finds / Outside your comfort zone — taste slider
  if (discovery >= 0.4) {
    try {
      const unfamiliar = (t: CanonicalTrack): boolean =>
        usable(t) &&
        !seenIds.has(t.id) &&
        !knownArtistNames.has((t.artists[0]?.name ?? '').toLowerCase());
      // The adventurous end of the slider leaves the listener's circle on
      // purpose; everyone else gets new artists close to their own.
      const nearby =
        discovery >= 0.65
          ? []
          : (await similarSongs(recommendableAffinity.slice(0, 4))).filter(unfamiliar);
      const chart =
        nearby.length >= 4
          ? []
          : (await deezer.chartTracks(40).catch(() => [] as CanonicalTrack[])).filter(unfamiliar);
      const fresh = dedupePool([...repick(nearby), ...chart]).slice(0, 12);
      if (fresh.length >= 4) {
        for (const t of fresh) seenIds.add(t.id);
        const isExploration = discovery >= 0.65;
        sections.push({
          kind: 'tracks',
          title: isExploration ? 'Outside your comfort zone' : 'Fresh finds',
          explanation: isExploration
            ? 'Adventurous sounds curated beyond your usual listening'
            : 'New artists close to the ones you love',
          tracks: fresh,
        });
      }
    } catch {
      // discovery rail is a bonus
    }
  }

  try {
    const [chartSongs, chartArtists, playlists] = await charts;
    const trending = chartSongs.filter((t) => usable(t) && !seenIds.has(t.id));
    if (trending.length > 0) {
      for (const t of trending) seenIds.add(t.id);
      sections.push({
        kind: 'tracks',
        title: 'Trending songs',
        tracks: trending.slice(0, 12),
      });
    }
    const artists = chartArtists.filter((artist) => !hiddenLower.has(artist.name.toLowerCase()));
    if (artists.length > 0) {
      sections.push({ kind: 'artists', title: 'Trending artists', artists: artists.slice(0, 10) });
    }
    if (playlists.length > 0) {
      sections.push({
        kind: 'playlists',
        title: 'Trending playlists',
        playlists: playlists.slice(0, 8),
      });
    }
  } catch {
    // charts are a bonus rail
  }

  // 9) Saved for you (downloads), skipping hidden/over-skipped tracks.
  const downloaded = local.downloadedTracks.filter(usable).slice(0, 12);
  if (downloaded.length > 0) {
    sections.push({ kind: 'tracks', title: 'Saved for you', tracks: downloaded });
  }

  return sections;
}

/**
 * Vocabulary for local "did you mean" corrections: everything the listener
 * already has on this device. No network, no bundled dictionary, and the
 * correction is only used when the literal provider search came back empty.
 */
