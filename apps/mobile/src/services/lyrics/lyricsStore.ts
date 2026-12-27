/**
 * Lyrics store. Caches resolved lyrics in MMKV (`sinc.lyrics`) so they are
 * available offline. Playback, queued tracks and completed downloads warm
 * the cache eagerly, and the lyrics screen falls back to the cache before
 * hitting the network. Per-track sync offsets let the user nudge lyric
 * timing to match the audio.
 *
 * Cached entries are not final: a line-synced document can be upgraded to a
 * word-synced one when a better provider answer arrives. Upgrades are bounded
 * by a per-quality cooldown (and a short failure cooldown), re-checked when the
 * source settings change, and never downgrade or overwrite a user import.
 */
import { create } from 'zustand';
import type {
  CanonicalTrack,
  LyricLine,
  LyricsAttribution,
  LyricWord,
  TrackLyrics,
} from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { safeExternalUrl } from '../../utils/externalUrl';
import { track as trackAnalytics } from '../analytics/analytics';
import { parseTimedLyrics } from './importLyrics';
import { resolveLyrics } from './lyricsResolver';
import { useLyricsSources } from './lyricsSources';
import { lyricsQualityRank } from './lyricSync';
import { NOTICEABLE_MS, timingShift } from './lyricsTiming';
import { INSTRUMENTAL_TEXT, isInstrumentalPlaceholder } from './instrumentalPlaceholder';

export const SYNC_STEP_MS = 250;
export const SYNC_MAX_MS = 5000;

/** Per-entry sanity caps: a malformed or hostile document cannot blow up MMKV. */
export const MAX_CACHED_LINES = 2000;
export const MAX_WORDS_PER_LINE = 500;

/** Provider name marking lyrics the user imported; never auto-replaced. */
export const IMPORTED_PROVIDER = 'imported';

interface LyricsState {
  cache: Record<string, TrackLyrics>;
  loading: Record<string, boolean>;
  /** Per-track timestamp shift in ms applied on top of the audio position. */
  offsets: Record<string, number>;
  getCached: (trackId: string) => TrackLyrics | null;
  getOffset: (trackId: string) => number;
  /** Resolves (and caches) lyrics for a track, refreshing stale lower-quality entries. */
  /** `lengthMs` is the length of the audio that really plays, once it is known. */
  loadLyrics: (track: CanonicalTrack, lengthMs?: number) => Promise<TrackLyrics | null>;
  /**
   * Sequences low-priority warm-ups (queue-ahead) so several future tracks
   * never flood a weak link at once; skips anything already cached/served.
   */
  warmLyrics: (tracks: CanonicalTrack[], maxAhead?: number) => Promise<void>;
  /** Drops a cached entry (also clears the negative-cache stamp). */
  clearLyrics: (trackId: string) => void;
  /**
   * Replaces one track's lyrics from a user-picked TTML / enhanced-LRC file.
   * Returns false when the file has no timed lines.
   */
  importTimedLyrics: (trackId: string, raw: string) => boolean;
  adjustSync: (trackId: string, deltaMs: number) => void;
  /** Absolute offset for the slider, clamped to ±SYNC_MAX_MS. */
  setSyncOffset: (trackId: string, valueMs: number) => void;
  resetSync: (trackId: string) => void;
}

