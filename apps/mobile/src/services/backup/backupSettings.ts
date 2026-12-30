/**
 * The appearance and download settings that travel in a backup. Each value is
 * checked against what the app can handle: a backup is a file anyone can edit.
 * The refresh rate is left out, because it belongs to one phone's screen.
 */
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { useDownloadPreferences } from '../library/downloadPreferences';
import { useLyricsPreferences } from '../lyrics/lyricsPreferences';
import { useCrossfade } from '../player/crossfade';

const FLAG = [true, false] as const;
const THREE_STEPS = ['soft', 'medium', 'strong'] as const;

const ALLOWED = {
  lyrics: {
    fontSize: ['small', 'normal', 'large'],
    lineSpacing: ['compact', 'normal', 'relaxed'],
    alignment: ['auto', 'left', 'center'],
    fontFamily: ['system', 'serif', 'mono'],
    focusMode: FLAG,
    lyricsStyle: ['classic', 'experimental'],
    wordAnimation: FLAG,
    highlightStyle: ['fill', 'glow'],
    activeWordIntensity: THREE_STEPS,
    backgroundMode: ['auto', 'canvas', 'artwork', 'gradient', 'solid', 'animated'],
    backgroundBlur: THREE_STEPS,
    showTranslation: FLAG,
    showRomanization: FLAG,
    autoScroll: FLAG,
    onlineCanvas: FLAG,
    playerCanvas: FLAG,
  },
  downloads: {
    audioQuality: ['low', 'normal', 'high', 'veryHigh'],
    downloadLyrics: FLAG,
    downloadCanvas: FLAG,
    atOnce: ['auto', 2, 4, 6],
  },
  display: {
    effects: ['auto', 'light', 'full'],
    artworkQuality: ['saver', 'standard', 'best'],
    canvasQuality: ['auto', 480, 720, 1080],
    canvasFrame: ['wide', 'full'],
    canvasLength: [12, 20, 30],
    canvasFirst: ['video', 'cover'],
  },
  crossfade: {
    enabled: FLAG,
    seconds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    style: ['smooth', 'soft', 'mix'],
    keepAlbums: FLAG,
  },
} as const;

type Group = keyof typeof ALLOWED;
export type BackupSettings = Record<Group, Record<string, string | number | boolean>>;

/** Keeps the known settings with a possible value; anything else is dropped. */
export function normalizeBackupSettings(raw: unknown): BackupSettings {
  const result: BackupSettings = { lyrics: {}, downloads: {}, display: {}, crossfade: {} };
  const groups = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  for (const group of Object.keys(ALLOWED) as Group[]) {
    const values = groups[group];
    if (!values || typeof values !== 'object') continue;
    for (const [key, allowed] of Object.entries(ALLOWED[group])) {
      const value = (values as Record<string, unknown>)[key];
      if ((allowed as readonly unknown[]).includes(value)) {
        result[group][key] = value as string | number | boolean;
      }
    }
  }
  return result;
}

export function currentBackupSettings(): BackupSettings {
  return normalizeBackupSettings({
    lyrics: useLyricsPreferences.getState(),
    downloads: useDownloadPreferences.getState(),
    display: useDisplayPreferences.getState(),
    crossfade: useCrossfade.getState(),
  });
}

/** Older backups hold no settings; whatever is missing stays as it is. */
export function restoreBackupSettings(settings: BackupSettings): void {
  useLyricsPreferences.setState(settings.lyrics);
  useDownloadPreferences.setState(settings.downloads);
  useDisplayPreferences.setState(settings.display);
  useCrossfade.setState(settings.crossfade);
  const display = useDisplayPreferences.getState();
  display.setArtworkQuality(display.artworkQuality);
}
