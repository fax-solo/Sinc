/**
 * Authorized Canvas playback surface.
 *
 * The native `SincCanvasView` owns exactly one muted, looping ExoPlayer and
 * renders it into a TextureView. It pauses when inactive or the window is not
 * visible, and releases its decoder when the React view is dropped. JS never
 * creates a second player and never touches the main audio session.
 */
import type { ComponentType } from 'react';
import { UIManager, requireNativeComponent, type ViewProps } from 'react-native';
import type { Framing } from '../../services/canvas/canvasChoices';

export interface CanvasNativeEvent {
  state: 'ready' | 'error' | 'size';
  width?: number;
  height?: number;
  message?: string;
}

interface NativeCanvasViewProps extends ViewProps {
  uri?: string;
  active?: boolean;
  framing?: Framing;
  onCanvasState?: (event: { nativeEvent: CanvasNativeEvent }) => void;
}

const COMPONENT_NAME = 'SincCanvasView';

export function canvasViewAvailable(): boolean {
  try {
    return Boolean(UIManager.getViewManagerConfig?.(COMPONENT_NAME));
  } catch {
    return false;
  }
}

const NativeCanvasView: ComponentType<NativeCanvasViewProps> | null = canvasViewAvailable()
  ? requireNativeComponent<NativeCanvasViewProps>(COMPONENT_NAME)
  : null;

export interface CanvasVideoProps {
  uri: string | null;
  /** Screen focused AND app in the foreground. False pauses decoding. */
  active: boolean;
  /** The part that shows; the middle when left out. */
  framing?: Framing;
  style?: ViewProps['style'];
  /** The first frame is on screen. */
  onReady?: (video: { width: number; height: number } | null) => void;
  onError?: (message: string) => void;
}

export function CanvasVideo({ uri, active, framing, style, onReady, onError }: CanvasVideoProps) {
  if (!NativeCanvasView || !uri) return null;
  return (
    <NativeCanvasView
      uri={uri}
      active={active}
      framing={framing}
      style={style}
      pointerEvents="none"
      onCanvasState={(event) => {
        const payload = event.nativeEvent;
        if (payload.state === 'error') {
          onError?.(payload.message ?? 'Canvas playback failed');
          return;
        }
        if (payload.state !== 'ready') return;
        const { width, height } = payload;
        onReady?.(width && height ? { width, height } : null);
      }}
    />
  );
}
