import { memo } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { LinearGradient } from 'react-native-linear-gradient';
import { sharpArtworkUrl } from '../../api/artwork';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { IconButton } from '../components/Buttons';
import { Rise } from '../components/Motion';
import { Text } from '../components/Text';
import { heroNameSize } from '../screens/artistHubModel';
import { colors, pageGutter, spacing } from '../theme';

const BAR_BUTTON = { size: 44, background: 'rgba(0,0,0,0.42)' } as const;

/** The photo with the name on it. It moves slower than the page that covers it. */
export const ArtistHero = memo(function ArtistHero({
  name,
  photo,
  facts,
  width,
  height,
  sides,
  scrollY,
}: {
  name: string;
  photo?: string;
  facts: string;
  width: number;
  height: number;
  sides: { left: number; right: number };
  scrollY: Animated.Value;
}) {
  const calm = useCalmMotion();
  const nameSize = heroNameSize(width);
  const drift = calm
    ? undefined
    : {
        transform: [
          {
            translateY: scrollY.interpolate({
              inputRange: [0, height],
              outputRange: [0, height * 0.35],
              extrapolate: 'clamp',
            }),
          },
        ],
      };
  return (
    <View
      style={{
        height,
        overflow: 'hidden',
        // The photo reaches both edges; the words on it do not.
        marginLeft: -sides.left,
        marginRight: -sides.right,
      }}
    >
      {photo ? (
        <Animated.Image
          source={{ uri: sharpArtworkUrl(photo, Math.max(width, height)) }}
          style={[StyleSheet.absoluteFill, drift]}
          resizeMode="cover"
          accessibilityLabel={`${name} photo`}
        />
      ) : (
        <LinearGradient colors={['#143D28', colors.background]} style={StyleSheet.absoluteFill}>
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="mic" size={72} color="rgba(255,255,255,0.16)" />
          </View>
        </LinearGradient>
      )}
      <LinearGradient
        colors={[
          'rgba(11,15,14,0.28)',
          'rgba(11,15,14,0)',
          'rgba(11,15,14,0.7)',
          colors.background,
        ]}
        locations={[0, 0.3, 0.74, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <Rise
        style={{
          position: 'absolute',
          left: sides.left + pageGutter,
          right: sides.right + pageGutter,
          bottom: spacing.xs,
        }}
      >
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          adjustsFontSizeToFit
          style={{
            fontSize: nameSize,
            lineHeight: Math.round(nameSize * 1.06),
            fontWeight: '900',
            letterSpacing: -1.8,
            textShadowColor: 'rgba(0,0,0,0.5)',
            textShadowOffset: { width: 0, height: 2 },
            textShadowRadius: 14,
          }}
        >
          {name}
        </Text>
        {/* Kept free while the facts load, so that the name stays where it is. */}
        <Text
          numberOfLines={1}
          style={{
            marginTop: 6,
            minHeight: 22,
            fontSize: 15,
            lineHeight: 22,
            fontWeight: '600',
            color: 'rgba(255,255,255,0.86)',
          }}
        >
          {facts}
        </Text>
      </Rise>
    </View>
  );
});

/** Stays at the top. The name appears in it once the large one is gone. */
export function ArtistTopBar({
  name,
  heroHeight,
  top,
  sides,
  scrollY,
  onBack,
  onShare,
  onMore,
}: {
  name: string;
  heroHeight: number;
  top: number;
  sides: { left: number; right: number };
  scrollY: Animated.Value;
  onBack: () => void;
  onShare: () => void;
  onMore: () => void;
}) {
  const past = scrollY.interpolate({
    inputRange: [heroHeight - top - 120, heroHeight - top - 60],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0 }} pointerEvents="box-none">
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, opacity: past }]}
      />
      <View
        pointerEvents="box-none"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.xs,
          paddingTop: top + spacing.xs,
          paddingBottom: spacing.xs,
          paddingLeft: sides.left + spacing.md,
          paddingRight: sides.right + spacing.md,
        }}
      >
        <IconButton icon="chevron-back" label="Back" {...BAR_BUTTON} onPress={onBack} />
        <Animated.View pointerEvents="none" style={{ flex: 1, opacity: past }} aria-hidden>
          <Text numberOfLines={1} style={{ fontSize: 18, lineHeight: 24, fontWeight: '800' }}>
            {name}
          </Text>
        </Animated.View>
        <IconButton icon="share-outline" label="Share artist" {...BAR_BUTTON} onPress={onShare} />
        <IconButton
          icon="ellipsis-horizontal"
          label="More artist options"
          {...BAR_BUTTON}
          onPress={onMore}
        />
      </View>
    </View>
  );
}
