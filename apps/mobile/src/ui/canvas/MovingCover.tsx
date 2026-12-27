/**
 * What a song without a video shows in its place: the cover, drifting and
 * growing so slowly that it feels alive without drawing attention.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { sharpArtworkUrl } from '../../api/artwork';
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { usePageSize } from '../../hooks/usePageSize';
import { LOOP_ON_NATIVE } from '../components/Motion';
import { uprightHeight } from './canvasFrame';

const ROUND_MS = 26_000;

interface MovingCoverProps {
  uri: string;
  playing: boolean;
  /** The color (#rrggbb) of the page behind it. */
  ground: string;
  children?: ReactNode;
}

export function MovingCover({ uri, playing, ground, children }: MovingCoverProps) {
  const page = usePageSize();
  const choice = useDisplayPreferences((state) => state.canvasFrame);
  const height = uprightHeight(page, null, choice) ?? page.height;
  const [drift] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!playing) return;
    const move = (toValue: number) =>
      Animated.timing(drift, {
        toValue,
        duration: ROUND_MS / 2,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: LOOP_ON_NATIVE,
      });
    const loop = Animated.loop(Animated.sequence([move(1), move(0)]));
    loop.start();
    return () => loop.stop();
  }, [drift, playing]);

  const between = (from: number, to: number) =>
    drift.interpolate({ inputRange: [0, 1], outputRange: [from, to] });

  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { opacity: fade, backgroundColor: ground }]}
    >
      <View style={[styles.window, { height }]}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              transform: [
                { scale: between(1.06, 1.2) },
                { translateX: between(-page.width * 0.02, page.width * 0.03) },
                { translateY: between(height * 0.015, -height * 0.025) },
              ],
            },
          ]}
        >
          <Image
            source={{ uri: sharpArtworkUrl(uri, Math.max(page.width, height)) }}
            resizeMode="cover"
            fadeDuration={0}
            onLoad={() =>
              Animated.timing(fade, { toValue: 1, duration: 900, useNativeDriver: true }).start()
            }
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
        {height < page.height ? (
          <LinearGradient
            colors={[`${ground}00`, `${ground}8C`, ground]}
            locations={[0, 0.55, 1]}
            style={[styles.end, { height: height * 0.45 + 1 }]}
          />
        ) : null}
      </View>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  window: { overflow: 'hidden' },
  end: { position: 'absolute', left: 0, right: 0, bottom: -1 },
});
