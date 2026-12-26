import { createContext, useContext, useMemo } from 'react';
import { Animated, PanResponder, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Stage } from './stage';

interface RecordStage {
  stage: Stage;
  reduceMotion: boolean;
  /** Extra turn, in degrees, added on top of the idle spin. */
  turn: Animated.Value;
  /** How far the current step is scrolled; the record scrolls along. */
  scrollY: Animated.Value;
}

export const RecordContext = createContext<RecordStage | null>(null);

export function useRecordStage(): RecordStage {
  const value = useContext(RecordContext);
  if (!value) throw new Error('useRecordStage must be used inside the onboarding flow');
  return value;
}

function createSpinResponder(centre: { x: number; y: number }, turn: Animated.Value) {
  // Where the record stood when it was caught; null until the running
  // animation reports it, which on a phone happens a moment later.
  let base: number | null = null;
  let grab = 0;
  let angle = 0;
  let moved = 0;
  let speed = 0;
  let at = 0;

  const angleAt = (pageX: number, pageY: number) =>
    (Math.atan2(pageY - centre.y, pageX - centre.x) * 180) / Math.PI;
  const release = () => {
    // A finger that rested before lifting leaves the record where it is.
    if (Date.now() - at > 80 || Math.abs(speed) < 0.02) return;
    Animated.decay(turn, {
      velocity: Math.max(-2.4, Math.min(2.4, speed)),
      deceleration: 0.9975,
      useNativeDriver: true,
    }).start();
  };

  return PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: ({ nativeEvent }) => {
      const thisGrab = ++grab;
      base = null;
      moved = 0;
      speed = 0;
      angle = angleAt(nativeEvent.pageX, nativeEvent.pageY);
      at = Date.now();
      turn.stopAnimation((value) => {
        if (thisGrab === grab) base = value;
      });
    },
    onPanResponderMove: ({ nativeEvent }) => {
      const next = angleAt(nativeEvent.pageX, nativeEvent.pageY);
      let delta = next - angle;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      const now = Date.now();
      speed = speed * 0.6 + (delta / Math.max(1, now - at)) * 0.4;
      angle = next;
      moved += delta;
      at = now;
      if (base !== null) turn.setValue(base + moved);
    },
    onPanResponderRelease: release,
    onPanResponderTerminate: release,
  });
}

/**
 * The empty space a step leaves for the record. Dragging here turns the record
 * under the finger, and letting go lets it coast.
 */
export function RecordTouchArea({
  centre,
  style,
}: {
  centre: { x: number; y: number };
  style?: StyleProp<ViewStyle>;
}) {
  const { turn } = useRecordStage();
  const pan = useMemo(
    () => createSpinResponder({ x: centre.x, y: centre.y }, turn),
    [centre.x, centre.y, turn]
  );

  return (
    <View
      {...pan.panHandlers}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={style}
    />
  );
}
