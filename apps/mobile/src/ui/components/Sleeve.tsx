import { memo, useEffect, useState } from 'react';
import { Animated, View } from 'react-native';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { colors } from '../theme';
import { Artwork } from './Artwork';
import { CoverRecord, RecordDisc, useRecordTints } from './Record';

const RECORD_RATIO = 0.94;
/** How far the record sticks out at rest and while playing, in sleeve widths. */
export const SLEEVE_REST = 0.26;
export const SLEEVE_OUT = 0.56;

/**
 * A cover with its record half out. Playing pulls the record further and sets
 * it turning. The box is as wide as the record ever reaches.
 */
export const Sleeve = memo(function Sleeve({
  uri,
  size,
  playing,
  visible = true,
  label,
}: {
  uri?: string | null;
  size: number;
  playing: boolean;
  /** False while another screen covers this one. */
  visible?: boolean;
  label?: string;
}) {
  const calm = useCalmMotion();
  const tints = useRecordTints();
  const record = size * RECORD_RATIO;
  const [pull] = useState(() => new Animated.Value(0));
  const out = playing ? 1 : SLEEVE_REST / SLEEVE_OUT;

  useEffect(() => {
    if (calm) {
      pull.setValue(out);
      return;
    }
    // Comes out of the sleeve on arrival, then further when the music starts.
    const animation = Animated.spring(pull, {
      toValue: out,
      friction: 7,
      tension: 34,
      delay: 160,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [calm, out, pull]);

  return (
    <View style={{ width: size * (1 + SLEEVE_OUT), height: size }}>
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: 'absolute',
          left: size * (1 - RECORD_RATIO),
          top: (size - record) / 2,
          transform: [
            {
              translateX: pull.interpolate({
                inputRange: [0, 1],
                outputRange: [0, size * SLEEVE_OUT],
              }),
            },
          ],
        }}
      >
        <CoverRecord uri={uri} size={record} spinning={playing && visible} tints={tints} />
      </Animated.View>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: 10,
          backgroundColor: colors.background,
          shadowColor: '#000',
          shadowOpacity: 0.5,
          shadowRadius: 20,
          shadowOffset: { width: 6, height: 10 },
          elevation: 12,
        }}
      >
        <Artwork
          uri={uri}
          size={size}
          radius={10}
          accessibilityLabel={label}
          style={{ borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}
        />
      </View>
    </View>
  );
});

const MINI_GROOVES = [0.92, 0.82];

/** The same idea at list size: a still record showing beside its sleeve. */
export function MiniSleeve({
  uri,
  size = 58,
  round = false,
}: {
  uri?: string | null;
  size?: number;
  /** People have portraits, not sleeves. */
  round?: boolean;
}) {
  const peek = Math.round(size * 0.16);
  return (
    <View style={{ width: size + peek, height: size }}>
      {round ? null : (
        <View style={{ position: 'absolute', left: peek + size * 0.06, top: size * 0.03 }}>
          <RecordDisc size={size * 0.94} grooves={MINI_GROOVES} />
        </View>
      )}
      <Artwork uri={uri} size={size} radius={round ? size / 2 : 6} />
    </View>
  );
}
