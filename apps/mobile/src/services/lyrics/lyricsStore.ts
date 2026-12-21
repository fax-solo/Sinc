/**
 * Lyrics store. Caches resolved lyrics in MMKV (`sinc.lyrics`) so they are
 * available offline. Playback, queued tracks and completed downloads warm
 * the cache eagerly, and the lyrics screen falls back to the cache before
 * hitting the network. Per-track sync offsets let the user nudge lyric
 * timing to match the audio.
 */
import { create } from 'zustand';
import type { CanonicalTrack, LyricLine, LyricWord, TrackLyrics } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { track as trackAnalytics } from '../analytics/analytics';
import { parseTimedLyrics } from './importLyrics';
import { resolveLyrics } from './lyricsResolver';

export const SYNC_STEP_MS = 250;
export const SYNC_MAX_MS = 5000;

/** Per-entry sanity caps: a malformed or hostile document cannot blow up MMKV. */
export const MAX_CACHED_LINES = 2000;
export const MAX_WORDS_PER_LINE = 500;

interface LyricsState {
  cache: Record<string, TrackLyrics>;
  loading: Record<string, boolean>;
  /** Per-track timestamp shift in ms applied on top of the audio position. */
  offsets: Record<string, number>;
  getCached: (trackId: string) => TrackLyrics | null;
  getOffset: (trackId: string) => number;
  /** Resolves (and caches) lyrics for a track, skipping fresh misses. */
  loadLyrics: (track: CanonicalTrack) => Promise<TrackLyrics | null>;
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

  const lines: LyricLine[] = [];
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

  const plain = typeof raw.plain === 'string' && raw.plain ? raw.plain : undefined;
  if (lines.length === 0 && !plain) {
    // An explicit miss is a cacheable answer: the store's negative cache and
    // the "no lyrics found" screen both depend on keeping it.
    return { trackId, provider, synced: false, lines: [] };
  }

  const attribution =
    raw.attribution &&
    typeof raw.attribution === 'object' &&
    typeof raw.attribution.provider === 'string'
      ? raw.attribution
      : undefined;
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

function readMisses(): Record<string, number> {
  return storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {};
}

export const useLyricsStore = create<LyricsState>()((set, get) => ({
  cache: readCache(),
  loading: {},
  offsets: readOffsets(),

  getCached: (trackId) => get().cache[trackId] ?? null,

  getOffset: (trackId) => get().offsets[trackId] ?? 0,

  loadLyrics: async (track) => {
    const existing = get().cache[track.id];
    if (existing && existing.lines.length > 0) return existing;
    // Plain-only lyrics are not a miss: keep trying so a synced version can
    // replace them later instead of being suppressed for a week.
    if (existing && existing.lines.length === 0 && !existing.plain) {
      const missedAt = readMisses()[track.id] ?? 0;
      if (Date.now() - missedAt < LYRICS_MISS_TTL_MS) return existing;
    }
    if (get().loading[track.id]) return null;

    set({ loading: { ...get().loading, [track.id]: true } });
    try {
      const resolved = await resolveLyrics(track);
      const lyrics = resolved ? sanitizeLyrics(resolved, track.id) : null;
      if (!lyrics) return null;
      const grown = { ...get().cache, [track.id]: lyrics };
      // Bound the blob: evict oldest ids past the cap so one JSON write
      // never grows without limit.
      const keys = Object.keys(grown);
      const nextCache =
        keys.length > LYRICS_CACHE_MAX
          ? Object.fromEntries(keys.slice(keys.length - LYRICS_CACHE_MAX).map((k) => [k, grown[k]]))
          : grown;
      set({ cache: nextCache });
      storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
      const misses = readMisses();
      if (lyrics.lines.length > 0 || lyrics.plain) {
        trackAnalytics('lyrics:matched', track.id, { synced: lyrics.synced });
        if (misses[track.id] !== undefined) {
          delete misses[track.id];
          storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
        }
      } else {
        // Genuine "no lyrics exist" - the provider only reports this when
        // LRCLIB itself answered, so stamping the week-long negative cache
        // here is safe. Transport failures throw instead of reaching this
        // branch, so a weak-network blip never silences a track for 7 days.
        misses[track.id] = Date.now();
        storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
        trackAnalytics('lyrics:missed', track.id);
      }
      return lyrics;
    } catch {
      return null;
    } finally {
      set({ loading: { ...get().loading, [track.id]: false } });
    }
  },

  warmLyrics: async (tracks, maxAhead = 2) => {
    let warmed = 0;
    for (let index = 0; index < tracks.length && warmed < Math.max(0, maxAhead); index += 1) {
      const next = tracks[index];
      const state = get();
      const existing = state.cache[next.id];
      if (existing && (existing.lines.length > 0 || existing.plain)) continue;
      if (existing && existing.lines.length === 0) {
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
    const nextCache = { ...get().cache };
    delete nextCache[trackId];
    set({ cache: nextCache });
    storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
    const misses = readMisses();
    if (misses[trackId] !== undefined) {
      delete misses[trackId];
      storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
    }
  },

  importTimedLyrics: (trackId, raw) => {
    const parsed = parseTimedLyrics(raw, trackId);
    const imported = parsed ? sanitizeLyrics(parsed, trackId) : null;
    if (!imported) return false;
    const nextCache = { ...get().cache, [trackId]: imported };
    set({ cache: nextCache });
    storage.setObject(STORAGE_KEYS.LYRICS, nextCache);
    const misses = readMisses();
    if (misses[trackId] !== undefined) {
      delete misses[trackId];
      storage.setObject(STORAGE_KEYS.LYRICS_MISSES, misses);
    }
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
