import type { ReactNode } from 'react';
import { View } from 'react-native';
import { spacing } from '../theme';
import { RoundPlayButton } from './Buttons';
import { Springy } from './Motion';
import { MiniSleeve } from './Sleeve';
import { Text } from './Text';

const COVER = 124;

/** The one answer search is most sure about, large enough to hit blind. */
export function TopResult({
  title,
  subtitle,
  artworkUri,
  round,
  playing = false,
  onPress,
  onPlay,
  children,
}: {
  title: string;
  subtitle: string;
  artworkUri?: string | null;
  /** For people. */
  round?: boolean;
  playing?: boolean;
  onPress: () => void;
  onPlay?: () => void;
  /** Buttons beside Play. */
  children?: ReactNode;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Springy onPress={onPress} label={`Open ${title}`} give={0.95}>
        <MiniSleeve uri={artworkUri} size={COVER} round={round} />
      </Springy>
      <View style={{ flex: 1, gap: spacing.sm, marginLeft: round ? -spacing.md : 0 }}>
        <View>
          <Text
            onPress={onPress}
            numberOfLines={2}
            style={{ fontSize: 24, lineHeight: 28, fontWeight: '900', letterSpacing: -0.8 }}
          >
            {title}
          </Text>
          <Text numberOfLines={1} style={{ marginTop: 2, color: 'rgba(255,255,255,0.78)' }}>
            {subtitle}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          {onPlay ? (
            <RoundPlayButton
              playing={playing}
              onPress={onPlay}
              size={48}
              label={`${playing ? 'Pause' : 'Play'} ${title}`}
            />
          ) : null}
          {children}
        </View>
      </View>
    </View>
  );
}
