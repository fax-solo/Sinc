/**
 * `react-native` as seen by files under src/ in the browser build:
 * react-native-web plus the few exports it lacks.
 */
import { useWindowDimensions as useBrowserDimensions } from 'react-native-web';

export * from 'react-native-web';
export { Pressable } from './Pressable';

/** Width of the phone column; keep in sync with body in index.html. */
const PHONE_WIDTH = 430;

export function useWindowDimensions() {
  const size = useBrowserDimensions();
  return { ...size, width: Math.min(size.width, PHONE_WIDTH) };
}

/** Native views do not exist here; callers must have a `.web` variant. */
export function requireNativeComponent(name: string): never {
  throw new Error(`Native view "${name}" is unavailable on web.`);
}

/** Escape stands in for the Android back button. */
type BackListener = () => boolean | null | undefined;
const backListeners: BackListener[] = [];

window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (let i = backListeners.length - 1; i >= 0; i -= 1) {
    if (backListeners[i]()) return;
  }
  window.history.back();
});

export const BackHandler = {
  exitApp: () => {},
  addEventListener: (_event: string, listener: BackListener) => {
    backListeners.push(listener);
    return {
      remove: () => {
        const index = backListeners.indexOf(listener);
        if (index >= 0) backListeners.splice(index, 1);
      },
    };
  },
};
