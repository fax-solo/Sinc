/**
 * Cached snapshot of display capabilities and device resource constraints.
 *
 * The native read is cheap but crosses the bridge, so it runs once per
 * process and is refreshed when the app returns to the foreground (the user
 * may have changed the refresh rate or battery saver meanwhile). Components
 * subscribe through [useDevicePerformance]; nothing here blocks rendering.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { nativeBridge } from '../native';
import { sanitizeDisplayInfo, type DisplayModeLike } from './displayModes';

export interface DevicePerformance {
  /** False when the native display module is not linked. */
  available: boolean;
  currentModeId: number;
  /** Current refresh rate in Hz; 0 when unknown. */
  refreshRate: number;
  modes: DisplayModeLike[];
  powerSaveMode: boolean;
  lowRamDevice: boolean;
  /** Entry-level hardware: see [isModestDevice]. */
  modestDevice: boolean;
  /** 0 none … 6 shutdown; 2+ means the device is thermally throttling. */
  thermalStatus: number;
}

const nativeAvailable = nativeBridge.display?.available() ?? false;

let cached: DevicePerformance = {
  available: nativeAvailable,
  currentModeId: 0,
  refreshRate: 0,
  modes: [],
  powerSaveMode: false,
  lowRamDevice: false,
  modestDevice: false,
  thermalStatus: 0,
};
let loaded = false;
let inFlight: Promise<DevicePerformance> | null = null;
const listeners = new Set<() => void>();

function publish(next: DevicePerformance): DevicePerformance {
  cached = next;
  loaded = true;
  for (const listener of [...listeners]) listener();
  return cached;
}

export function getDevicePerformance(): DevicePerformance {
  return cached;
}

/** Re-reads the native snapshot; concurrent callers share one request. */
export function refreshDevicePerformance(): Promise<DevicePerformance> {
  if (!nativeAvailable) return Promise.resolve(cached);
  if (inFlight) return inFlight;
  inFlight = nativeBridge.display
    .getInfo()
    .then((raw) => publish({ available: true, ...sanitizeDisplayInfo(raw) }))
    .catch(() => cached)
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Many small components ask, so all of them share one foreground listener. */
let foreground: { remove: () => void } | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!loaded) void refreshDevicePerformance();
  foreground ??= AppState.addEventListener('change', (state) => {
    if (state === 'active') void refreshDevicePerformance();
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    foreground?.remove();
    foreground = null;
  };
}

export function useDevicePerformance(): DevicePerformance {
  return useSyncExternalStore(subscribe, getDevicePerformance, getDevicePerformance);
}
