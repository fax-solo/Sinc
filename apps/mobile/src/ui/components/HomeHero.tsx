import { memo, useEffect, useState } from 'react';
import { Animated, View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { colors, pageGutter, radii, spacing } from '../theme';
import { Artwork } from './Artwork';
import { Springy } from './Motion';
import { CoverRecord, useRecordTints } from './Record';
import { Text } from './Text';

const RECORD_RATIO = 0.94;
/** How far the record sticks out at rest and while playing, in sleeve widths. */
const REST = 0.26;
const OUT = 0.56;

/**
 * The one thing Home suggests first: a sleeve with its record already half out.
 * Playing it pulls the record further and sets it turning.
 */
export const HomeHero = memo(function HomeHero({
  eyebrow,
  title,
  description,
  artworkUri,
  playing,
  visible,
  onPress,
  onPlay,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  artworkUri?: string | null;
  playing: boolean;
  /** False while another screen covers Home. */
  visible: boolean;
  onPress: () => void;
  onPlay: () => void;
}) {
  const calm = useCalmMotion();
  const tints = useRecordTints();
  const { width } = useWindowDimensions();
  const size = Math.round(Math.min((width - pageGutter * 2) / (1 + OUT), 230));
  const record = size * RECORD_RATIO;

  const [pull] = useState(() => new Animated.Value(0));
  const out = playing ? 1 : REST / OUT;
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
    <View style={{ gap: spacing.md }}>
      <Springy
        onPress={onPress}
        label={`${title}. ${description ?? ''}`}
        give={0.97}
        outerStyle={{ alignSelf: 'flex-start' }}
        style={{ width: size * (1 + OUT), height: size }}
      >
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
                  outputRange: [0, size * OUT],
                }),
              },
            ],
          }}
        >
          <CoverRecord uri={artworkUri} size={record} spinning={playing && visible} tints={tints} />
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
            uri={artworkUri}
            size={size}
            radius={10}
            style={{ borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}
          />
        </View>
      </Springy>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong" style={{ color: colors.accentBright }}>
            {eyebrow}
          </Text>
          <Text
            numberOfLines={2}
            style={{ fontSize: 28, lineHeight: 32, fontWeight: '900', letterSpacing: -0.9 }}
          >
            {title}
          </Text>
          {description ? (
            <Text
              numberOfLines={2}
              style={{ marginTop: 3, color: 'rgba(255,255,255,0.78)', lineHeight: 19 }}
            >
              {description}
            </Text>
          ) : null}
        </View>
        <Springy
          onPress={onPlay}
          label={`${playing ? 'Pause' : 'Play'} ${title}`}
          give={0.9}
          style={{
            height: 56,
            // Same width for both words, so the title beside it stays put.
            minWidth: 120,
            justifyContent: 'center',
            paddingRight: 4,
            borderRadius: radii.full,
            backgroundColor: colors.accent,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Ionicons name={playing ? 'pause' : 'play'} size={22} color={colors.onAccent} />
          <Text style={{ fontSize: 16, lineHeight: 22, fontWeight: '800', color: colors.onAccent }}>
            {playing ? 'Pause' : 'Play'}
          </Text>
        </Springy>
      </View>
    </View>
  );
});