function readCache(): Record<string, TrackLyrics> {
  const raw = storage.getObject<Record<string, unknown>>(STORAGE_KEYS.LYRICS) ?? {};
  const cache: Record<string, TrackLyrics> = {};
  for (const [trackId, value] of Object.entries(raw)) {
    const lyrics = sanitizeLyrics(value, trackId);
    if (lyrics) cache[trackId] = lyrics;
  }
  return cache;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sanitizeWords(value: unknown): LyricWord[] {
  if (!Array.isArray(value)) return [];
  const words: LyricWord[] = [];
  for (const entry of value.slice(0, MAX_WORDS_PER_LINE)) {
    if (!entry || typeof entry !== 'object') continue;
    const word = entry as Partial<LyricWord>;
    if (typeof word.text !== 'string' || word.text.length === 0) continue;
    const timeMs = finite(word.timeMs);
    if (timeMs == null || timeMs < 0) continue;
    const endMs = finite(word.endMs);
    words.push({
      timeMs,
      text: word.text,
      ...(endMs != null && endMs >= timeMs ? { endMs } : {}),
      ...(typeof word.speaker === 'string' ? { speaker: word.speaker } : {}),
      ...(typeof word.romanization === 'string' ? { romanization: word.romanization } : {}),
      ...(word.background === true ? { background: true } : {}),
    });
  }
  return words.sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Validates and normalizes a cached document. Old cache entries (before word
 * timing, romanization or attribution existed) pass through unchanged; corrupt
 * entries are dropped instead of crashing the lyrics screen.
 */
export function sanitizeLyrics(value: unknown, fallbackTrackId = ''): TrackLyrics | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<TrackLyrics> & Record<string, unknown>;
  const trackId = typeof raw.trackId === 'string' && raw.trackId ? raw.trackId : fallbackTrackId;
  if (!trackId) return null;
  const provider = typeof raw.provider === 'string' && raw.provider ? raw.provider : 'unknown';

  let lines: LyricLine[] = [];
  if (Array.isArray(raw.lines)) {
    for (const entry of raw.lines.slice(0, MAX_CACHED_LINES)) {
      if (!entry || typeof entry !== 'object') continue;
      const line = entry as Partial<LyricLine>;
      const timeMs = finite(line.timeMs);
      if (timeMs == null || timeMs < 0 || typeof line.text !== 'string') continue;
      const endMs = finite(line.endMs);
      const words = sanitizeWords(line.words);
      const background = sanitizeWords(line.background);
      lines.push({
        timeMs,
        text: line.text,
        ...(endMs != null && endMs >= timeMs ? { endMs } : {}),
        ...(words.length > 0 ? { words } : {}),
        ...(background.length > 0 ? { background } : {}),
        ...(typeof line.translation === 'string' && line.translation
          ? { translation: line.translation }
          : {}),
        ...(typeof line.romanization === 'string' && line.romanization
          ? { romanization: line.romanization }
          : {}),
        ...(typeof line.speaker === 'string' ? { speaker: line.speaker } : {}),
        ...(line.instrumental === true ? { instrumental: true } : {}),
      });
    }
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);

  let plain = typeof raw.plain === 'string' && raw.plain ? raw.plain : undefined;
  // Older versions cached NetEase's placeholder sentence as if it were lyrics.
  if (provider === 'netease' && isInstrumentalPlaceholder(lines)) {
    lines = [];
    plain = INSTRUMENTAL_TEXT;
  }
  if (lines.length === 0 && !plain) {
    // An explicit miss is a cacheable answer: the store's negative cache and
    // the "no lyrics found" screen both depend on keeping it.
    return { trackId, provider, synced: false, lines: [] };
  }

  const attribution = sanitizeAttribution(raw.attribution);
  const confidence = finite(raw.confidence);

  return {
    trackId,
    provider,
    synced: raw.synced === true && lines.length > 0,
    ...(typeof raw.language === 'string' || raw.language === null
      ? { language: raw.language }
      : {}),
    lines,
    ...(plain ? { plain } : {}),
    ...(attribution ? { attribution } : {}),
    ...(typeof raw.license === 'string' ? { license: raw.license } : {}),
    ...(confidence != null ? { confidence } : {}),
  };
}

function readOffsets(): Record<string, number> {
  return storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_OFFSETS) ?? {};
}

function attributionPerson(value: unknown): { name: string; url?: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const person = value as { name?: unknown; url?: unknown };
  if (typeof person.name !== 'string' || !person.name.trim()) return undefined;
  const url = safeExternalUrl(typeof person.url === 'string' ? person.url : undefined);
  return { name: person.name.trim(), ...(url ? { url } : {}) };
}

/**
 * Validates cached attribution. Uploader/maker credit is community-only: a
 * commercial source never renders it, even if a corrupt cache or backup tries.
 */
