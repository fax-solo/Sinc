import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useLightEffects } from '../../hooks/useLightEffects';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { genreColor } from '../onboarding/palette';
import { colors } from '../theme';
import { Artwork } from './Artwork';
import { LOOP_ON_NATIVE } from './Motion';

const GROOVES = [0.96, 0.88, 0.8, 0.72, 0.64, 0.56, 0.48];
const SPIN_MS = 9000;
/** How far, in degrees, a record coasts after the music stops. */
const COAST = 34;

export function circle(diameter: number) {
  return { width: diameter, height: diameter, borderRadius: diameter / 2 };
}

export function centred(outer: number, diameter: number) {
  const inset = (outer - diameter) / 2;
  return { position: 'absolute' as const, top: inset, left: inset, ...circle(diameter) };
}

/** The black disc with its grooves. Whatever is on the label goes inside. */
export function RecordDisc({
  size,
  grooves = GROOVES,
  children,
}: {
  size: number;
  grooves?: readonly number[];
  children?: ReactNode;
}) {
  return (
    <View style={[styles.disc, circle(size)]}>
      {grooves.map((ratio) => (
        <View key={ratio} style={[styles.groove, centred(size, size * ratio)]} />
      ))}
      {children}
    </View>
  );
}

/** Light on the disc. It stays put while the record turns under it. */
export function RecordSheen({ size }: { size: number }) {
  return (
    <View pointerEvents="none" style={[styles.sheen, circle(size)]}>
      <LinearGradient
        colors={[
          'rgba(255,255,255,0)',
          'rgba(255,255,255,0.13)',
          'rgba(255,255,255,0)',
          'rgba(255,255,255,0)',
          'rgba(255,255,255,0.08)',
          'rgba(255,255,255,0)',
        ]}
        locations={[0.12, 0.26, 0.4, 0.6, 0.74, 0.88]}
        start={{ x: 0, y: 0.1 }}
        end={{ x: 1, y: 0.9 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

/** The grooves cut during the first launch: one colour per picked genre. */
export function useRecordTints(): string[] {
  const genres = usePersonalizationStore((state) => state.initialFavoriteGenres);
  return useMemo(
    () => (genres.length > 0 ? genres.slice(0, 3).map(genreColor) : [colors.accent]),
    [genres]
  );
}

/**
 * Turns while `spinning`, and coasts to a stop from wherever it is instead of
 * freezing or jumping back to its starting angle.
 */
function useSpin(spinning: boolean) {
  const calm = useCalmMotion();
  // A loop that never rests redraws the screen for as long as the song plays.
  const light = useLightEffects();
  const [angle] = useState(() => new Animated.Value(0));
  const turning = useRef(false);
  const run = spinning && !calm && !light;

  useEffect(() => {
    if (!run && !turning.current) return;
    let cancelled = false;
    let loop: Animated.CompositeAnimation | null = null;
    angle.stopAnimation((stoppedAt) => {
      if (cancelled) return;
      // Every lap starts from 0, so the angle it stands at moves to the offset.
      angle.setOffset(stoppedAt % 360);
      angle.setValue(0);
      turning.current = run;
      if (run) {
        loop = Animated.loop(
          Animated.timing(angle, {
            toValue: 360,
            duration: SPIN_MS,
            easing: Easing.linear,
            useNativeDriver: LOOP_ON_NATIVE,
          })
        );
        loop.start();
      } else if (!calm) {
        Animated.timing(angle, {
          toValue: COAST,
          duration: 1100,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: LOOP_ON_NATIVE,
        }).start();
      }
    });
    return () => {
      cancelled = true;
      loop?.stop();
    };
  }, [angle, calm, run]);

  const [rotate] = useState(() =>
    angle.interpolate({ inputRange: [0, 360], outputRange: ['0deg', '360deg'] })
  );
  return rotate;
}

/** A record with a cover as its label, turning while the music plays. */
export const CoverRecord = memo(function CoverRecord({
  uri,
  size,
  spinning,
  tints,
  labelRatio = 0.38,
}: {
  uri?: string | null;
  size: number;
  spinning: boolean;
  tints: readonly string[];
  labelRatio?: number;
}) {
  const rotate = useSpin(spinning);
  const label = Math.round(size * labelRatio);
  const small = size < 80;
  return (
    <View style={circle(size)}>
      <Animated.View renderToHardwareTextureAndroid style={{ transform: [{ rotate }] }}>
        <RecordDisc size={size} grooves={small ? SMALL_GROOVES : GROOVES}>
          {tints.map((tint, index) => (
            <View
              key={`${tint}-${index}`}
              style={[
                centred(size, size * (0.92 - index * (small ? 0.12 : 0.105))),
                {
                  borderWidth: Math.max(1, size * 0.022),
                  borderColor: tint,
                  // The gap in the ring is what makes the turning visible.
                  borderLeftColor: `${tint}40`,
                  transform: [{ rotate: `${index * 67}deg` }],
                },
              ]}
            />
          ))}
          <View style={[styles.label, centred(size, label)]}>
            <Artwork uri={uri} size={label} radius={label / 2} />
          </View>
          <View style={[styles.hole, centred(size, Math.max(4, size * 0.035))]} />
        </RecordDisc>
      </Animated.View>
      <RecordSheen size={size} />
    </View>
  );
});

const SMALL_GROOVES = [0.84];

const styles = StyleSheet.create({
  disc: {
    backgroundColor: '#090B0B',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  groove: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.055)' },
  label: { overflow: 'hidden', backgroundColor: colors.card },
  hole: { backgroundColor: colors.background },
  sheen: { position: 'absolute', overflow: 'hidden' },
});
