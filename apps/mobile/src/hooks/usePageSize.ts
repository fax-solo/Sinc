import { Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaFrame } from 'react-native-safe-area-context';

/**
 * The whole area the app paints. Before Android 15 the window size leaves out
 * what lies beside the camera and under the navigation bar, although pages
 * reach there. The browser only measures the frame once, so there it is the
 * window.
 */
export function usePageSize(): { width: number; height: number } {
  const window = useWindowDimensions();
  const frame = useSafeAreaFrame();
  return Platform.OS === 'web' || frame.width <= 0 ? window : frame;
}
