import { memo, useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import type { CanonicalTrack } from '@sinc/shared';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { Artwork } from './Artwork';
import { useSwipeSkip } from './useSwipeSkip';

interface Scene {
  track: CanonicalTrack;
  index: number;
  leaving: CanonicalTrack | null;
  /** 1 when moving on in the queue, -1 when going back. */
  direction: 1 | -1;
  /** 0 when the new cover starts coming in, 1 once it has arrived. */
  swap: Animated.Value;
}

const MAX_COVER = 400;
/** Below this a cover is decoration nobody can read. */
const MIN_COVER = 84;

/**
 * The cover of the song that is on. A new song pushes the old cover away, and
 * so does a sideways flick.
 */
export function CoverStage({
  track,
  index,
  width,
  height,
  onNext,
  onPrevious,
  hidden = false,
}: {
  track: CanonicalTrack;
  index: number;
  width: number;
  height: number;
  onNext: () => void;
  onPrevious: () => void;
  /** The Canvas has taken over: only the swipe stays. */
  hidden?: boolean;
}) {
  const calm = useCalmMotion();
  const { drag, panHandlers } = useSwipeSkip(onNext, onPrevious);
  const [scene, setScene] = useState<Scene>(() => ({
    track,
    index,
    leaving: null,
    direction: 1,
    swap: new Animated.Value(1),
  }));
  if (scene.track.id !== track.id) {
    setScene({
      track,
      index,
      leaving: calm ? null : scene.track,
      direction: index >= scene.index ? 1 : -1,
      swap: new Animated.Value(calm ? 1 : 0),
    });
  } else if (scene.index !== index) {
    // The queue around the song changed; the song itself did not.
    setScene({ ...scene, index });
  }

  const [presence] = useState(() => new Animated.Value(hidden ? 0 : 1));
  useEffect(() => {
    const animation = Animated.timing(presence, {
      toValue: hidden ? 0 : 1,
      duration: 480,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [hidden, presence]);

  const { swap } = scene;
  useEffect(() => {
    const animation = Animated.timing(swap, {
      toValue: 1,
      duration: 460,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setScene((now) => (now.swap === swap ? { ...now, leaving: null } : now));
    });
    return () => animation.stop();
  }, [swap]);

  const size = coverSizeIn(width, height);
  if (size < MIN_COVER) return null;

  const travel = (width + size) / 2 + 40;
  const layers = scene.leaving ? [scene.leaving, scene.track] : [scene.track];
  return (
    <Animated.View
      {...panHandlers}
      style={[
        styles.stage,
        {
          width,
          height,
          transform: [
            { translateX: drag },
            {
              rotate: drag.interpolate({
                inputRange: [-300, 300],
                outputRange: ['-7deg', '7deg'],
              }),
            },
          ],
        },
      ]}
    >
      {layers.map((item) => {
        const arriving = item === scene.track;
        const from = arriving ? travel * scene.direction : 0;
        const to = arriving ? 0 : -travel * scene.direction;
        return (
          <Animated.View
            key={item.id}
            pointerEvents={arriving ? 'auto' : 'none'}
            accessibilityElementsHidden={!arriving || hidden}
            importantForAccessibility={arriving && !hidden ? 'auto' : 'no-hide-descendants'}
            style={{
              position: 'absolute',
              opacity: presence,
              transform: [
                { translateX: swap.interpolate({ inputRange: [0, 1], outputRange: [from, to] }) },
              ],
            }}
          >
            <Cover track={arriving ? track : item} size={size} />
          </Animated.View>
        );
      })}
    </Animated.View>
  );
}

/** How wide the cover is on a stage of this size. */
export const coverSizeIn = (width: number, height: number): number =>
  Math.floor(Math.min(width, height, MAX_COVER));

const Cover = memo(function Cover({ track, size }: { track: CanonicalTrack; size: number }) {
  return (
    <View style={[styles.cover, { width: size, height: size }]}>
      <Artwork
        uri={track.artworkUrl}
        size={size}
        radius={COVER_RADIUS}
        accessibilityLabel={`${track.title} artwork`}
      />
      <View pointerEvents="none" style={styles.edge} />
    </View>
  );
});

const COVER_RADIUS = 14;

const styles = StyleSheet.create({
  stage: { alignItems: 'center', justifyContent: 'center' },
  cover: {
    borderRadius: COVER_RADIUS,
    backgroundColor: '#0B0F0E',
    shadowColor: '#000',
    shadowOpacity: 0.55,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 14 },
    elevation: 14,
  },
  edge: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: COVER_RADIUS,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
});
