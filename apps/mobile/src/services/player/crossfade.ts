/**
 * Crossfade: the end of one song overlaps the start of the next.
 *
 * The settings live here. The Android service does the fading itself, so it
 * also works while JavaScript sleeps; `CrossfadeRules.kt` holds the same curves
 * as this file, which draws them in the settings and fades in the web preview.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { CanonicalTrack } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export type CrossfadeStyle = 'smooth' | 'soft' | 'mix';

export const CROSSFADE_STYLES: readonly {
  id: CrossfadeStyle;
  label: string;
  description: string;
}[] = [
  { id: 'smooth', label: 'Smooth', description: 'Both songs blend evenly, with no dip in volume' },
  { id: 'soft', label: 'Soft', description: 'One song settles before the next one rises' },
  { id: 'mix', label: 'Mix', description: 'The next song comes in strong, like a DJ mix' },
];

export const CROSSFADE_SECONDS = { min: 1, max: 12, initial: 6 } as const;

/** Anything shorter sounds like a mistake rather than a transition. */
const SHORTEST_MS = 1_000;

export interface CrossfadeSettings {
  enabled: boolean;
  seconds: number;
  style: CrossfadeStyle;
  /** Songs that follow each other on an album play as the album has them. */
  keepAlbums: boolean;
}

interface CrossfadeState extends CrossfadeSettings {
  setEnabled: (enabled: boolean) => void;
  setSeconds: (seconds: number) => void;
  setStyle: (style: CrossfadeStyle) => void;
  setKeepAlbums: (keepAlbums: boolean) => void;
}

const DEFAULTS: CrossfadeSettings = {
  enabled: false,
  seconds: CROSSFADE_SECONDS.initial,
  style: 'smooth',
  keepAlbums: false,
};

function wholeSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULTS.seconds;
  return Math.min(CROSSFADE_SECONDS.max, Math.max(CROSSFADE_SECONDS.min, Math.round(value)));
}

/** Whatever was stored, as settings the player can use. */
export function normalizeCrossfade(value: unknown): CrossfadeSettings {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    enabled: raw.enabled === true,
    seconds: wholeSeconds(raw.seconds),
    style: CROSSFADE_STYLES.find((style) => style.id === raw.style)?.id ?? DEFAULTS.style,
    keepAlbums: raw.keepAlbums === true,
  };
}

export const useCrossfade = create<CrossfadeState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      setEnabled: (enabled) => set({ enabled }),
      setSeconds: (seconds) => set({ seconds: wholeSeconds(seconds) }),
      setStyle: (style) => set({ style }),
      setKeepAlbums: (keepAlbums) => set({ keepAlbums }),
    }),
    {
      name: STORAGE_KEYS.CROSSFADE,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: ({ enabled, seconds, style, keepAlbums }) => ({
        enabled,
        seconds,
        style,
        keepAlbums,
      }),
      merge: (persisted, current) => ({ ...current, ...normalizeCrossfade(persisted) }),
    }
  )
);

export const secondsLabel = (seconds: number): string =>
  `${seconds} second${seconds === 1 ? '' : 's'}`;

/** How long two songs overlap, 0 for not at all. Short songs give at most a third. */
export function crossfadeLengthMs(wantedMs: number, currentMs: number, nextMs = 0): number {
  if (!(currentMs > 0)) return 0;
  const length = Math.min(wantedMs, currentMs / 3, nextMs > 0 ? nextMs / 3 : Infinity);
  return length < SHORTEST_MS ? 0 : Math.round(length);
}

const share = (value: number): number => Math.min(1, Math.max(0, value));
const rise = (value: number): number => Math.sin((share(value) * Math.PI) / 2);
const fall = (value: number): number => Math.max(0, Math.cos((share(value) * Math.PI) / 2));

/** Volume of both songs at `progress` (0..1) of the transition. */
export function crossfadeGains(
  style: CrossfadeStyle,
  progress: number
): { outgoing: number; incoming: number } {
  const p = share(progress);
  if (style === 'soft') return { outgoing: fall(p / 0.65), incoming: rise((p - 0.35) / 0.65) };
  return { outgoing: fall(p), incoming: rise(style === 'mix' ? p * 4 : p) };
}

/** True when `next` directly follows `current` on the same album. */
export function continuesAlbum(current: CanonicalTrack | null, next: CanonicalTrack): boolean {
  if (!current?.album?.id || current.album.id !== next.album?.id) return false;
  if (!current.trackNumber || !next.trackNumber) return true;
  return next.trackNumber === current.trackNumber + 1;
}
