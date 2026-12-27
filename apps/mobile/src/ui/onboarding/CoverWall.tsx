import { memo, useEffect, useState } from 'react';
import { Animated, Easing, Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Ionicons from '@react-native-vector-icons/ionicons';
import { sharpArtworkUrl } from '../../api/artwork';
import { deezer } from '../../services/providers/deezer';
import { colors } from '../theme';
import { WALL_TINTS } from './palette';

const COLUMNS = 4;
const GAP = 12;
/** Seconds one cover takes to pass; every column has its own pace. */
const PACE = [7, 9.5, 8, 10.5];

/**
 * The first thing anyone sees: a tilted wall of today's popular covers, drifting
 * up and down past each other. Tapping a cover swaps it for another one. Until
 * the pictures arrive, or without a connection, the tiles stay plain colours.
 */
export function CoverWall({
  visible,
  width,
  height,
  reduceMotion,
}: {
  visible: boolean;
  width: number;
  /** How far down the wall reaches before it has faded into the room. */
  height: number;
  reduceMotion: boolean;
}) {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  const [presence] = useState(() => new Animated.Value(reduceMotion && visible ? 1 : 0));

  useEffect(() => {
    if (reduceMotion) {
      presence.setValue(visible ? 1 : 0);
      if (visible) return;
    }
    const animation = Animated.timing(presence, {
      toValue: visible ? 1 : 0,
      duration: reduceMotion ? 0 : visible ? 900 : 420,
      easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.quad),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => animation.stop();
  }, [presence, reduceMotion, visible]);

  if (!mounted) return null;
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.wall,
        {
          height,
          opacity: presence,
          transform: [
            { translateY: presence.interpolate({ inputRange: [0, 1], outputRange: [-60, 0] }) },
          ],
        },
      ]}
    >
      <Tiles width={width} height={height} reduceMotion={reduceMotion} />
      <LinearGradient
        pointerEvents="none"
        colors={[`${colors.background}99`, `${colors.background}00`]}
        style={[styles.shade, { top: 0, height: 90 }]}
      />
      <LinearGradient
        pointerEvents="none"
        colors={[`${colors.background}00`, `${colors.background}D0`, colors.background]}
        locations={[0, 0.62, 1]}
        style={[styles.shade, { bottom: -1, height: height * 0.52 }]}
      />
    </Animated.View>
  );
}

const Tiles = memo(function Tiles({
  width,
  height,
  reduceMotion,
}: {
  width: number;
  height: number;
  reduceMotion: boolean;
}) {
  const [covers, setCovers] = useState<string[]>([]);
  // How often each place on the wall has been tapped.
  const [swaps, setSwaps] = useState<Record<number, number>>({});

  useEffect(() => {
    let active = true;
    deezer
      .chartTracks(100)
      .then((tracks) => {
        const urls = tracks.filter((track) => !track.explicit).map((track) => track.artworkUrl);
        if (active) setCovers([...new Set(urls.filter((url): url is string => !!url))]);
      })
      .catch(() => {
        // The coloured tiles are a complete picture on their own.
      });
    return () => {
      active = false;
    };
  }, []);

  // Wider and taller than the screen, so the tilt never shows a corner.
  const size = Math.min(150, width * 0.31);
  const wallWidth = COLUMNS * size + (COLUMNS - 1) * GAP;
  const wallHeight = height * 1.25;
  const rows = Math.ceil(wallHeight / (size + GAP));
  const places = COLUMNS * rows;

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        left: (width - wallWidth) / 2,
        top: (height - wallHeight) / 2,
        width: wallWidth,
        height: wallHeight,
        flexDirection: 'row',
        gap: GAP,
        transform: [{ rotate: '-11deg' }],
      }}
    >
      {Array.from({ length: COLUMNS }, (_, column) => (
        <Drift
          key={column}
          distance={rows * (size + GAP)}
          duration={rows * PACE[column] * 1000}
          down={column % 2 === 1}
          reduceMotion={reduceMotion}
        >
          {Array.from({ length: rows * 2 }, (__, index) => {
            const spot = (index % rows) * COLUMNS + column;
            const pick = spot + (swaps[spot] ?? 0) * places;
            return (
              <Cover
                key={index}
                size={size}
                tint={WALL_TINTS[(spot * 5 + column) % WALL_TINTS.length]}
                uri={covers.length > 0 ? covers[pick % covers.length] : undefined}
                reduceMotion={reduceMotion}
                onSwap={() =>
                  setSwaps((current) => ({ ...current, [spot]: (current[spot] ?? 0) + 1 }))
                }
              />
            );
          })}
        </Drift>
      ))}
    </View>
  );
});

/** A column that holds its covers twice, so it can loop without a seam. */
function Drift({
  distance,
  duration,
  down,
  reduceMotion,
  children,
}: {
  distance: number;
  duration: number;
  down: boolean;
  reduceMotion: boolean;
  children: React.ReactNode;
}) {
  const [travel] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduceMotion) return;
    travel.setValue(0);
    const loop = Animated.loop(
      Animated.timing(travel, {
        toValue: 1,
        duration,
        easing: Easing.linear,
        // react-native-web plays a native-driven timing loop only once.
        useNativeDriver: Platform.OS !== 'web',
      })
    );
    loop.start();
    return () => loop.stop();
  }, [duration, reduceMotion, travel]);

  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        gap: GAP,
        transform: [
          {
            translateY: travel.interpolate({
              inputRange: [0, 1],
              outputRange: down ? [-distance, 0] : [0, -distance],
            }),
          },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}

function Cover({
  size,
  tint,
  uri,
  reduceMotion,
  onSwap,
}: {
  size: number;
  tint: string;
  uri?: string;
  reduceMotion: boolean;
  onSwap: () => void;
}) {
  const [scale] = useState(() => new Animated.Value(1));
  const [shown] = useState(() => new Animated.Value(0));

  const swap = () => {
    if (reduceMotion) {
      onSwap();
      return;
    }
    Animated.timing(scale, { toValue: 0.6, duration: 110, useNativeDriver: true }).start(() => {
      onSwap();
      Animated.spring(scale, {
        toValue: 1,
        friction: 4,
        tension: 110,
        useNativeDriver: true,
      }).start();
    });
  };

  return (
    <Pressable onPress={swap} accessible={false} focusable={false}>
      <Animated.View style={[styles.cover, { width: size, height: size, transform: [{ scale }] }]}>
        <LinearGradient
          colors={[tint, `${tint}55`]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[StyleSheet.absoluteFill, styles.plain]}
        >
          <Ionicons name="musical-note" size={size * 0.3} color="rgba(0,0,0,0.28)" />
        </LinearGradient>
        {uri ? (
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: shown }]}>
            <Image
              source={{ uri: sharpArtworkUrl(uri, size) }}
              fadeDuration={0}
              onLoad={() =>
                Animated.timing(shown, {
                  toValue: 1,
                  duration: reduceMotion ? 0 : 450,
                  useNativeDriver: true,
                }).start()
              }
              style={{ width: size, height: size }}
            />
          </Animated.View>
        ) : null}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wall: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  shade: { position: 'absolute', left: 0, right: 0 },
  cover: { borderRadius: 14, overflow: 'hidden', backgroundColor: colors.surface },
  plain: { alignItems: 'center', justifyContent: 'center' },
});
