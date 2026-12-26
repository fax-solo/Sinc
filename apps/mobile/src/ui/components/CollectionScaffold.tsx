import { useEffect, useState, type ReactNode } from 'react';
import { Animated, View, useWindowDimensions } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { CanonicalTrack } from '@sinc/shared';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './Text';
import { GlassButton, IconButton } from './Buttons';
import { LOOP_ON_NATIVE, Rise, Springy } from './Motion';
import { RoomLight } from './RoomLight';
import { SectionHeader } from './Screen';
import { Sleeve, SLEEVE_OUT } from './Sleeve';
import { SongRow } from './SongRow';
import { EmptyState, ErrorState, ListSkeleton, SkeletonBlock } from './State';
import { LIST_PACE } from './listPace';
import { colors, pageGutter, radii, spacing } from '../theme';
import { playerService } from '../../services/player/PlayerService';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import { useTrackSelection } from '../selection/useTrackSelection';
import { usePageSides } from '../../hooks/usePageSides';

interface CollectionScaffoldProps {
  label: string;
  title: string;
  subtitle?: string;
  description?: string;
  artworkUri?: string | null;
  meta?: string;
  tracks: CanonicalTrack[];
  loading?: boolean;
  error?: boolean;
  errorMessage?: string;
  onBack: () => void;
  onRetry?: () => void;
  headerRight?: ReactNode;
  onPlayAll: () => void;
  onShuffleAll: () => void;
  onPlayTrack: (track: CanonicalTrack, index: number) => void;
  quickActions?: ReactNode;
  beforeTracks?: ReactNode;
  afterTracks?: ReactNode;
  emptyTitle?: string;
  emptyMessage?: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
  downloadedIds?: Set<string>;
  currentTrackId?: string;
  isPlaying?: boolean;
  onMoreTrack?: (track: CanonicalTrack, index: number) => void;
  renderTrailing?: (track: CanonicalTrack, index: number) => ReactNode;
  trackIndexOffset?: number;
  tracklistLabel?: string;
  /** Static collections allow bulk actions without any extra setup. */
  selectionEnabled?: boolean;
  selectionShowDownload?: boolean;
  onSelectionRemove?: (tracks: CanonicalTrack[]) => void;
  selectionRemoveLabel?: string;
  onSelectionActiveChange?: (active: boolean) => void;
}

