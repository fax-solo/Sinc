/**
 * Download preferences: audio quality target and optional offline assets.
 *
 * Persisted in MMKV through the same zustand pattern as the other preference
 * stores. The four-tier quality preference is a *target*: sources are ranked
 * toward it and the native engine narrows its format choice, but a lower
 * bitrate source is never relabelled as a higher one and nothing is
 * transcoded up. Existing installations migrate from the legacy
 * profile.downloadQuality value ('standard' | 'high' | 'lossless').
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import type { DownloadQualityPreference } from '../providers/download-source';

export type AudioQualityTier = 'low' | 'normal' | 'high' | 'veryHigh';

export interface AudioQualityOption {
  id: AudioQualityTier;
  label: string;
  /** Target bitrate in kbps. A target, never a promise about the source. */
  targetKbps: number;
  description: string;
}

export const AUDIO_QUALITY_OPTIONS: readonly AudioQualityOption[] = [
  {
    id: 'low',
    label: 'Low',
    targetKbps: 128,
    description: 'Smallest files · 128 kbps target',
  },
  {
    id: 'normal',
    label: 'Normal',
    targetKbps: 192,
    description: 'Balanced · 192 kbps target',
  },
  {
    id: 'high',
    label: 'High',
    targetKbps: 256,
    description: 'Recommended · 256 kbps target',
  },
  {
    id: 'veryHigh',
    label: 'Very High',
    targetKbps: 320,
    description: 'Best available · 320 kbps target',
  },
];

const TIERS: ReadonlySet<string> = new Set(AUDIO_QUALITY_OPTIONS.map((option) => option.id));

export function isAudioQualityTier(value: unknown): value is AudioQualityTier {
  return typeof value === 'string' && TIERS.has(value);
}

export function audioQualityOption(tier: AudioQualityTier): AudioQualityOption {
  return AUDIO_QUALITY_OPTIONS.find((option) => option.id === tier) ?? AUDIO_QUALITY_OPTIONS[2]!;
}

/** Songs that download at the same time. */
export type DownloadsAtOnce = 'auto' | 2 | 4 | 6;

export const AT_ONCE_OPTIONS: readonly DownloadsAtOnce[] = ['auto', 2, 4, 6];

/** Six is as many as the native side runs; a hot or saving phone does less. */
export function automaticAtOnce(device: {
  lowRamDevice: boolean;
  modestDevice: boolean;
  powerSaveMode: boolean;
  thermalStatus: number;
}): number {
  if (device.lowRamDevice || device.powerSaveMode || device.thermalStatus >= 2) return 2;
  return device.modestDevice ? 4 : 5;
}

/** Target bitrate in kbps for the selected tier. */
export function targetKbpsFor(tier: AudioQualityTier): number {
  return audioQualityOption(tier).targetKbps;
}

/**
 * Quality token handed to the native engine. The Kotlin side maps these
 * numeric targets to a yt-dlp format expression that prefers the best stream
 * at or below the target and falls back to the best available stream. It never
 * upscales.
 */
export function nativeQualityFor(tier: AudioQualityTier): string {
  return String(targetKbpsFor(tier));
}

/**
 * Container preference for the direct licensed sources
 * (Archive/Jamendo/FMA). The four tiers collapse onto the existing three
 * source preferences: the lossless-ish tier asks for a master container,
 * everything else prefers a widely compatible one.
 */
export function sourceQualityFor(tier: AudioQualityTier): DownloadQualityPreference {
  if (tier === 'veryHigh') return 'lossless';
  if (tier === 'high') return 'high';
  return 'standard';
}

/** Maps the pre-existing profile quality onto the new four tiers. */
export function tierFromLegacyQuality(
  legacy: DownloadQualityPreference | 'standard' | 'high' | 'lossless' | undefined
): AudioQualityTier {
  switch (legacy) {
    case 'lossless':
      return 'veryHigh';
    case 'high':
      return 'high';
    case 'standard':
      return 'normal';
    default:
      return 'high';
  }
}

