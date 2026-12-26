import { UIManager, requireNativeComponent, type ViewProps } from 'react-native';

const NAME = 'SincSheetWindow';

function available(): boolean {
  try {
    return Boolean(UIManager.getViewManagerConfig?.(NAME));
  } catch {
    return false;
  }
}

const NativeSheetWindow = available() ? requireNativeComponent<ViewProps>(NAME) : null;

/** Put inside a `Modal`: its window then covers the navigation bar as well. */
export function SheetWindow() {
  if (!NativeSheetWindow) return null;
  return (
    <NativeSheetWindow
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 1 }}
    />
  );
}
