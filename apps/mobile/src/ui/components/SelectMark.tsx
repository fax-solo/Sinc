import { useEffect, useState } from 'react';
import { Animated, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { colors } from '../theme';
import { circle } from './Record';

const SIZE = 28;

/** An empty dish that a green check pops into. */
export function SelectMark({ selected }: { selected: boolean }) {
  const calm = useCalmMotion();
  const [fill] = useState(() => new Animated.Value(selected ? 1 : 0));
  useEffect(() => {
    if (calm) {
      fill.setValue(selected ? 1 : 0);
      return;
    }
    const animation = Animated.spring(fill, {
      toValue: selected ? 1 : 0,
      friction: selected ? 5 : 9,
      tension: 190,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [calm, fill, selected]);

  return (
    <View style={[circle(SIZE), { marginRight: 4, backgroundColor: colors.glassStrong }]}>
      <Animated.View
        style={[
          circle(SIZE),
          {
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.accent,
            opacity: fill.interpolate({
              inputRange: [0, 0.4],
              outputRange: [0, 1],
              extrapolate: 'clamp',
            }),
            transform: [{ scale: fill }],
          },
        ]}
      >
        <Ionicons name="checkmark" size={18} color={colors.onAccent} />
      </Animated.View>
    </View>
  );
}
