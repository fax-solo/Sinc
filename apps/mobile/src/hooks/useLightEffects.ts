/**
 * True when Sinc should leave out decoration that costs frames: records that
 * keep turning, glow, staggered entrances. Battery saver always wins;
 * otherwise the listener's choice does, and by default the phone decides.
 */
import { useDisplayPreferences } from '../features/display/displayPreferences';
import { useDevicePerformance } from '../services/display/devicePerformance';
import { wantsLightEffects } from '../services/display/displayModes';

export function useLightEffects(): boolean {
  const effects = useDisplayPreferences((state) => state.effects);
  const device = useDevicePerformance();
  return wantsLightEffects(effects, device);
}
