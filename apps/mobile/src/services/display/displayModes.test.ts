import { describe, expect, it } from 'vitest';
import {
  availableRefreshRates,
  highestRefreshMode,
  modeForRefreshRate,
  modesAtResolution,
  sanitizeDisplayInfo,
  sanitizeModes,
} from './displayModes';

const modes = sanitizeModes([
  { id: 1, width: 1080, height: 2400, refreshRate: 60 },
  { id: 2, width: 1080, height: 2400, refreshRate: 90 },
  { id: 3, width: 1080, height: 2400, refreshRate: 120 },
  { id: 4, width: 1440, height: 3200, refreshRate: 120 },
]);

describe('display mode selection', () => {
  it('keeps only well-formed, unique modes and sorts by refresh rate', () => {
    const cleaned = sanitizeModes([
      { id: 2, width: 1080, height: 2400, refreshRate: 120 },
      { id: 1, width: 1080, height: 2400, refreshRate: 60 },
      { id: 1, width: 1080, height: 2400, refreshRate: 60 },
      { id: 3, width: 0, height: 2400, refreshRate: 90 },
      { id: 4, width: 1080, height: 2400, refreshRate: Number.NaN },
      { id: 5, width: 1080, height: 2400, refreshRate: -1 },
    ] as never);
    expect(cleaned.map((mode) => mode.id)).toEqual([1, 2]);
  });

  it('never mixes resolutions: layout is only stable within the same width/height', () => {
    expect(modesAtResolution(modes, 1080, 2400).map((mode) => mode.id)).toEqual([1, 2, 3]);
    expect(modesAtResolution(modes, 1440, 3200).map((mode) => mode.id)).toEqual([4]);
    expect(modesAtResolution(modes, 720, 1600)).toEqual([]);
    expect(modesAtResolution(modes, 0, 0)).toEqual([]);
  });

  it('lists the distinct refresh rates available at the resolution', () => {
    expect(availableRefreshRates(modes, 1080, 2400)).toEqual([60, 90, 120]);
    expect(availableRefreshRates(modes, 1440, 3200)).toEqual([120]);
    expect(availableRefreshRates(modes, 1, 1)).toEqual([]);
  });

  it('picks the highest refresh mode without leaving the resolution', () => {
    expect(highestRefreshMode(modes, 1080, 2400)?.id).toBe(3);
    expect(highestRefreshMode(modes, 1440, 3200)?.id).toBe(4);
    expect(highestRefreshMode(modes, 1, 1)).toBeNull();
  });

  it('matches a requested rate only when the display supports it', () => {
    expect(modeForRefreshRate(modes, 120, 1080, 2400)?.id).toBe(3);
    expect(modeForRefreshRate(modes, 90, 1080, 2400)?.id).toBe(2);
    expect(modeForRefreshRate(modes, 60, 1080, 2400)?.id).toBe(1);
    expect(modeForRefreshRate(modes, 144, 1080, 2400)).toBeNull();
    expect(modeForRefreshRate(modes, 120, 1440, 3200)?.id).toBe(4);
    expect(modeForRefreshRate(modes, 120, 1, 1)).toBeNull();
    expect(modeForRefreshRate(modes, 0, 1080, 2400)).toBeNull();
  });

  it('sanitizes the native display payload without inventing a refresh rate', () => {
    const snapshot = sanitizeDisplayInfo({
      currentModeId: 3,
      refreshRate: 120,
      modes,
      powerSaveMode: true,
      lowRamDevice: false,
      thermalStatus: 2,
    });
    expect(snapshot.currentModeId).toBe(3);
    expect(snapshot.refreshRate).toBe(120);
    expect(snapshot.modes).toHaveLength(4);
    expect(snapshot.powerSaveMode).toBe(true);
    expect(snapshot.lowRamDevice).toBe(false);
    expect(snapshot.thermalStatus).toBe(2);

    const empty = sanitizeDisplayInfo(null);
    expect(empty).toEqual({
      currentModeId: 0,
      refreshRate: 0,
      modes: [],
      powerSaveMode: false,
      lowRamDevice: false,
      thermalStatus: 0,
    });

    const invalid = sanitizeDisplayInfo({
      currentModeId: Number.NaN,
      refreshRate: -5,
      thermalStatus: 99,
    });
    expect(invalid.currentModeId).toBe(0);
    expect(invalid.refreshRate).toBe(0);
    expect(invalid.thermalStatus).toBe(6);
  });
});
