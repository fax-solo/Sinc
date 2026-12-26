import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder } from 'react-native';

/** Sideways travel that counts as "the next one, please". */
const SKIP_DISTANCE = 64;
const SKIP_SPEED = 0.45;

/**
 * Lets a cover be flicked away: left for the next song, right for the previous
 * one. `drag` follows the finger and always springs back to rest, so nothing is
 * left hanging when there is no other song.
 */
export function useSwipeSkip(onNext: () => void, onPrevious: () => void) {
  const [drag] = useState(() => new Animated.Value(0));
  const actions = useRef({ onNext, onPrevious });
  useEffect(() => {
    actions.current = { onNext, onPrevious };
  }, [onNext, onPrevious]);

  const pan = useMemo(() => {
    const settle = () => {
      Animated.spring(drag, {
        toValue: 0,
        friction: 7,
        tension: 60,
        useNativeDriver: true,
      }).start();
    };
    // Handlers only read the ref once a finger is down.
    // eslint-disable-next-line react-hooks/refs
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_event, { dx, dy }) =>
        Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.6,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_event, { dx }) => drag.setValue(dx * 0.85),
      onPanResponderRelease: (_event, { dx, vx }) => {
        const far = Math.abs(dx) > SKIP_DISTANCE;
        const flicked = Math.abs(vx) > SKIP_SPEED && Math.sign(vx) === Math.sign(dx);
        if (far || flicked) {
          if (dx < 0) actions.current.onNext();
          else actions.current.onPrevious();
        }
        settle();
      },
      onPanResponderTerminate: settle,
    });
  }, [drag]);

  return { drag, panHandlers: pan.panHandlers };
}
