import { memo } from 'react';
import { View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors, pageGutter, radii, spacing } from '../theme';
import { Springy } from './Motion';
import { Sleeve, SLEEVE_OUT } from './Sleeve';
import { Text } from './Text';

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
  const { width } = useWindowDimensions();
  const size = Math.round(Math.min((width - pageGutter * 2) / (1 + SLEEVE_OUT), 230));

  return (
    <View style={{ gap: spacing.md }}>
      <Springy
        onPress={onPress}
        label={`${title}. ${description ?? ''}`}
        give={0.97}
        outerStyle={{ alignSelf: 'flex-start' }}
        style={{ width: size * (1 + SLEEVE_OUT), height: size }}
      >
        <Sleeve uri={artworkUri} size={size} playing={playing} visible={visible} />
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
