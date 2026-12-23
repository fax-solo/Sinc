/**
 * Applies the user's refresh-rate preference to the activity window.
 *
 * Safety rules:
 * - `system` (default) always requests the system default mode.
 * - A numeric rate is only requested when a mode with that rate exists at the
 *   current resolution; otherwise the system default stays in effect.
 * - While the app is backgrounded the preferred mode is released, so Sinc
 *   never pins another app's/ the launcher's display mode, and it is
 *   re-applied on resume.
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { nativeBridge } from '../../services/native';
import { modeForRefreshRate } from '../../services/display/displayModes';
import { useDevicePerformance } from '../../services/display/devicePerformance';
import { useDisplayPreferences } from './displayPreferences';

const SYSTEM_DEFAULT_MODE = -1;

export function useApplyDisplayPreference(): void {
  const preference = useDisplayPreferences((state) => state.refreshRate);
  const info = useDevicePerformance();
  const currentMode = info.modes.find((mode) => mode.id === info.currentModeId) ?? null;
  const targetMode =
    preference === 'system' || info.powerSaveMode || info.thermalStatus >= 2 || !currentMode
      ? null
      : modeForRefreshRate(info.modes, preference, currentMode.width, currentMode.height);
  const targetId = targetMode?.id ?? SYSTEM_DEFAULT_MODE;
  const targetIdRef = useRef(targetId);

  useEffect(() => {
    targetIdRef.current = targetId;
  }, [targetId]);

  useEffect(() => {
    if (!info.available) return;
    void nativeBridge.display.setPreferredModeId(targetId).catch(() => false);
  }, [info.available, targetId]);

  useEffect(() => {
    if (!info.available) return;
    const apply = (modeId: number) => {
      void nativeBridge.display.setPreferredModeId(modeId).catch(() => false);
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') apply(targetIdRef.current);
      else apply(SYSTEM_DEFAULT_MODE);
    });
    return () => {
      subscription.remove();
      apply(SYSTEM_DEFAULT_MODE);
    };
  }, [info.available]);
}