function sanitizeAttribution(value: unknown): LyricsAttribution | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<LyricsAttribution>;
  if (typeof raw.provider !== 'string' || !raw.provider.trim()) return undefined;
  const source = typeof raw.source === 'string' && raw.source ? raw.source : undefined;
  const sourceVia = typeof raw.sourceVia === 'string' && raw.sourceVia ? raw.sourceVia : undefined;
  const sourceUrl = safeExternalUrl(raw.sourceUrl);
  const community = source === undefined || source === 'spicy_lyrics';
  const uploader = community ? attributionPerson(raw.uploader) : undefined;
  const maker = community ? attributionPerson(raw.maker) : undefined;
  return {
    provider: raw.provider.trim(),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(source ? { source } : {}),
    ...(sourceVia ? { sourceVia } : {}),
    ...(uploader ? { uploader } : {}),
    ...(maker ? { maker } : {}),
  };
}

function persistOffsets(offsets: Record<string, number>): void {
  storage.setObject(STORAGE_KEYS.LYRICS_OFFSETS, offsets);
}

/**
 * Negative cache: when a track has no lyrics anywhere, refetching on every
 * screen open just hammers the network for the same empty answer. Remember
 * when the miss happened and skip the network until the TTL expires, so the
 * catalog gets a chance to gain lyrics later.
 */
export const LYRICS_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Upper bound on cached entries; oldest track ids are evicted past this. */
export const LYRICS_CACHE_MAX = 400;

/** How long a cached entry of a given quality is left alone before a recheck. */
export const LYRICS_REFRESH_COOLDOWN_MS = {
  /** Static/plain text: cheap to improve, but not on every screen open. */
  plain: 6 * 60 * 60 * 1000,
  /** Line-synced: word timing may exist upstream. */
  line: 12 * 60 * 60 * 1000,
} as const;

/** A transport failure gets a short cool-down, not a week-long miss stamp. */
export const LYRICS_REFRESH_FAILURE_COOLDOWN_MS = 60 * 1000;

export interface LyricsRefreshStamp {
  at: number;
  /** Quality rank of the cached entry when we last asked. */
  rank: number;
  /** Source-configuration revision at that time. */
  revision: number;
  outcome: 'ok' | 'failed';
  /** The song length the lyrics were chosen for, when the catalog's was wrong. */
  lengthMs?: number;
}

function readMisses(): Record<string, number> {
  return storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {};
}

function readRefreshStamps(): Record<string, LyricsRefreshStamp> {
  return storage.getObject<Record<string, LyricsRefreshStamp>>(STORAGE_KEYS.LYRICS_REFRESHES) ?? {};
}

function writeRefreshStamp(trackId: string, stamp: LyricsRefreshStamp): void {
  const stamps = readRefreshStamps();
  stamps[trackId] = stamp;
  const entries = Object.entries(stamps);
  if (entries.length > LYRICS_CACHE_MAX) {
    entries.sort((a, b) => b[1].at - a[1].at);
    storage.setObject(
      STORAGE_KEYS.LYRICS_REFRESHES,
      Object.fromEntries(entries.slice(0, LYRICS_CACHE_MAX))
    );
    return;
  }
  storage.setObject(STORAGE_KEYS.LYRICS_REFRESHES, stamps);
}

function forgetRefreshStamp(trackId: string): void {
  const stamps = readRefreshStamps();
  if (stamps[trackId] === undefined) return;
  delete stamps[trackId];
  storage.setObject(STORAGE_KEYS.LYRICS_REFRESHES, stamps);
}

/** User-imported lyrics are authoritative until the user replaces them. */
export function isProtectedLyrics(lyrics: TrackLyrics | null | undefined): boolean {
  return lyrics?.provider === IMPORTED_PROVIDER;
}

/**
 * Whether a cached entry should be served as-is or rechecked. Pure so the
 * policy (cooldowns, settings revision, protected imports, negative cache) can
 * be tested without the store or the network.
 */
