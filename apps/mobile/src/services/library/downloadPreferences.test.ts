import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIO_QUALITY_OPTIONS,
  DOWNLOAD_PREFERENCES_DEFAULTS,
  audioQualityOption,
  automaticAtOnce,
  describeAudioQuality,
  isAudioQualityTier,
  nativeQualityFor,
  normalizeDownloadPreferences,
  sourceQualityFor,
  targetKbpsFor,
  tierFromLegacyQuality,
  useDownloadPreferences,
} from './downloadPreferences';

beforeEach(() => {
  useDownloadPreferences.getState().reset();
});

describe('downloadPreferences', () => {
  it('exposes the four documented quality tiers in ascending order', () => {
    expect(AUDIO_QUALITY_OPTIONS.map((option) => option.id)).toEqual([
      'low',
      'normal',
      'high',
      'veryHigh',
    ]);
    expect(AUDIO_QUALITY_OPTIONS.map((option) => option.targetKbps)).toEqual([128, 192, 256, 320]);
    expect(isAudioQualityTier('high')).toBe(true);
    expect(isAudioQualityTier('lossless')).toBe(false);
    expect(targetKbpsFor('veryHigh')).toBe(320);
    expect(nativeQualityFor('normal')).toBe('192');
    expect(sourceQualityFor('veryHigh')).toBe('lossless');
    expect(sourceQualityFor('high')).toBe('high');
    expect(sourceQualityFor('low')).toBe('standard');
    expect(audioQualityOption('low').targetKbps).toBe(128);
    expect(describeAudioQuality('high')).toContain('256');
  });

  it('migrates the legacy three-tier profile quality', () => {
    expect(tierFromLegacyQuality('standard')).toBe('normal');
    expect(tierFromLegacyQuality('high')).toBe('high');
    expect(tierFromLegacyQuality('lossless')).toBe('veryHigh');
    expect(tierFromLegacyQuality(undefined)).toBe('high');
  });

  it('defaults asset toggles to ON and honors explicit OFF', () => {
    expect(DOWNLOAD_PREFERENCES_DEFAULTS.downloadLyrics).toBe(true);
    expect(DOWNLOAD_PREFERENCES_DEFAULTS.downloadCanvas).toBe(true);
    expect(normalizeDownloadPreferences(null).downloadLyrics).toBe(true);
    expect(normalizeDownloadPreferences(null).downloadCanvas).toBe(true);
    expect(
      normalizeDownloadPreferences({ downloadLyrics: false, downloadCanvas: false })
    ).toMatchObject({ downloadLyrics: false, downloadCanvas: false });
  });

  it('downloads fewer songs at once on a phone that is hot, saving or small', () => {
    const good = {
      lowRamDevice: false,
      modestDevice: false,
      powerSaveMode: false,
      thermalStatus: 0,
    };
    expect(automaticAtOnce(good)).toBe(5);
    expect(automaticAtOnce({ ...good, modestDevice: true })).toBe(4);
    expect(automaticAtOnce({ ...good, powerSaveMode: true })).toBe(2);
    expect(automaticAtOnce({ ...good, thermalStatus: 2 })).toBe(2);
    expect(normalizeDownloadPreferences({ atOnce: 6 }).atOnce).toBe(6);
    expect(normalizeDownloadPreferences({ atOnce: 99 }).atOnce).toBe('auto');
  });

  it('an existing installation without the new key migrates from its profile quality', () => {
    expect(normalizeDownloadPreferences(undefined, 'lossless').audioQuality).toBe('veryHigh');
    expect(normalizeDownloadPreferences({}, 'standard').audioQuality).toBe('normal');
    // A corrupt tier is treated like a missing one, not trusted.
    expect(normalizeDownloadPreferences({ audioQuality: 'ultra' }, 'high').audioQuality).toBe(
      'high'
    );
  });

  it('persists independent changes and resets to defaults', () => {
    const store = useDownloadPreferences.getState();
    store.setAudioQuality('low');
    store.setDownloadLyrics(false);
    expect(useDownloadPreferences.getState()).toMatchObject({
      audioQuality: 'low',
      downloadLyrics: false,
      downloadCanvas: true,
    });
    store.setDownloadCanvas(false);
    useDownloadPreferences.getState().reset();
    expect(useDownloadPreferences.getState()).toMatchObject(DOWNLOAD_PREFERENCES_DEFAULTS);
  });
});
