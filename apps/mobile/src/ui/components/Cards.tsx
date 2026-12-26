import { memo, type ComponentProps, type ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { LinearGradient } from 'react-native-linear-gradient';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors, radii, spacing } from '../theme';
import { Text } from './Text';
import { Artwork } from './Artwork';
import { Springy } from './Motion';
import { RecordDisc } from './Record';

export function SectionRail({
  children,
  contentContainerStyle,
  bleed = 0,
}: {
  children: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** Page gutter to scroll through, so cards leave at the screen's edge. */
  bleed?: number;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -bleed }}
      contentContainerStyle={[
        { gap: spacing.sm, paddingLeft: bleed, paddingRight: spacing.lg },
        contentContainerStyle,
      ]}
    >
      {children}
    </ScrollView>
  );
}

/** How much of the record shows beside a sleeve in a rail. */
const PEEK_RATIO = 0.13;
const PEEK_GROOVES = [0.94, 0.87, 0.8];

interface CardShellProps {
  onPress: () => void;
  accessibilityLabel: string;
  children: ReactNode;
  width: number;
}

function CardShell({ onPress, accessibilityLabel, children, width }: CardShellProps) {
  return (
    <Springy onPress={onPress} label={accessibilityLabel} give={0.95} style={{ width }}>
      {children}
    </Springy>
  );
}

function Caption({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <View style={{ gap: 3, marginTop: 9 }}>
      <Text variant="bodyStrong" numberOfLines={2}>
        {title}
      </Text>
      {subtitle ? (
        <Text variant="small" numberOfLines={2} style={{ lineHeight: 16 }}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

export const MediaCard = memo(function MediaCard({
  title,
  subtitle,
  artworkUri,
  onPress,
  width = 150,
  size = 150,
  radius = radii.md,
  circular = false,
  kind,
  current = false,
}: {
  title: string;
  subtitle?: string;
  artworkUri?: string | null;
  onPress: () => void;
  width?: number;
  size?: number;
  radius?: number;
  circular?: boolean;
  /** `record` opens a collection, `song` plays at once. */
  kind?: 'record' | 'song';
  /** This is the song that is on right now. */
  current?: boolean;
}) {
  const peek = kind === 'record' ? Math.round(size * PEEK_RATIO) : 0;
  return (
    <CardShell onPress={onPress} accessibilityLabel={title} width={width + peek}>
      {peek > 0 ? (
        <View style={{ position: 'absolute', left: peek + size * 0.06, top: size * 0.03 }}>
          <RecordDisc size={size * 0.94} grooves={PEEK_GROOVES} />
        </View>
      ) : null}
      <View style={{ width: size, height: size }}>
        <Artwork
          uri={artworkUri}
          size={size}
          radius={circular ? size / 2 : kind === 'record' ? radii.xs : radius}
          accessibilityLabel={`${title} artwork`}
        />
        {kind === 'song' ? (
          <View style={[styles.playBadge, current && { backgroundColor: colors.accent }]}>
            <Ionicons
              name={current ? 'volume-high' : 'play'}
              size={16}
              color={current ? colors.onAccent : colors.white}
              style={current ? undefined : { marginLeft: 2 }}
            />
          </View>
        ) : null}
      </View>
      <View style={{ width }}>
        <Caption title={title} subtitle={subtitle} />
      </View>
    </CardShell>
  );
});

export const ArtistCard = memo(function ArtistCard({
  name,
  artworkUri,
  onPress,
}: {
  name: string;
  artworkUri?: string | null;
  onPress: () => void;
}) {
  return (
    <CardShell onPress={onPress} accessibilityLabel={name} width={112}>
      <Artwork uri={artworkUri} size={112} radius={56} accessibilityLabel={`${name} photo`} />
      <Text variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8 }}>
        {name}
      </Text>
      <Text variant="caption">Artist</Text>
    </CardShell>
  );
});

export function CategoryTile({
  title,
  subtitle,
  colors: tileColors,
  icon,
  onPress,
}: {
  title: string;
  subtitle?: string;
  colors: [string, string];
  icon: ReactNode;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 92,
        borderRadius: radii.lg,
        overflow: 'hidden',
        opacity: pressed ? 0.82 : 1,
      })}
    >
      <LinearGradient
        colors={tileColors}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{
          flex: 1,
          padding: spacing.md,
          justifyContent: 'space-between',
        }}
      >
        <Text variant="bodyStrong" style={{ maxWidth: '80%' }} numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" style={{ color: 'rgba(255,255,255,0.72)' }}>
            {subtitle}
          </Text>
        ) : null}
        <View style={{ position: 'absolute', right: 10, bottom: 8, opacity: 0.82 }}>{icon}</View>
      </LinearGradient>
    </Pressable>
  );
}

export function IconDisc({
  icon,
  size = 42,
  background = colors.card,
  color = colors.text,
  onPress,
  label,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  size?: number;
  background?: string;
  color?: string;
  onPress?: () => void;
  label?: string;
}) {
  if (!onPress) {
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: background,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Ionicons name={icon} size={Math.round(size * 0.46)} color={color} />
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label ?? 'Action'}
      hitSlop={8}
      style={({ pressed }) => ({
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: background,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ionicons name={icon} size={Math.round(size * 0.46)} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  playBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(11,15,14,0.72)',
  },
});
