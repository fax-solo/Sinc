/**
 * A Canvas that fades in over whatever is behind it once its first frame is on
 * screen, so the cover never gives way to an empty box.
 */
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { usePageSize } from '../../hooks/usePageSize';
import type { Framing } from '../../services/canvas/canvasChoices';
import { canvasSeen, markCanvasSeen } from '../../services/canvas/canvasMemory';
import { CanvasVideo } from './CanvasVideo';
import { uprightHeight } from './canvasFrame';

interface CanvasLayerProps {
  uri: string | null;
  /** False holds the picture still and stops decoding. */
  playing: boolean;
  /** The part of the picture that shows. */
  framing?: Framing;
  onError: (message?: string) => void;
  /** True from the first frame on, false once the Canvas is gone. */
  onShowing?: (showing: boolean) => void;
  style?: StyleProp<ViewStyle>;
  /** Behind a whole page: the color (#rrggbb) an upright one fades into. */
  ground?: string;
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
  framing,
  onError,
  onShowing,
  style,
  ground,
  children,
}: CanvasLayerProps & { uri: string }) {
  const [fade] = useState(() => new Animated.Value(0));
  const [ready, setReady] = useState(false);
  const [video, setVideo] = useState<{ width: number; height: number } | null>(null);
  const page = usePageSize();
  const choice = useDisplayPreferences((state) => state.canvasFrame);
  const upright = ground ? uprightHeight(page, video, choice) : null;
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
      {ground && upright ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: ground }]} />
      ) : null}
      <CanvasVideo
        uri={uri}
        active={playing}
        framing={framing}
        style={[StyleSheet.absoluteFill, upright ? { bottom: undefined, height: upright } : null]}
        onReady={(size) => {
          setVideo(size);
          setReady(true);
        }}
        onError={onError}
      />
      {ground && upright ? (
        <LinearGradient
          colors={[`${ground}00`, `${ground}8C`, ground]}
          locations={[0, 0.55, 1]}
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: upright * 0.55,
            // One more line, or a rounded edge could leave a bright one.
            height: upright * 0.45 + 1,
          }}
        />
      ) : null}
      {children}
    </Animated.View>
  );
}
