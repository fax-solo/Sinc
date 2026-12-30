import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type AccessibilityRole,
  type AccessibilityState,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useLightEffects } from '../../hooks/useLightEffects';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { colors } from '../theme';

/** react-native-web plays a native-driven loop only once. */
export const LOOP_ON_NATIVE = Platform.OS !== 'web';

/** A pressable that gives under the finger and springs back. */
export function Springy({
  onPress,
  onLongPress,
  children,
  label,
  style,
  outerStyle,
  disabled,
  role = 'button',
  state,
  hitSlop,
  give = 0.94,
}: {
  onPress: (event: GestureResponderEvent) => void;
  onLongPress?: () => void;
  children: ReactNode;
  label: string;
  style?: StyleProp<ViewStyle>;
  /** For the touch target itself: flex, width or alignment in the parent. */
  outerStyle?: StyleProp<ViewStyle>;
  disabled?: boolean;
  role?: AccessibilityRole;
  state?: AccessibilityState;
  hitSlop?: number;
  /** Scale while held. Large surfaces want less than small ones. */
  give?: number;
}) {
  const calm = useCalmMotion();
  const [scale] = useState(() => new Animated.Value(1));
  const to = (value: number) => {
    if (calm) return;
    Animated.spring(scale, {
      toValue: value,
      friction: value === 1 ? 4 : 8,
      tension: 180,
      useNativeDriver: true,
    }).start();
  };
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={() => to(give)}
      onPressOut={() => to(1)}
      disabled={disabled}
      hitSlop={hitSlop}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={state}
      style={outerStyle}
    >
      <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

/** Content that settles into place shortly after it appears. */
export function Rise({
  delay = 0,
  children,
  style,
}: {
  delay?: number;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  // A page opens with a dozen of these at once: too much for a slow phone.
  const light = useLightEffects();
  const calm = useCalmMotion() || light;
  const [enter] = useState(() => new Animated.Value(calm ? 1 : 0));
  useEffect(() => {
    if (calm) {
      enter.setValue(1);
      return;
    }
    const animation = Animated.timing(enter, {
      toValue: 1,
      duration: 520,
      delay,
      easing: Easing.out(Easing.back(1.1)),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [calm, delay, enter]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: enter.interpolate({
            inputRange: [0, 0.6],
            outputRange: [0, 1],
            extrapolate: 'clamp',
          }),
          transform: [
            { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [26, 0] }) },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** A sheet or dialog that springs up when it opens. */
export function SlideUp({
  distance = 260,
  children,
  style,
}: {
  distance?: number;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const calm = useCalmMotion();
  const [offset] = useState(() => new Animated.Value(calm ? 0 : distance));
  useEffect(() => {
    if (calm) {
      offset.setValue(0);
      return;
    }
    const animation = Animated.spring(offset, {
      toValue: 0,
      friction: 10,
      tension: 70,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [calm, offset]);
  return (
    <Animated.View style={[style, { transform: [{ translateY: offset }] }]}>
      {children}
    </Animated.View>
  );
}

const NOTE_ICONS = ['musical-note', 'musical-notes'] as const;
const HEART_ICONS = ['heart', 'musical-note'] as const;

/** Small icons that fly outwards once, whenever `trigger` changes. */
export function NoteBurst({
  trigger,
  tints,
  count = 14,
  spread = 1,
  hearts = false,
}: {
  trigger: number;
  tints: readonly string[];
  count?: number;
  /** 1 clears a large record; a button wants far less. */
  spread?: number;
  hearts?: boolean;
}) {
  const [flight] = useState(() => new Animated.Value(1));
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (trigger === 0) return;
    }
    flight.setValue(0);
    Animated.timing(flight, {
      toValue: 1,
      duration: spread < 1 ? 900 : 1500,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [flight, spread, trigger]);

  const icons = hearts ? HEART_ICONS : NOTE_ICONS;
  return (
    <View pointerEvents="none" style={styles.burst}>
      {Array.from({ length: count }, (_, index) => {
        const angle = (index / count) * Math.PI * 2 + (index % 3) * 0.2;
        const from = 60 * spread;
        const reach = (130 + ((index * 37) % 70)) * spread;
        return (
          <Animated.View
            key={index}
            style={{
              position: 'absolute',
              opacity: flight.interpolate({
                inputRange: [0, 0.1, 0.65, 1],
                outputRange: [0, 1, 1, 0],
              }),
              transform: [
                {
                  translateX: flight.interpolate({
                    inputRange: [0, 1],
                    outputRange: [Math.cos(angle) * from, Math.cos(angle) * reach],
                  }),
                },
                {
                  translateY: flight.interpolate({
                    inputRange: [0, 0.6, 1],
                    outputRange: [
                      Math.sin(angle) * from,
                      Math.sin(angle) * reach - 26 * spread,
                      Math.sin(angle) * reach + 24 * spread,
                    ],
                  }),
                },
                {
                  rotate: flight.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['0deg', index % 2 ? '70deg' : '-70deg'],
                  }),
                },
              ],
            }}
          >
            <Ionicons
              name={icons[index % 2]}
              size={(15 + (index % 3) * 5) * (spread < 1 ? 0.62 : 1)}
              color={tints[index % tints.length] ?? colors.accent}
            />
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  burst: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
});
