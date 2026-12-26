import type { ComponentProps, ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors, radii, spacing } from '../theme';
import { GlassButton } from './Buttons';
import { Springy } from './Motion';
import { MiniSleeve } from './Sleeve';
import { Text } from './Text';

/** A playlist, album or person in a list. Songs use SongRow. */
export function MediaRow({
  title,
  subtitle,
  artworkUri,
  round,
  onPress,
  onMore,
}: {
  title: string;
  subtitle: string;
  artworkUri?: string | null;
  /** For people. */
  round?: boolean;
  onPress: () => void;
  onMore?: () => void;
}) {
  return (
    <Springy
      onPress={onPress}
      label={`${title}, ${subtitle}`}
      give={0.98}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingVertical: 8,
      }}
    >
      <MiniSleeve uri={artworkUri} round={round} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyLarge" numberOfLines={1} style={{ fontWeight: '700' }}>
          {title}
        </Text>
        <Text variant="small" numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      {onMore ? (
        <Pressable
          onPress={(event) => {
            event.stopPropagation();
            onMore();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={`More options for ${title}`}
          style={({ pressed }) => ({ padding: 6, opacity: pressed ? 0.5 : 1 })}
        >
          <Ionicons name="ellipsis-vertical" size={18} color={colors.textMuted} />
        </Pressable>
      ) : (
        <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
      )}
    </Springy>
  );
}

/** Play, shuffle and select, above any list of songs. */
export function PlayActions({
  onPlay,
  onShuffle,
  selecting,
  onSelect,
  children,
}: {
  onPlay: () => void;
  onShuffle: () => void;
  selecting?: boolean;
  onSelect?: () => void;
  children?: ReactNode;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
      <Springy
        onPress={onPlay}
        label="Play all"
        give={0.92}
        style={{
          height: 48,
          paddingLeft: 18,
          paddingRight: 24,
          borderRadius: radii.full,
          backgroundColor: colors.accent,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
        }}
      >
        <Ionicons name="play" size={20} color={colors.onAccent} />
        <Text style={{ fontSize: 16, lineHeight: 22, fontWeight: '800', color: colors.onAccent }}>
          Play
        </Text>
      </Springy>
      <GlassButton icon="shuffle" label="Shuffle" size={48} onPress={onShuffle} />
      {children}
      <View style={{ flex: 1 }} />
      {onSelect ? (
        <PillButton label={selecting ? 'Done' : 'Select'} active={selecting} onPress={onSelect} />
      ) : null}
    </View>
  );
}

/** The small glass pill that sits beside a heading. */
export function PillButton({
  label,
  onPress,
  accessibilityLabel,
  active,
  danger,
}: {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
  active?: boolean;
  danger?: boolean;
}) {
  return (
    <Springy
      onPress={onPress}
      label={accessibilityLabel ?? label}
      hitSlop={8}
      style={{
        paddingHorizontal: 13,
        paddingVertical: 7,
        borderRadius: radii.full,
        backgroundColor: active ? colors.accentSoft : colors.glassStrong,
      }}
    >
      <Text
        variant="small"
        style={{
          color: danger ? colors.error : active ? colors.accentBright : colors.text,
          fontWeight: '700',
        }}
      >
        {label}
      </Text>
    </Springy>
  );
}

/** A quiet line of news on a pane of glass: offline, partial results, hints. */
export function Notice({
  icon = 'information-circle',
  children,
  tone = 'neutral',
}: {
  icon?: ComponentProps<typeof Ionicons>['name'];
  children: ReactNode;
  tone?: 'neutral' | 'accent';
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderRadius: radii.lg,
        backgroundColor: tone === 'accent' ? colors.accentSoft : colors.glass,
      }}
    >
      <Ionicons
        name={icon}
        size={18}
        color={tone === 'accent' ? colors.accentBright : colors.textSecondary}
      />
      <Text variant="small" style={{ flex: 1, lineHeight: 18, color: colors.text }}>
        {children}
      </Text>
    </View>
  );
}
