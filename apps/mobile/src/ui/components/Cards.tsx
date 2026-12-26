import { Children, memo, useState, type ComponentProps, type ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useLightEffects } from '../../hooks/useLightEffects';
import { useStableCallback } from '../../hooks/useStableCallback';
import { colors, pageGutter, radii, spacing } from '../theme';
import { Text } from './Text';
import { Artwork } from './Artwork';
import { Springy } from './Motion';
import { centred, RecordDisc, RecordSheen } from './Record';

/** The narrowest card any rail holds, with its gap. */
const SMALLEST_CARD = 124;

/** Cards past the screen's edge are built once the rail is moved. */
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
  const { width } = useWindowDimensions();
  const [moved, setMoved] = useState(false);
  const cards = Children.toArray(children);
  const ahead = Math.ceil(width / SMALLEST_CARD) + 2;
  return (
    <ScrollView
      horizontal
      onScroll={moved ? undefined : () => setMoved(true)}
      scrollEventThrottle={16}
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -bleed }}
      contentContainerStyle={[
        { gap: spacing.sm, paddingLeft: bleed, paddingRight: spacing.lg },
        contentContainerStyle,
      ]}
    >
      {moved ? cards : cards.slice(0, ahead)}
    </ScrollView>
  );
}

/** How much of the record shows beside a sleeve in a rail. */
const PEEK_RATIO = 0.13;
const PEEK_GROOVES = [0.94, 0.87, 0.8];
const NO_GROOVES: number[] = [];

/** Sleeve size that fits two records side by side, `gap` apart. */
export function recordGridSize(pageWidth: number, gap: number = spacing.sm): number {
  return Math.floor((pageWidth - pageGutter * 2 - gap) / 2 / (1 + PEEK_RATIO)) - 1;
}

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

interface MediaCardProps {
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
}

export function MediaCard({ onPress, ...rest }: MediaCardProps) {
  return <MediaCardBody {...rest} onPress={useStableCallback(onPress)} />;
}

const MediaCardBody = memo(function MediaCardBody({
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
}: MediaCardProps) {
  const light = useLightEffects();
  const peek = kind === 'record' ? Math.round(size * PEEK_RATIO) : 0;
  return (
    <CardShell onPress={onPress} accessibilityLabel={title} width={width + peek}>
      {peek > 0 ? (
        <View style={{ position: 'absolute', left: peek + size * 0.06, top: size * 0.03 }}>
          <RecordDisc size={size * 0.94} grooves={light ? NO_GROOVES : PEEK_GROOVES} />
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

interface ArtistCardProps {
  name: string;
  artworkUri?: string | null;
  onPress: () => void;
  size?: number;
}

export function ArtistCard({ onPress, ...rest }: ArtistCardProps) {
  return <ArtistCardBody {...rest} onPress={useStableCallback(onPress)} />;
}

const ArtistCardBody = memo(function ArtistCardBody({
  name,
  artworkUri,
  onPress,
  size = 112,
}: ArtistCardProps) {
  return (
    <CardShell onPress={onPress} accessibilityLabel={name} width={size}>
      <Artwork
        uri={artworkUri}
        size={size}
        radius={size / 2}
        accessibilityLabel={`${name} photo`}
      />
      <Text variant="bodyStrong" align="center" numberOfLines={1} style={{ marginTop: 8 }}>
        {name}
      </Text>
    </CardShell>
  );
});

/** A crate of music: its record sits half out of the corner. */
export function CategoryTile({
  title,
  subtitle,
  color,
  icon,
  onPress,
  height = 124,
}: {
  title: string;
  subtitle?: string;
  /** Fills the tile; the text on it is always dark. */
  color: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  height?: number;
}) {
  const disc = Math.round(height * 0.94);
  return (
    <Springy
      onPress={onPress}
      label={title}
      give={0.95}
      outerStyle={{ flex: 1 }}
      style={{
        height,
        borderRadius: radii.xl,
        overflow: 'hidden',
        backgroundColor: color,
        padding: spacing.md,
      }}
    >
      <View
        style={{ position: 'absolute', right: -disc * 0.34, bottom: -disc * 0.34 }}
        pointerEvents="none"
      >
        <RecordDisc size={disc} grooves={TILE_GROOVES}>
          <View
            style={[
              centred(disc, disc * 0.44),
              { backgroundColor: color, alignItems: 'center', justifyContent: 'center' },
            ]}
          >
            <Ionicons name={icon} size={Math.round(disc * 0.2)} color={colors.onAccent} />
          </View>
        </RecordDisc>
        <RecordSheen size={disc} />
      </View>
      <Text
        numberOfLines={2}
        style={{
          fontSize: 19,
          lineHeight: 23,
          fontWeight: '900',
          letterSpacing: -0.5,
          color: colors.onAccent,
        }}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text variant="small" style={{ color: 'rgba(4,20,10,0.72)', fontWeight: '600' }}>
          {subtitle}
        </Text>
      ) : null}
    </Springy>
  );
}

const TILE_GROOVES = [0.92, 0.8, 0.68, 0.56];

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
