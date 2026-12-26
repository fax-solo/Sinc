import { memo, useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Ionicons from '@react-native-vector-icons/ionicons';
import { LOOP_ON_NATIVE } from '../components/Motion';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { RecordDisc, RecordSheen, centred, circle } from '../components/Record';
import { colors } from '../theme';
import { genreColor } from './palette';

const LABEL_RATIO = 0.36;
const SPIN_MS = 9000;

/**
 * The record the whole flow is about. Everything on it turns except the light
 * reflection, which stays put like it does on a real one. Only transforms and
 * opacity animate, so it runs on the native driver.
 */
export const Vinyl = memo(function Vinyl({
  size,
  genres,
  avatar,
  turn,
  reduceMotion,
}: {
  size: number;
  genres: readonly string[];
  avatar: { id: string; uri?: string } | null;
  turn: Animated.Value;
  reduceMotion: boolean;
}) {
  const [spin] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (reduceMotion) return;
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 360,
        duration: SPIN_MS,
        easing: Easing.linear,
        useNativeDriver: LOOP_ON_NATIVE,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [reduceMotion, spin]);

  const [rotate] = useState(() =>
    Animated.add(spin, turn).interpolate({
      inputRange: [0, 360],
      outputRange: ['0deg', '360deg'],
    })
  );
  const label = size * LABEL_RATIO;

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={
        genres.length > 0 ? `Your record: ${genres.join(', ')}` : 'A vinyl record'
      }
      style={{ width: size, height: size }}
    >
      <Animated.View style={{ transform: [{ rotate }] }}>
        <RecordDisc size={size}>
          {genres.map((genre, index) => (
            <GenreGroove
              key={genre}
              size={size}
              index={index}
              color={genreColor(genre)}
              reduceMotion={reduceMotion}
            />
          ))}
          <View style={[styles.label, centred(size, label)]}>
            {avatar ? (
              <ProfileAvatar size={label} avatarId={avatar.id} customAvatarUri={avatar.uri ?? ''} />
            ) : (
              <LinearGradient
                colors={[colors.accentBright, '#12A849']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={[circle(label), styles.centre]}
              >
                <Ionicons
                  name="musical-notes"
                  size={label * 0.34}
                  color={colors.onAccent}
                  style={{ marginBottom: label * 0.36 }}
                />
              </LinearGradient>
            )}
          </View>
          <View style={[styles.hole, centred(size, size * 0.035)]} />
        </RecordDisc>
      </Animated.View>

      <RecordSheen size={size} />
    </View>
  );
});

/** A coloured groove that closes in on the record as if it is being cut. */
function GenreGroove({
  size,
  index,
  color,
  reduceMotion,
}: {
  size: number;
  index: number;
  color: string;
  reduceMotion: boolean;
}) {
  const [cut] = useState(() => new Animated.Value(reduceMotion ? 1 : 0));
  useEffect(() => {
    if (reduceMotion) return;
    const animation = Animated.spring(cut, {
      toValue: 1,
      friction: 6,
      tension: 60,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [cut, reduceMotion]);

  const diameter = size * (0.92 - index * 0.105);
  return (
    <Animated.View
      style={[
        centred(size, diameter),
        {
          borderWidth: size * 0.024,
          borderColor: color,
          // The gap in the ring is what makes the turning visible.
          borderLeftColor: `${color}55`,
          opacity: cut.interpolate({
            inputRange: [0, 1],
            outputRange: [0, 1],
            extrapolate: 'clamp',
          }),
          transform: [
            { rotate: `${index * 67}deg` },
            { scale: cut.interpolate({ inputRange: [0, 1], outputRange: [1.35, 1] }) },
          ],
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  label: { overflow: 'hidden', backgroundColor: colors.card },
  hole: { backgroundColor: colors.background },
  centre: { alignItems: 'center', justifyContent: 'center' },
});
