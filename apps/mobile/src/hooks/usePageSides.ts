import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePageSize } from './usePageSize';

/**
 * Sideways, the camera and the navigation bar sit beside the page. Pages paint
 * behind them; what can be read or pressed keeps out of the way.
 */
export function usePageSides() {
  const { left, right } = useSafeAreaInsets();
  const { width } = usePageSize();
  return {
    left,
    right,
    /** What is left of the page between them. */
    width: width - left - right,
    pad: (gutter = 0) => ({ paddingLeft: left + gutter, paddingRight: right + gutter }),
  };
}
