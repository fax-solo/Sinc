import { memo, useEffect, useRef, useState } from 'react';
import { Animated, Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { artworkUrl } from '../../api/artwork';
import { useProfileStore } from '../../features/profile/profileStore';
import { useLightEffects } from '../../hooks/useLightEffects';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { colors } from '../theme';

/**
 * The cover is blurred at this size and then enlarged: a phone blurs a
 * thumbnail in no time, and enlarging a blur cannot be seen.
 */
const LAMP = 64;
/** The blur fades at its own edges; those have to end up outside the frame. */
const OVERSCAN = 1.45;

/**
 * The light a cover throws into the room behind it. Changing the cover
 * cross-fades to the new light. With Dynamic Color off the room stays green.
 */
export const CoverLight = memo(function CoverLight({
  uri,
  width,
  height,
  strength = 0.5,
  fadeOut = true,
  style,
}: {
  uri?: string | null;
  width: number;
  height: number;
  strength?: number;
  /** Fade into the page background towards the bottom. */
  fadeOut?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const dynamicColor = useProfileStore((state) => state.dynamicColor);
  // The cross-fade paints two lights over each other for a second.
  const light = useLightEffects();
  const calm = useCalmMotion() || light;
  const current = dynamicColor ? artworkUrl(uri) : undefined;
  const [previous, setPrevious] = useState<string | undefined>(undefined);
  const [fade] = useState(() => new Animated.Value(1));
  const shown = useRef(current);

  useEffect(() => {
    if (shown.current === current) {
      // Also the way out when Reduce Motion cuts a fade short.
      fade.setValue(1);
      return;
    }
    setPrevious(shown.current);
    shown.current = current;
    if (calm) {
      fade.setValue(1);
      setPrevious(undefined);
      return;
    }
    fade.setValue(0);
    const animation = Animated.timing(fade, {
      toValue: 1,
      duration: 900,
      delay: 120,
      useNativeDriver: true,
    });
    // Cut short or not, the old light is done: the next change sets its own.
    animation.start(() => setPrevious(undefined));
    return () => animation.stop();
  }, [calm, current, fade]);

  const scale = (Math.max(width, height) / LAMP) * OVERSCAN;
  const lamp = (source: string) => (
    <Image
      source={{ uri: source }}
      blurRadius={9}
      resizeMethod="resize"
      resizeMode="cover"
      fadeDuration={0}
      style={{
        position: 'absolute',
        width: LAMP,
        height: LAMP,
        left: (width - LAMP) / 2,
        top: (height - LAMP) / 2,
        opacity: strength,
        transform: [{ scale }],
      }}
    />
  );

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width, height, overflow: 'hidden', backgroundColor: colors.background }, style]}
    >
      <LinearGradient colors={['#1C2F25', colors.background]} style={StyleSheet.absoluteFill} />
      {previous ? (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: Animated.subtract(1, fade) }]}>
          {lamp(previous)}
        </Animated.View>
      ) : null}
      {current ? (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
          {lamp(current)}
        </Animated.View>
      ) : null}
      {fadeOut ? (
        <LinearGradient
          // Transparent black-green, not "transparent": Android would fade
          // through grey otherwise.
          colors={['rgba(11,15,14,0.12)', 'rgba(11,15,14,0.55)', colors.background]}
          locations={[0, 0.55, 1]}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );
});