export function CollectionScaffold({
  label,
  title,
  subtitle,
  description,
  artworkUri,
  meta,
  tracks,
  loading,
  error,
  errorMessage,
  onBack,
  onRetry,
  headerRight,
  onPlayAll,
  onShuffleAll,
  onPlayTrack,
  quickActions,
  beforeTracks,
  afterTracks,
  emptyTitle = 'Nothing here yet',
  emptyMessage,
  emptyActionLabel,
  onEmptyAction,
  downloadedIds,
  currentTrackId,
  isPlaying,
  onMoreTrack,
  renderTrailing,
  trackIndexOffset = 0,
  tracklistLabel = 'Songs',
  selectionEnabled = true,
  selectionShowDownload = true,
  onSelectionRemove,
  selectionRemoveLabel,
  onSelectionActiveChange,
}: CollectionScaffoldProps) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const selection = useTrackSelection();

  useEffect(() => {
    onSelectionActiveChange?.(selection.active);
  }, [selection.active, onSelectionActiveChange]);

  // Opening a collection is the strongest signal of what plays next; warm the
  // head track so the first tap usually starts from the prefetch cache.
  useEffect(() => {
    if (tracks.length > 0) playerService.warmUpcoming(tracks);
  }, [tracks]);

  const [scrollY] = useState(() => new Animated.Value(0));
  const heroSize = Math.round(Math.min((width - pageGutter * 2) / (1 + SLEEVE_OUT), 250));
  const on = currentTrackId != null && tracks.some((track) => track.id === currentTrackId);
  const playingHere = on && Boolean(isPlaying);
  // Already on: pause instead of starting over.
  const pressPlay = playingHere ? () => void playerService.togglePlayPause() : onPlayAll;

  const light = <RoomLight uri={artworkUri} height={520} strength={0.46} />;
  const topBar = (
    <View
      style={{
        paddingTop: insets.top + spacing.xs,
        paddingBottom: spacing.xs,
        ...sides.pad(pageGutter),
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
      }}
    >
      <GlassButton icon="chevron-back" label="Back" onPress={onBack} />
      {/* The name moves up here once its place on the page has scrolled away. */}
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          flex: 1,
          opacity: scrollY.interpolate({
            inputRange: [heroSize + 30, heroSize + 80],
            outputRange: [0, 1],
            extrapolate: 'clamp',
          }),
        }}
      >
        <Text variant="headline" align="center" numberOfLines={1} style={{ fontWeight: '800' }}>
          {title}
        </Text>
      </Animated.View>
      <View style={{ minWidth: 44, alignItems: 'flex-end' }}>{headerRight}</View>
    </View>
  );

  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        {light}
        {topBar}
        <View style={{ ...sides.pad(pageGutter), paddingTop: spacing.md, gap: spacing.md }}>
          <SkeletonBlock height={heroSize} width={heroSize} radius={10} />
          <SkeletonBlock height={34} width="72%" />
          <SkeletonBlock height={15} width="44%" />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <SkeletonBlock height={56} width={124} radius={radii.full} />
            <SkeletonBlock height={56} width={56} radius={radii.full} />
            <SkeletonBlock height={56} width={56} radius={radii.full} />
          </View>
        </View>
        <View style={{ padding: spacing.lg }}>
          <ListSkeleton rows={6} />
        </View>
      </View>
    );
  }

  if (error) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        {light}
        {topBar}
        <ErrorState
          title="This page could not load"
          message={errorMessage ?? 'Check your connection and try again.'}
          onRetry={onRetry}
        />
      </View>
    );
  }

  const header = (
    <View>
      <Rise style={{ paddingTop: spacing.sm }}>
        <Sleeve
          uri={artworkUri}
          size={heroSize}
          playing={playingHere}
          visible={focused}
          label={`${title} artwork`}
        />
      </Rise>
      <Rise delay={90} style={{ marginTop: spacing.lg }}>
        <Text variant="bodyStrong" style={{ color: colors.accentBright }}>
          {label}
        </Text>
        <Text
          accessibilityRole="header"
          numberOfLines={3}
          style={{ fontSize: 32, lineHeight: 36, fontWeight: '900', letterSpacing: -1 }}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text variant="bodyLarge" style={{ marginTop: 4, color: 'rgba(255,255,255,0.82)' }}>
            {subtitle}
          </Text>
        ) : null}
        {description ? (
          <Text numberOfLines={4} color="textSecondary" style={{ marginTop: 6 }}>
            {description}
          </Text>
        ) : null}
        {meta ? (
          <Text variant="small" style={{ marginTop: 6 }}>
            {meta}
          </Text>
        ) : null}
      </Rise>

      <Rise
        delay={150}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          marginTop: spacing.lg,
        }}
      >
        <Springy
          onPress={pressPlay}
          disabled={tracks.length === 0}
          label={playingHere ? 'Pause' : 'Play'}
          give={0.9}
          // Takes what the round buttons leave, so the row fits small phones.
          outerStyle={{ flex: 1, maxWidth: 150 }}
          style={{
            height: 54,
            paddingRight: 4,
            borderRadius: radii.full,
            backgroundColor: colors.accent,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            opacity: tracks.length === 0 ? 0.4 : 1,
          }}
        >
          <Ionicons name={playingHere ? 'pause' : 'play'} size={22} color={colors.onAccent} />
          <Text style={{ fontSize: 16, lineHeight: 22, fontWeight: '800', color: colors.onAccent }}>
            {playingHere ? 'Pause' : 'Play'}
          </Text>
        </Springy>
        <IconButton
          icon="shuffle"
          label="Shuffle"
          size={50}
          background={colors.glassStrong}
          disabled={tracks.length === 0}
          onPress={onShuffleAll}
        />
        {quickActions}
      </Rise>

      {beforeTracks}

      <View style={{ marginTop: spacing.xxl }}>
        <SectionHeader
          title={tracklistLabel}
          actionLabel={
            selectionEnabled && tracks.length > 0
              ? selection.active
                ? 'Done'
                : 'Select'
              : undefined
          }
          onAction={selection.active ? selection.cancel : () => selection.begin()}
        />
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {light}
      {topBar}
      <Animated.FlatList
        {...LIST_PACE}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
          useNativeDriver: LOOP_ON_NATIVE,
        })}
        scrollEventThrottle={16}
        style={{ flex: 1 }}
        data={tracks}
        keyExtractor={(track, index) => `${track.id}-${index}`}
        extraData={selection.active ? selection.selectedIds : false}
        ListHeaderComponent={header}
        ListFooterComponent={afterTracks ? <>{afterTracks}</> : null}
        contentContainerStyle={{
          ...sides.pad(pageGutter),
          paddingBottom: spacing.xxl + insets.bottom,
        }}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <EmptyState
            icon="musical-notes-outline"
            title={emptyTitle}
            message={emptyMessage}
            actionLabel={emptyActionLabel}
            onAction={onEmptyAction}
          />
        }
        renderItem={({ item, index }) => (
          <SongRow
            track={item}
            showIndex={index + 1 + trackIndexOffset}
            downloaded={downloadedIds?.has(item.id)}
            isCurrent={currentTrackId === item.id}
            isPlaying={isPlaying}
            selectionMode={selection.active}
            selected={selection.isSelected(item.id)}
            onLongPress={
              selectionEnabled
                ? () => selection.toggle(item.id)
                : onMoreTrack
                  ? () => onMoreTrack(item, index)
                  : undefined
            }
            onPress={() => {
              if (selection.active) {
                selection.toggle(item.id);
                return;
              }
              onPlayTrack(item, index);
            }}
            onMore={
              selection.active
                ? undefined
                : onMoreTrack
                  ? () => onMoreTrack(item, index)
                  : undefined
            }
            trailing={renderTrailing?.(item, index)}
          />
        )}
      />

      {selection.active ? (
        <TrackSelectionFooter
          selection={selection}
          tracks={tracks}
          showDownload={selectionShowDownload}
          onRemoveSelected={onSelectionRemove}
          removeLabel={selectionRemoveLabel}
        />
      ) : null}
    </View>
  );
}
