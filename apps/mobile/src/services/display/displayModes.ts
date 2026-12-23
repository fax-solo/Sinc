/**
 * Display-mode selection.
 *
 * Android exposes every physical mode of the panel (resolution + refresh
 * rate). Switching to a mode with a different resolution changes the window
 * size and can reflow the whole UI, so Sinc only ever requests a mode that
 * matches the current resolution exactly, and only when the user explicitly
 * opted in. Everything here is pure so the safety rules are testable without
 * a device.
 */

export interface RawDisplayInfoLike {
  currentModeId?: number;
  refreshRate?: number;
  modes?: ReadonlyArray<DisplayModeLike>;
  powerSaveMode?: boolean;
  lowRamDevice?: boolean;
  thermalStatus?: number;
}

export interface DisplaySnapshot {
  currentModeId: number;
  /** 0 when the native side could not read the display. */
  refreshRate: number;
  modes: DisplayModeLike[];
  powerSaveMode: boolean;
  lowRamDevice: boolean;
  /** 0 none … 6 shutdown; 2+ means the device is thermally throttling. */
  thermalStatus: number;
}

/** Validates a native display payload: bad modes are dropped, never trusted. */
export function sanitizeDisplayInfo(raw: RawDisplayInfoLike | null | undefined): DisplaySnapshot {
  const refreshRate =
    raw && Number.isFinite(raw.refreshRate) && (raw.refreshRate ?? 0) > 0
      ? (raw.refreshRate as number)
      : 0;
  return {
    currentModeId:
      raw && Number.isFinite(raw.currentModeId) ? Math.round(raw.currentModeId as number) : 0,
    refreshRate,
    modes: sanitizeModes(raw?.modes),
    powerSaveMode: Boolean(raw?.powerSaveMode),
    lowRamDevice: Boolean(raw?.lowRamDevice),
    thermalStatus:
      raw && Number.isFinite(raw.thermalStatus)
        ? Math.min(6, Math.max(0, Math.round(raw.thermalStatus as number)))
        : 0,
  };
}

export interface DisplayModeLike {
  id: number;
  width: number;
  height: number;
  refreshRate: number;
}

const MIN_REFRESH_RATE = 1;
const MAX_REFRESH_RATE = 300;

/** Drops malformed/duplicate modes and sorts them by refresh rate. */
export function sanitizeModes(
  modes: ReadonlyArray<DisplayModeLike> | null | undefined
): DisplayModeLike[] {
  if (!Array.isArray(modes)) return [];
  const seen = new Set<number>();
  const result: DisplayModeLike[] = [];
  for (const mode of modes) {
    if (!mode) continue;
    if (
      !Number.isFinite(mode.id) ||
      !Number.isFinite(mode.width) ||
      !Number.isFinite(mode.height) ||
      !Number.isFinite(mode.refreshRate)
    ) {
      continue;
    }
    if (mode.width <= 0 || mode.height <= 0) continue;
    if (mode.refreshRate < MIN_REFRESH_RATE || mode.refreshRate > MAX_REFRESH_RATE) continue;
    if (seen.has(mode.id)) continue;
    seen.add(mode.id);
    result.push({
      id: Math.round(mode.id),
      width: Math.round(mode.width),
      height: Math.round(mode.height),
      refreshRate: mode.refreshRate,
    });
  }
  return result.sort((a, b) => a.refreshRate - b.refreshRate || a.id - b.id);
}

/** Modes that share the active resolution: switching between them never reflows. */
export function modesAtResolution(
  modes: ReadonlyArray<DisplayModeLike>,
  width: number,
  height: number
): DisplayModeLike[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];
  const w = Math.round(width);
  const h = Math.round(height);
  return modes.filter((mode) => mode.width === w && mode.height === h);
}

/** Distinct whole-Hz refresh rates available at the active resolution. */
export function availableRefreshRates(
  modes: ReadonlyArray<DisplayModeLike>,
  width: number,
  height: number
): number[] {
  const rates = new Set<number>();
  for (const mode of modesAtResolution(modes, width, height)) {
    rates.add(Math.round(mode.refreshRate));
  }
  return [...rates].sort((a, b) => a - b);
}

/** Highest-refresh mode at the active resolution, or null when none matches. */
export function highestRefreshMode(
  modes: ReadonlyArray<DisplayModeLike>,
  width: number,
  height: number
): DisplayModeLike | null {
  let best: DisplayModeLike | null = null;
  for (const mode of modesAtResolution(modes, width, height)) {
    if (!best || mode.refreshRate > best.refreshRate) best = mode;
  }
  return best;
}

/**
 * Mode matching a wanted whole-Hz rate (within 1 Hz) at the active
 * resolution. Returns null when the display does not support it - callers
 * must then fall back to the system default instead of requesting it.
 */
export function modeForRefreshRate(
  modes: ReadonlyArray<DisplayModeLike>,
  rate: number,
  width: number,
  height: number
): DisplayModeLike | null {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  let best: DisplayModeLike | null = null;
  for (const mode of modesAtResolution(modes, width, height)) {
    if (Math.abs(mode.refreshRate - rate) > 1) continue;
    if (!best || mode.refreshRate > best.refreshRate) best = mode;
  }
  return best;
}