/** Short human label for the quality actually shipped, never optimistic. */
export function describeAudioQuality(tier: AudioQualityTier): string {
  const option = audioQualityOption(tier);
  return `${option.label} · ${option.targetKbps} kbps target`;
}

export interface DownloadPreferencesData {
  audioQuality: AudioQualityTier;
  /** Save available lyrics next to downloaded audio. */
  downloadLyrics: boolean;
  /** Save an authorized Canvas video next to downloaded audio. */
  downloadCanvas: boolean;
  atOnce: DownloadsAtOnce;
}

interface DownloadPreferencesState extends DownloadPreferencesData {
  setAudioQuality: (value: AudioQualityTier) => void;
  setDownloadLyrics: (value: boolean) => void;
  setDownloadCanvas: (value: boolean) => void;
  setAtOnce: (value: DownloadsAtOnce) => void;
  reset: () => void;
}

export const DOWNLOAD_PREFERENCES_DEFAULTS: DownloadPreferencesData = {
  audioQuality: 'high',
  downloadLyrics: true,
  downloadCanvas: true,
  atOnce: 'auto',
};

/**
 * Validates persisted data and migrates it. Exported so the upgrade boundary
 * (missing keys, corrupt tiers, the legacy profile quality) is unit-testable
 * without MMKV.
 */
export function normalizeDownloadPreferences(
  value: unknown,
  legacyQuality?: DownloadQualityPreference
): DownloadPreferencesData {
  const raw =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  return {
    audioQuality: isAudioQualityTier(raw.audioQuality)
      ? raw.audioQuality
      : legacyQuality
        ? tierFromLegacyQuality(legacyQuality)
        : DOWNLOAD_PREFERENCES_DEFAULTS.audioQuality,
    // Only an explicit false turns an asset off; an old install with no key
    // keeps the documented default ON.
    downloadLyrics:
      typeof raw.downloadLyrics === 'boolean'
        ? raw.downloadLyrics
        : DOWNLOAD_PREFERENCES_DEFAULTS.downloadLyrics,
    downloadCanvas:
      typeof raw.downloadCanvas === 'boolean'
        ? raw.downloadCanvas
        : DOWNLOAD_PREFERENCES_DEFAULTS.downloadCanvas,
    atOnce: AT_ONCE_OPTIONS.find((option) => option === raw.atOnce) ?? 'auto',
  };
}

export const useDownloadPreferences = create<DownloadPreferencesState>()(
  persist(
    (set) => ({
      ...DOWNLOAD_PREFERENCES_DEFAULTS,
      setAudioQuality: (audioQuality) => set({ audioQuality }),
      setDownloadLyrics: (downloadLyrics) => set({ downloadLyrics }),
      setDownloadCanvas: (downloadCanvas) => set({ downloadCanvas }),
      setAtOnce: (atOnce) => set({ atOnce }),
      reset: () => set({ ...DOWNLOAD_PREFERENCES_DEFAULTS }),
    }),
    {
      name: STORAGE_KEYS.DOWNLOAD_PREFS,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: (state) => ({
        audioQuality: state.audioQuality,
        downloadLyrics: state.downloadLyrics,
        downloadCanvas: state.downloadCanvas,
        atOnce: state.atOnce,
      }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<DownloadPreferencesData> | undefined;
        // Existing installations stored quality on the profile. Read it lazily
        // so this module stays usable in tests without the profile store.
        let legacy: DownloadQualityPreference | undefined;
        if (!saved || saved.audioQuality === undefined) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { useProfileStore } = require('../../features/profile/profileStore') as {
              useProfileStore: { getState: () => { downloadQuality?: DownloadQualityPreference } };
            };
            legacy = useProfileStore.getState().downloadQuality;
          } catch {
            legacy = undefined;
          }
        }
        return { ...current, ...normalizeDownloadPreferences(saved, legacy) };
      },
    }
  )
);
