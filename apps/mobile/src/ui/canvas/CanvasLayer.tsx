/**
 * A Canvas that fades in over whatever is behind it once its first frame is on
 * screen, so the cover never gives way to an empty box.
 */
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { canvasSeen, markCanvasSeen } from '../../services/canvas/canvasMemory';
import { CanvasVideo } from './CanvasVideo';

interface CanvasLayerProps {
  uri: string | null;
  /** False holds the picture still and stops decoding. */
  playing: boolean;
  onError: (message?: string) => void;
  /** True from the first frame on, false once the Canvas is gone. */
  onShowing?: (showing: boolean) => void;
  style?: StyleProp<ViewStyle>;
  /** Shades drawn over the video; they fade in with it. */
  children?: ReactNode;
}

export const CanvasLayer = memo(function CanvasLayer({ uri, ...rest }: CanvasLayerProps) {
  // A new video starts over, hidden, instead of inheriting the last one's fade.
  return uri ? <Layer key={uri} uri={uri} {...rest} /> : null;
});

function Layer({
  uri,
  playing,
  onError,
  onShowing,
  style,
  children,
}: CanvasLayerProps & { uri: string }) {
  const [fade] = useState(() => new Animated.Value(0));
  const [ready, setReady] = useState(false);
  const [familiar] = useState(() => canvasSeen(uri));
  const report = useRef(onShowing);
  useEffect(() => {
    report.current = onShowing;
  }, [onShowing]);

  useEffect(() => {
    if (!ready) return;
    markCanvasSeen(uri);
    report.current?.(true);
    const animation = Animated.timing(fade, {
      toValue: 1,
      duration: familiar ? 140 : 620,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => {
      animation.stop();
      report.current?.(false);
    };
  }, [fade, familiar, ready, uri]);

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, style, { opacity: fade }]}
    >
      <CanvasVideo
        uri={uri}
        active={playing}
        style={StyleSheet.absoluteFill}
        onReady={() => setReady(true)}
        onError={onError}
      />
      {children}
    </Animated.View>
  );
}