export function shouldRefreshLyrics(input: {
  existing: TrackLyrics | null;
  missAt?: number;
  stamp?: LyricsRefreshStamp;
  revision: number;
  now: number;
}): boolean {
  const { existing, missAt, stamp, revision, now } = input;
  if (!existing) {
    if (missAt && now - missAt < LYRICS_MISS_TTL_MS) return false;
    return true;
  }
  if (isProtectedLyrics(existing)) return false;

  const rank = lyricsQualityRank(existing);
  if (rank >= 3) return false;

  // A cached miss is governed by the negative-cache TTL, unless the source
  // configuration changed (a newly enabled provider may have lyrics now).
  // A transport failure must not extend that TTL.
  if (rank === 0) {
    if (stamp && stamp.revision !== revision) return true;
    if (missAt && now - missAt < LYRICS_MISS_TTL_MS) return false;
    return true;
  }

  const stampFresh = stamp != null;
  if (stampFresh) {
    if (stamp.outcome === 'failed' && now - stamp.at < LYRICS_REFRESH_FAILURE_COOLDOWN_MS) {
      return false;
    }
    // A settings change is an explicit reason to re-check, even inside the
    // normal cooldown.
    if (stamp.revision !== revision) return true;
  }

  const cooldown = rank === 2 ? LYRICS_REFRESH_COOLDOWN_MS.line : LYRICS_REFRESH_COOLDOWN_MS.plain;
  if (stampFresh && now - stamp.at < cooldown) return false;
  return true;
}

/** Evicts the oldest ids past the cap so one JSON write never grows without limit. */
function boundedCache(cache: Record<string, TrackLyrics>): Record<string, TrackLyrics> {
  const keys = Object.keys(cache);
  if (keys.length <= LYRICS_CACHE_MAX) return cache;
  // Lyrics pinned by a completed offline download are evicted last: the user
  // asked for them to be available offline, and the shared cache is the only
  // lyrics database Sinc keeps.
  const unpinned = keys.filter((key) => !pinnedIds.has(key));
  const pinned = keys.filter((key) => pinnedIds.has(key));
  // Pinned entries take their room first; the newest unpinned fill the rest.
  const keepPinned = new Set(pinned.slice(Math.max(0, pinned.length - LYRICS_CACHE_MAX)));
  const roomForUnpinned = LYRICS_CACHE_MAX - keepPinned.size;
  const keepUnpinned = new Set(unpinned.slice(Math.max(0, unpinned.length - roomForUnpinned)));
  return Object.fromEntries(
    keys
      .filter((key) => keepUnpinned.has(key) || keepPinned.has(key))
      .map((key) => [key, cache[key] as TrackLyrics])
  );
}

// ---- offline pinning -------------------------------------------------------
// A downloaded track's lyrics must survive cache eviction. Pins are just ids
// stored under their own MMKV key; the lyrics themselves stay in the single
// shared cache (no duplicate lyrics database).

const pinnedIds = new Set<string>(storage.getObject<string[]>(STORAGE_KEYS.LYRICS_PINNED) ?? []);

function persistPins(): void {
  storage.setObject(STORAGE_KEYS.LYRICS_PINNED, [...pinnedIds]);
}

export function isLyricsPinned(trackId: string): boolean {
  return pinnedIds.has(trackId);
}

/** Marks a track's cached lyrics as part of its offline package. */
export function pinLyrics(trackId: string): void {
  if (pinnedIds.has(trackId)) return;
  pinnedIds.add(trackId);
  persistPins();
}

/** Releases the offline pin without deleting the shared cache entry. */
export function unpinLyrics(trackId: string): void {
  if (!pinnedIds.has(trackId)) return;
  pinnedIds.delete(trackId);
  persistPins();
}

export function pinnedLyricsCount(): number {
  return pinnedIds.size;
}

/** Releases every offline pin not in `trackIds` (reconciles removed downloads). */
export function retainLyricsPins(trackIds: Iterable<string>): void {
  const keep = new Set(trackIds);
  let changed = false;
  for (const id of [...pinnedIds]) {
    if (keep.has(id)) continue;
    pinnedIds.delete(id);
    changed = true;
  }
  if (changed) persistPins();
}

/**
 * Approximate size of the lyrics cache. MMKV strings are UTF-8 and the cache
 * is overwhelmingly ASCII JSON, so the string length is a fair estimate for
 * the storage breakdown (labelled as approximate in the UI).
 */
export function lyricsStorageBytes(): number {
  const raw = storage.getString(STORAGE_KEYS.LYRICS);
  return raw ? raw.length : 0;
}

