import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { colors } from '../theme';

/** Thin stacked circles fade out evenly, where one flat circle shows its edge. */
const LAYERS = 36;

/**
 * A dark room lit by the record. The light takes the colour of the last sound
 * that was picked and cross-fades to the next one.
 */
export function OnboardingBackdrop({
  tint,
  centre,
  radius,
  reduceMotion,
}: {
  tint: string;
  centre: { x: number; y: number };
  radius: number;
  reduceMotion: boolean;
}) {
  const [previous, setPrevious] = useState(tint);
  const [fade] = useState(() => new Animated.Value(1));
  const shown = useRef(tint);

  useEffect(() => {
    if (shown.current === tint) return;
    setPrevious(shown.current);
    shown.current = tint;
    if (reduceMotion) {
      fade.setValue(1);
      return;
    }
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 700, useNativeDriver: true }).start();
  }, [fade, reduceMotion, tint]);

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.room]}>
      <Animated.View style={{ opacity: Animated.subtract(1, fade) }}>
        <Glow tint={previous} centre={centre} radius={radius} />
      </Animated.View>
      <Animated.View style={{ opacity: fade }}>
        <Glow tint={tint} centre={centre} radius={radius} />
      </Animated.View>
    </View>
  );
}

function Glow({
  tint,
  centre,
  radius,
}: {
  tint: string;
  centre: { x: number; y: number };
  radius: number;
}) {
  return (
    <>
      {Array.from({ length: LAYERS }, (_, index) => {
        const size = radius * 2 * ((index + 1) / LAYERS);
        return (
          <View
            key={index}
            style={{
              position: 'absolute',
              width: size,
              height: size,
              borderRadius: size / 2,
              left: centre.x - size / 2,
              top: centre.y - size / 2,
              backgroundColor: tint,
              opacity: 0.007,
            }}
          />
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  room: { backgroundColor: colors.background, overflow: 'hidden' },
});
