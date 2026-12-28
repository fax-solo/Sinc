import type { ReactNode } from 'react';
import { View } from 'react-native';
import type { CanonicalTrack } from '@sinc/shared';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radii, spacing } from '../theme';
import { Text } from '../components/Text';
import { Artwork } from '../components/Artwork';
import { GlassButton } from '../components/Buttons';
import { IconDisc } from '../components/Cards';
import { Rise, SlideUp } from '../components/Motion';
import { PillButton } from '../components/Rows';
import { usePageSides } from '../../hooks/usePageSides';

const COVER = 46;
/** Newest pick in front, the ones before it peeking out behind. */
const FAN = [
  { left: 0, rotate: '-9deg' },
  { left: 9, rotate: '-1deg' },
  { left: 18, rotate: '7deg' },
];

interface TrackSelectionBarProps {
  /** The songs picked so far. */
  tracks: CanonicalTrack[];
  totalCount: number;
  allSelected: boolean;
  onCancel: () => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  children: ReactNode;
  /** A second row, apart from the others: what takes songs away. */
  removal?: ReactNode;
  /** Override for tab screens, whose layout already excludes the bottom dock. */
  bottomInset?: number;
}

function lengthOf(tracks: CanonicalTrack[]): string | null {
  const minutes = Math.round(tracks.reduce((sum, track) => sum + track.durationMs, 0) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} min of music`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''} of music`;
}

function PickedCovers({ tracks }: { tracks: CanonicalTrack[] }) {
  const top = tracks.slice(-FAN.length);
  if (top.length === 0) return <IconDisc icon="albums" size={COVER} />;
  return (
    <View style={{ width: COVER + 18, height: COVER }}>
      {top.map((track, index) => {
        const place = FAN[index]!;
        return (
          <Rise key={track.id} style={{ position: 'absolute', left: place.left, top: 0 }}>
            <View
              style={{
                transform: [{ rotate: top.length === 1 ? '-4deg' : place.rotate }],
                borderRadius: 12,
                // Cuts each cover out of the one behind it.
                borderWidth: 2,
                borderColor: colors.backgroundRaised,
              }}
            >
              <Artwork uri={track.artworkUrl} size={COVER - 4} radius={10} />
            </View>
          </Rise>
        );
      })}
    </View>
  );
}

/** In-flow selection tray; never covers the last rows of the list. */
export function TrackSelectionBar({
  tracks,
  totalCount,
  allSelected,
  onCancel,
  onSelectAll,
  onDeselectAll,
  children,
  removal,
  bottomInset,
}: TrackSelectionBarProps) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const count = tracks.length;

  return (
    <View style={{ overflow: 'hidden' }}>
      <SlideUp
        distance={200}
        style={{
          backgroundColor: colors.backgroundRaised,
          borderTopLeftRadius: radii.xxl,
          borderTopRightRadius: radii.xxl,
          ...sides.pad(spacing.lg),
          paddingTop: spacing.lg,
          paddingBottom: bottomInset ?? insets.bottom + spacing.sm,
          gap: spacing.md,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <PickedCovers tracks={tracks} />
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={{ fontSize: 21, lineHeight: 26, fontWeight: '900', letterSpacing: -0.6 }}
            >
              {count > 0 ? `${count} song${count === 1 ? '' : 's'}` : 'Pick songs'}
            </Text>
            <Text variant="small" numberOfLines={1}>
              {count > 0
                ? (lengthOf(tracks) ?? `of ${totalCount} in this list`)
                : 'Tap the ones you want'}
            </Text>
          </View>
          <PillButton
            label={allSelected ? 'Clear' : 'Select all'}
            onPress={allSelected ? onDeselectAll : onSelectAll}
          />
          <GlassButton icon="close" label="Cancel selection" size={36} onPress={onCancel} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          {children}
        </View>
        {removal ? (
          <View style={{ flexDirection: 'row', gap: spacing.xs, marginTop: -spacing.xs }}>
            {removal}
          </View>
        ) : null}
      </SlideUp>
    </View>
  );
}