/**
 * Invalidates in-flight resolutions for one track. Clearing or importing
 * lyrics bumps it, so a slow request that finishes later cannot restore data
 * the user just removed or replace a file they just imported.
 */
const loadGenerations: Record<string, number> = {};

function bumpLoadGeneration(trackId: string): number {
  const next = (loadGenerations[trackId] ?? 0) + 1;
  loadGenerations[trackId] = next;
  return next;
}

/** Raised when the lookup got better, so that saved lyrics are checked once more. */
const LOOKUP_RULES = 1_000;
/** A gap in length that can put the timing off. */
const LENGTH_GAP_MS = 2_500;
/** Anything shorter is a preview, which says nothing about the song. */
const MIN_LENGTH_MS = 45_000;

/** The user's correction was made for the old lyrics: keep what they heard as right. */
function carriedOffset(old: TrackLyrics | null, fresh: TrackLyrics, offset: number): number {
  if (!offset || !old?.synced || !fresh.synced) return offset;
  const shift = timingShift(old.lines, fresh.lines);
  if (shift === null) return offset;
  const next = offset + shift;
  return Math.abs(next) < NOTICEABLE_MS ? 0 : next;
}

export const useLyricsStore = create<LyricsState>()((set, get) => ({
  cache: readCache(),
  loading: {},
  offsets: readOffsets(),

  getCached: (trackId) => get().cache[trackId] ?? null,

  getOffset: (trackId) => get().offsets[trackId] ?? 0,

  loadLyrics: async (track, realLengthMs) => {
    const existing = get().cache[track.id] ?? null;
    const revision = useLyricsSources.getState().revision + LOOKUP_RULES;
    const now = Date.now();
    const stamp = readRefreshStamps()[track.id];
    const knownLength = stamp?.lengthMs ?? track.durationMs;
    const otherLength =
      realLengthMs !== undefined &&
      realLengthMs >= MIN_LENGTH_MS &&
      knownLength > 0 &&
      Math.abs(realLengthMs - knownLength) > LENGTH_GAP_MS &&
      !isProtectedLyrics(existing);
    const refreshable =
      otherLength ||
      shouldRefreshLyrics({
        existing,
        missAt: readMisses()[track.id],
        stamp,
        revision,
        now,
      });
    if (!refreshable) return existing;
    // A refresh is already running: keep the cached lyrics (never return null
    // and make the screen think the track has none).
    if (get().loading[track.id]) return existing;

    const lengthMs = otherLength ? realLengthMs : stamp?.lengthMs;
    const known = lengthMs ? { lengthMs } : {};
    const generation = loadGenerations[track.id] ?? 0;
    set({ loading: { ...get().loading, [track.id]: true } });
    try {
      const resolved = await resolveLyrics(lengthMs ? { ...track, durationMs: lengthMs } : track);
      const incoming = resolved ? sanitizeLyrics(resolved, track.id) : null;

      // The user cleared or imported lyrics while this request was in flight.
      if ((loadGenerations[track.id] ?? 0) !== generation) {
        return get().cache[track.id] ?? null;
      }

      const latest = get().cache[track.id] ?? null;
      const incomingRank = lyricsQualityRank(incoming);
      const latestRank = lyricsQualityRank(latest);

      // Line timing may also be replaced by better line timing.
      const better =
        incomingRank > latestRank ||
        (incomingRank === latestRank &&
          incomingRank >= 2 &&
          (otherLength || stamp?.revision !== revision));
      if (incoming && better) {
        const offset = get().getOffset(track.id);
        const carried = carriedOffset(latest, incoming, offset);
        if (carried !== offset) get().setSyncOffset(track.id, carried);
        const nextCache = boundedCache({ ...get().cache, [track.id]: incoming });
        set({ cache: nextCache });
        storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
        const misses = readMisses();
        if (misses[track.id] !== undefined) {
          delete misses[track.id];
          storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
        }
        writeRefreshStamp(track.id, {
          at: now,
          ...known,
          rank: incomingRank,
          revision,
          outcome: 'ok',
        });
        trackAnalytics('lyrics:matched', track.id, { synced: incoming.synced });
        return incoming;
      }

      if (latest && latestRank > 0) {
        // No upgrade arrived: keep the better cached copy and cool down so the
        // same lower-quality answer is not requested on every screen open.
        writeRefreshStamp(track.id, {
          at: now,
          ...known,
          rank: latestRank,
          revision,
          outcome: 'ok',
        });
        return latest;
      }

      if (incoming) {
        // A definitive miss with nothing cached: keep it and stamp the
        // negative cache exactly like before.
        const nextCache = boundedCache({ ...get().cache, [track.id]: incoming });
        set({ cache: nextCache });
        storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
        const misses = readMisses();
        misses[track.id] = now;
        storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
        writeRefreshStamp(track.id, { ...known, at: now, rank: 0, revision, outcome: 'ok' });
        trackAnalytics('lyrics:missed', track.id);
        return incoming;
      }

      // No definitive lyrics object: preserve the old behaviour of not
      // stamping a miss (the resolver may have had nothing to say).
      return null;
    } catch {
      // Transport failure: keep any cached lyrics and use a short cool-down
      // instead of the week-long negative cache.
      writeRefreshStamp(track.id, {
        at: now,
        ...known,
        rank: lyricsQualityRank(get().cache[track.id] ?? existing),
        revision,
        outcome: 'failed',
      });
      return get().cache[track.id] ?? existing;
    } finally {
      // Only the load that owns the current generation may clear the flag; a
      // superseded request must not hide a newer one's spinner.
      if ((loadGenerations[track.id] ?? 0) === generation) {
        set({ loading: { ...get().loading, [track.id]: false } });
      }
    }
  },

  warmLyrics: async (tracks, maxAhead = 2) => {
    let warmed = 0;
    for (let index = 0; index < tracks.length && warmed < Math.max(0, maxAhead); index += 1) {
      const next = tracks[index];
      if (!next) continue;
      const state = get();
      const existing = state.cache[next.id];
      if (existing && (existing.lines.length > 0 || existing.plain)) continue;
      if (existing && existing.lines.length === 0 && !existing.plain) {
        const missedAt = readMisses()[next.id] ?? 0;
        if (Date.now() - missedAt < LYRICS_MISS_TTL_MS) continue;
      }
      if (state.loading[next.id]) continue;
      // Sequential on purpose: several future tracks must not flood a weak
      // link (or the stream itself, which shares the same bandwidth) at once.
      await state.loadLyrics(next);
      warmed += 1;
    }
  },

  clearLyrics: (trackId) => {
    bumpLoadGeneration(trackId);
    const nextCache = { ...get().cache };
    delete nextCache[trackId];
    set({ cache: nextCache, loading: { ...get().loading, [trackId]: false } });
    storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
    const misses = readMisses();
    if (misses[trackId] !== undefined) {
      delete misses[trackId];
      storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
    }
    forgetRefreshStamp(trackId);
  },

  importTimedLyrics: (trackId, raw) => {
    const parsed = parseTimedLyrics(raw, trackId);
    const imported = parsed ? sanitizeLyrics(parsed, trackId) : null;
    if (!imported) return false;
    bumpLoadGeneration(trackId);
    const nextCache = boundedCache({ ...get().cache, [trackId]: imported });
    set({ cache: nextCache, loading: { ...get().loading, [trackId]: false } });
    storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
    const misses = readMisses();
    if (misses[trackId] !== undefined) {
      delete misses[trackId];
      storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
    }
    forgetRefreshStamp(trackId);
    return true;
  },

  adjustSync: (trackId, deltaMs) => {
    get().setSyncOffset(trackId, (get().offsets[trackId] ?? 0) + deltaMs);
  },

  setSyncOffset: (trackId, valueMs) => {
    const next = Math.max(-SYNC_MAX_MS, Math.min(SYNC_MAX_MS, Math.round(valueMs)));
    const offsets = { ...get().offsets };
    if (next === 0) delete offsets[trackId];
    else offsets[trackId] = next;
    set({ offsets });
    persistOffsets(offsets);
  },

  resetSync: (trackId) => {
    const offsets = { ...get().offsets };
    delete offsets[trackId];
    set({ offsets });
    persistOffsets(offsets);
  },
}));
