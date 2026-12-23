import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { colors } from '../theme';

/**
 * Music-inspired backdrop for the onboarding flow: a deep green-black
 * gradient, a slow breathing glow and quiet concentric rings echoing the
 * brand mark. One Animated.Value drives everything with the native driver, so
 * the decoration costs a single animation thread on low-end devices.
 */
export function OnboardingBackdrop({ reduceMotion = false }: { reduceMotion?: boolean }) {
  const [pulse] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (reduceMotion) {
      pulse.setValue(0.45);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 3600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 3600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduceMotion]);

  const glowOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.16, 0.38] });
  const glowScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.06] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.2, 0.06] });
  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] });

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <LinearGradient
        colors={['#06130C', colors.background, '#040706']}
        locations={[0, 0.55, 1]}
        style={StyleSheet.absoluteFill}
      />
      <Animated.View
        style={[styles.glow, { opacity: glowOpacity, transform: [{ scale: glowScale }] }]}
      />
      <Animated.View
        style={[styles.pulseRing, { opacity: ringOpacity, transform: [{ scale: ringScale }] }]}
      />
      {[240, 360, 480].map((size) => (
        <View
          key={size}
          style={[
            styles.staticRing,
            { width: size, height: size, borderRadius: size / 2, top: -size / 2.6 },
          ]}
        />
      ))}
      <View style={styles.bottomFade} />
    </View>
  );
}

const styles = StyleSheet.create({
  glow: {
    position: 'absolute',
    top: -140,
    left: -80,
    width: 420,
    height: 420,
    borderRadius: 210,
    backgroundColor: 'rgba(30, 215, 96, 0.20)',
  },
  pulseRing: {
    position: 'absolute',
    top: -120,
    right: -110,
    width: 320,
    height: 320,
    borderRadius: 160,
    borderWidth: 1,
    borderColor: 'rgba(30, 215, 96, 0.5)',
  },
  staticRing: {
    position: 'absolute',
    right: -120,
    borderWidth: 1,
    borderColor: 'rgba(30, 215, 96, 0.08)',
  },
  bottomFade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 160,
    backgroundColor: 'rgba(3, 6, 5, 0.55)',
  },
});
