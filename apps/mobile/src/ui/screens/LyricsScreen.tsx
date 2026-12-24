import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  PanResponder,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text as RNText,
  View,
  useWindowDimensions,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import LinearGradient from 'react-native-linear-gradient';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { IconButton } from '../components/Buttons';
import { EmptyState, ErrorState, SkeletonBlock } from '../components/State';
import { SeekBar } from '../components/Playback';
import { colors, spacing } from '../theme';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { usePlayerProgressStore } from '../../services/player/playerProgressStore';
import { playerService } from '../../services/player/PlayerService';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useLyricsStore, SYNC_MAX_MS } from '../../services/lyrics/lyricsStore';
import { useLyricsSources } from '../../services/lyrics/lyricsSources';
import {
  FONT_FAMILY,
  FONT_SCALE,
  LINE_PADDING,
  backgroundAllowsCanvas,
  useLyricsPreferences,
} from '../../services/lyrics/lyricsPreferences';
import { activeLineIndexAt, synchronizationLevel } from '../../services/lyrics/lyricSync';
import { isRtlText } from '../../utils/textDirection';
import { safeExternalUrl } from '../../utils/externalUrl';
import { formatDuration } from '../../utils/format';
import { useReduceMotion } from '../../hooks/useReduceMotion';
import { useAppActive } from '../../hooks/useAppActive';
import { nativeBridge } from '../../services/native';
import { useDevicePerformance } from '../../services/display/devicePerformance';
import { toast } from '../components/Overlays';
import type { RootStackParamList } from '../../app/navigation/types';
import { KaraokeLine } from './lyrics/KaraokeLine';
import { LyricRow } from './lyrics/LyricRow';
import { LyricsBackdrop } from './lyrics/LyricsBackdrop';
import { LyricsSettingsSheet } from './lyrics/LyricsSettingsSheet';
import { useCanvasPlayback } from './lyrics/useCanvasPlayback';
import {
  activeLineAnchor,
  landscapeColumns,
  lyricsLayoutFor,
  lyricsTypography,
} from './lyrics/lyricsLayout';
import {
  manualScrollReturnAt,
  shouldFollowActiveLine,
  shouldShowReturnToCurrentLine,
  syncLevelLabel,
} from './lyrics/lyricsView';

const MANUAL_SCROLL_TIMEOUT = 4500;

const PROVIDER_LABELS: Record<string, string> = {
  lrclib: 'LRCLIB',
  netease: 'NetEase Cloud Music',
  'lyrics.ovh': 'lyrics.ovh',
  'amll-ttml-db': 'AMLL TTML DB',
  'spicy-lyrics': 'Spicy Lyrics',
  imported: 'Imported file',
  none: 'No provider',
};

/** Elapsed/total labels; isolated so the screen doesn't re-render every tick. */
function TimeLabels({ fallbackDurationMs }: { fallbackDurationMs: number }) {
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const durationMs = usePlayerProgressStore((state) => state.durationMs);
  const total = durationMs > 0 ? durationMs : fallbackDurationMs;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: -6 }}>
      <Text variant="caption" style={{ color: 'rgba(255,255,255,0.55)' }}>
        {formatDuration(positionMs)}
      </Text>
      <Text variant="caption" style={{ color: 'rgba(255,255,255,0.55)' }}>
        {total > 0 ? formatDuration(total) : '--:--'}
      </Text>
    </View>
  );
}

/** ±SYNC_MAX_MS slider; commits on release to avoid a write per pixel. */
function OffsetSlider({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const widthRef = useRef(1);
  const onChangeRef = useRef(onChange);
  const [dragging, setDragging] = useState<number | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const responder = useMemo(() => {
    const valueFromX = (x: number): number => {
      const ratio = Math.min(1, Math.max(0, x / Math.max(1, widthRef.current)));
      return Math.round(((ratio * SYNC_MAX_MS * 2 - SYNC_MAX_MS) / 50) * 50);
    };
    // Gesture callbacks read refs only after mount; the responder is stable.
    // eslint-disable-next-line react-hooks/refs
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => setDragging(valueFromX(event.nativeEvent.locationX)),
      onPanResponderMove: (event) => setDragging(valueFromX(event.nativeEvent.locationX)),
      onPanResponderRelease: (event) => {
        const next = valueFromX(event.nativeEvent.locationX);
        setDragging(null);
        onChangeRef.current(next);
      },
      onPanResponderTerminate: () => setDragging(null),
    });
  }, []);

  const shown = dragging ?? value;
  const ratio = (shown + SYNC_MAX_MS) / (SYNC_MAX_MS * 2);

  return (
    <View style={{ gap: 2 }}>
      <View
        {...responder.panHandlers}
        onLayout={(event) => {
          widthRef.current = event.nativeEvent.layout.width;
        }}
        accessibilityRole="adjustable"
        accessibilityLabel="Lyrics timing offset"
        accessibilityValue={{ min: -SYNC_MAX_MS, max: SYNC_MAX_MS, now: Math.round(shown) }}
        style={{ height: 34, justifyContent: 'center' }}
      >
        <View style={{ height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.14)' }}>
          <View
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: `${ratio * 100}%`,
              borderRadius: 2,
              backgroundColor: colors.accent,
            }}
          />
          <View
            style={{
              position: 'absolute',
              top: -6,
              left: `${ratio * 100}%`,
              marginLeft: -8,
              width: 16,
              height: 16,
              borderRadius: 8,
              backgroundColor: '#FFFFFF',
            }}
          />
        </View>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text variant="micro" style={{ color: 'rgba(255,255,255,0.35)' }}>
          -5s
        </Text>
        <Text
          variant="micro"
          style={{ color: shown === 0 ? 'rgba(255,255,255,0.4)' : 'rgba(255,255,255,0.8)' }}
        >
          {shown === 0 ? 'SYNC' : `${shown > 0 ? '+' : ''}${(shown / 1000).toFixed(2)}s`}
        </Text>
        <Text variant="micro" style={{ color: 'rgba(255,255,255,0.35)' }}>
          +5s
        </Text>
      </View>
    </View>
  );
}

function SyncPill({ level }: { level: 'word' | 'line' | 'static' }) {
  const label = syncLevelLabel(level);
  const accent = level === 'word';
  return (
    <View
      style={[
        styles.syncPill,
        accent
          ? { borderColor: 'rgba(30,215,96,0.4)', backgroundColor: 'rgba(30,215,96,0.1)' }
          : null,
      ]}
    >
      <View
        style={{
          width: 5,
          height: 5,
          borderRadius: 2.5,
          backgroundColor: accent ? colors.accent : 'rgba(255,255,255,0.45)',
        }}
      />
      <Text variant="micro" style={{ color: accent ? colors.accent : 'rgba(255,255,255,0.72)' }}>
        {label}
      </Text>
    </View>
  );
}

export function LyricsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height, width } = useWindowDimensions();
  const layout = lyricsLayoutFor(width, height);
  const isLandscape = layout.mode === 'landscape';
  const typography = lyricsTypography(layout.mode);
  const focused = useIsFocused();
  const appActive = useAppActive();
  const track = usePlayerStore(selectCurrentTrack);
  const status = usePlayerStore((state) => state.status);
  const lyrics = useLyricsStore((state) => (track ? (state.cache[track.id] ?? null) : null));
  const loading = useLyricsStore((state) => (track ? Boolean(state.loading[track.id]) : false));
  const offset = useLyricsStore((state) => (track ? (state.offsets[track.id] ?? 0) : 0));
  const loadLyrics = useLyricsStore((state) => state.loadLyrics);
  const clearLyrics = useLyricsStore((state) => state.clearLyrics);
  const resetSync = useLyricsStore((state) => state.resetSync);
  const setSyncOffset = useLyricsStore((state) => state.setSyncOffset);
  const importTimedLyrics = useLyricsStore((state) => state.importTimedLyrics);
  const prefs = useLyricsPreferences();
  const sourcesRevision = useLyricsSources((state) => state.revision);
  const favoriteIds = useLibraryStore((state) => state.favoriteIds);
  const toggleFavorite = useLibraryStore((state) => state.toggleFavorite);
  const experimental = prefs.lyricsStyle === 'experimental';
  const anchor = activeLineAnchor(layout.mode, experimental);
  const fontScale = FONT_SCALE[prefs.fontSize];
  const linePadding = LINE_PADDING[prefs.lineSpacing];
  const fontFamily = FONT_FAMILY[prefs.fontFamily];

  const scrollRef = useRef<ScrollView>(null);
  const linePositions = useRef<Record<number, number>>({});
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [attemptedTrackId, setAttemptedTrackId] = useState<string | null>(null);
  const [forceLoading, setForceLoading] = useState(false);
  // Manual scrolling is scoped to the track it happened on, so a track change
  // releases it without a state-resetting effect.
  const [manualTrackId, setManualTrackId] = useState<string | null>(null);
  const manual = track != null && manualTrackId === track.id;
  const [importing, setImporting] = useState(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [controlsHeight, setControlsHeight] = useState(0);
  const reduceMotion = useReduceMotion();
  const { powerSaveMode, lowRamDevice } = useDevicePerformance();
  const reduceEffects = powerSaveMode || lowRamDevice;
  const favorite = track ? favoriteIds.has(track.id) : false;
  // Canvas resolution never blocks the screen: the hook starts at null and
  // only fills in when an authorized visual resolves. Decoding stops when the
  // screen is unfocused, the app is backgrounded, or motion is reduced.
  const canvas = useCanvasPlayback(track ?? null, {
    enabled: backgroundAllowsCanvas(prefs.backgroundMode),
    active: focused && appActive && !reduceMotion && !reduceEffects,
    onlineEnabled: prefs.onlineCanvas,
  });

  const synced = lyrics?.synced === true && lyrics.lines.length > 0;
  const syncLevel = synchronizationLevel(lyrics);

  // Stable identity so the memoized active line is not invalidated by
  // unrelated screen re-renders (settings sheet, seek bar, update banner...).
  const karaokeOptions = useMemo(
    () => ({
      wordAnimation: prefs.wordAnimation,
      highlightStyle: prefs.highlightStyle,
      activeWordIntensity: prefs.activeWordIntensity,
      showTranslation: prefs.showTranslation,
      showRomanization: prefs.showRomanization,
      experimental,
    }),
    [
      prefs.wordAnimation,
      prefs.highlightStyle,
      prefs.activeWordIntensity,
      prefs.showTranslation,
      prefs.showRomanization,
      experimental,
    ]
  );

  // Subscribe to the *derived* active index, not the raw position: the screen
  // re-renders once per line instead of every 500 ms progress tick. While the
  // screen is unfocused the index is pinned so nothing scrolls or animates.
  const activeIndex = usePlayerProgressStore((state) =>
    focused && synced && lyrics ? activeLineIndexAt(lyrics.lines, state.positionMs, offset) : -1
  );

  useEffect(() => {
    linePositions.current = {};
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    if (!track) return;
    // Cached lyrics render immediately; loadLyrics decides whether a bounded
    // background re-check is due (lower quality, expired cooldown, or a
    // changed source setting). The track object identity changes on every
    // queue reorder, so only the id and the source revision are dependencies.
    let active = true;
    void loadLyrics(track).then(() => {
      if (active) setAttemptedTrackId(track.id);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.id, sourcesRevision, loadLyrics]);

  useEffect(
    () => () => {
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    },
    []
  );

  // Leaving the screen cancels the auto-return timer; it would otherwise
  // animate a list nobody is looking at.
  useEffect(() => {
    if (focused) return;
    if (scrollTimer.current) {
      clearTimeout(scrollTimer.current);
      scrollTimer.current = null;
    }
  }, [focused]);

  const handleLineLayout = useCallback((index: number, y: number) => {
    linePositions.current[index] = y;
  }, []);

  const handleSeekLine = useCallback(
    (timeMs: number) => {
      setManualTrackId(null);
      void playerService.seekTo(Math.max(0, timeMs - offset));
    },
    [offset]
  );

  /** Long-press on a line: share its text through the system sheet. */
  const shareLine = useCallback((text: string) => {
    const message = text.trim();
    if (!message) return;
    void Share.share({ message }).catch(() => undefined);
  }, []);

  const alignmentFor = useCallback(
    (text: string): 'left' | 'center' | 'right' =>
      prefs.alignment === 'center'
        ? 'center'
        : prefs.alignment === 'left'
          ? 'left'
          : experimental
            ? // The Spicy-inspired layout is centered unless the user picks
              // an explicit alignment; RTL text is still centered, not forced
              // to the wrong edge.
              'center'
            : isRtlText(text)
              ? 'right'
              : 'left',
    [prefs.alignment, experimental]
  );

  const activeIndexRef = useRef(activeIndex);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  // onLayout reports each line's Y relative to the inner list View, which
  // starts *below* the ScrollView's contentContainer top padding. Add that
  // padding back before anchoring, otherwise the active line lands too low
  // (in landscape the padding is a large fraction of the viewport).
  const listPaddingTop = isLandscape ? height * anchor : spacing.lg;
  const scrollToActive = useCallback(
    (index: number) => {
      const relativeY = linePositions.current[index];
      if (relativeY == null) return;
      scrollRef.current?.scrollTo({
        // Keep the active line anchored at the spotlight position so the list
        // reads as a stack: sung lines above, upcoming lines below.
        y: Math.max(0, listPaddingTop + relativeY - height * anchor),
        animated: !reduceMotion,
      });
    },
    [height, anchor, listPaddingTop, reduceMotion]
  );

  /** Escape hatch from manual scrolling: jump straight back to the sung line. */
  const returnToCurrentLine = useCallback(() => {
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    setManualTrackId(null);
    const index = activeIndexRef.current;
    if (index >= 0) scrollToActive(index);
  }, [scrollToActive]);

  useEffect(() => {
    if (
      !focused ||
      !shouldFollowActiveLine({
        synced,
        manual,
        autoScroll: prefs.autoScroll,
        activeIndex,
      })
    ) {
      return;
    }
    scrollToActive(activeIndex);
  }, [focused, activeIndex, synced, manual, prefs.autoScroll, scrollToActive]);

  if (!track) {
    return (
      <View style={styles.root}>
        <LinearGradient colors={['#0B0F0E', '#14201A']} style={StyleSheet.absoluteFillObject} />
        <View style={{ paddingTop: insets.top + spacing.xs, paddingHorizontal: spacing.lg }}>
          <IconButton
            icon="chevron-down"
            label="Close lyrics"
            size={42}
            background={colors.card}
            onPress={() => navigation.goBack()}
          />
        </View>
        <EmptyState
          icon="mic-off-outline"
          title="Nothing playing"
          message="Start a song to see its lyrics here."
          actionLabel="Find music"
          onAction={() => navigation.navigate('Main', { screen: 'Search' })}
        />
      </View>
    );
  }

  const retry = async () => {
    setForceLoading(true);
    setAttemptedTrackId(null);
    clearLyrics(track.id);
    await loadLyrics(track);
    setAttemptedTrackId(track.id);
    setForceLoading(false);
  };

  const handleImportLyrics = async () => {
    if (importing) return;
    setImporting(true);
    try {
      const picked = await nativeBridge.backup.pickBackupFile();
      if (!picked?.selected || !picked.data) return;
      const ok = importTimedLyrics(track.id, picked.data);
      toast(
        ok ? 'Timed lyrics imported' : 'No timed lyrics were found in that file',
        ok ? 'success' : 'error'
      );
    } catch {
      toast('Could not open that lyrics file', 'error');
    } finally {
      setImporting(false);
    }
  };

  const hasLyrics = Boolean(lyrics && (lyrics.lines.length > 0 || lyrics.plain));
  const attempted = (attemptedTrackId === track.id && !loading) || hasLyrics;
  const noLyricsFound =
    attempted &&
    !loading &&
    !forceLoading &&
    lyrics != null &&
    lyrics.lines.length === 0 &&
    !lyrics.plain;
  const failed = attempted && !loading && !forceLoading && lyrics == null;
  const artistLine = track.artists.map((artist) => artist.name).join(', ');

  // The controls are absolutely positioned over the list: reserve exactly the
  // height they measured instead of a magic constant that clips on small
  // screens or leaves a dead gap on large ones.
  const listBottomPadding = isLandscape
    ? spacing.xxl
    : controlsHeight > 0
      ? controlsHeight + spacing.xl
      : 250;
  const bottomFadeHeight = isLandscape
    ? 80
    : controlsHeight > 0
      ? Math.min(controlsHeight + spacing.lg, height * 0.5)
      : 270;

  const openAttribution = (url?: string) => {
    // Attribution URLs are provider-controlled data: only http(s) may reach
    // the OS opener (never javascript:, file: or intent:).
    const safe = safeExternalUrl(url);
    if (!safe) return;
    void Linking.openURL(safe).catch(() => undefined);
  };

  const attribution = lyrics?.attribution;
  const providerLabel =
    attribution?.provider ?? PROVIDER_LABELS[lyrics?.provider ?? ''] ?? 'Lyrics provider';
  const sourceUrl = safeExternalUrl(attribution?.sourceUrl);
  const uploaderUrl = safeExternalUrl(attribution?.uploader?.url);
  const makerUrl = safeExternalUrl(attribution?.maker?.url);

  const attributionFooter = hasLyrics ? (
    <View style={{ marginTop: spacing.xl, paddingBottom: spacing.md, alignItems: 'center' }}>
      <Text variant="caption" style={{ color: 'rgba(255,255,255,0.32)', textAlign: 'center' }}>
        Source: {providerLabel}
        {attribution?.uploader ? ` · uploaded by ${attribution.uploader.name}` : ''}
        {attribution?.maker ? ` · made by ${attribution.maker.name}` : ''}
        {attribution?.sourceVia ? ` · via ${attribution.sourceVia}` : ''}
      </Text>
      {sourceUrl || uploaderUrl || makerUrl ? (
        <View style={{ flexDirection: 'row', gap: spacing.md, marginTop: 2 }}>
          {sourceUrl ? (
            <Pressable onPress={() => openAttribution(sourceUrl)} accessibilityRole="link">
              <Text variant="caption" style={{ color: colors.accent }}>
                Provider
              </Text>
            </Pressable>
          ) : null}
          {uploaderUrl ? (
            <Pressable onPress={() => openAttribution(uploaderUrl)} accessibilityRole="link">
              <Text variant="caption" style={{ color: colors.accent }}>
                Uploader
              </Text>
            </Pressable>
          ) : null}
          {makerUrl ? (
            <Pressable onPress={() => openAttribution(makerUrl)} accessibilityRole="link">
              <Text variant="caption" style={{ color: colors.accent }}>
                Maker
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  ) : null;

  const renderControls = () => (
    <>
      <SeekBar onSeek={(value) => void playerService.seekTo(value)} />
      {!prefs.focusMode ? <TimeLabels fallbackDurationMs={track.durationMs} /> : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.xl,
        }}
      >
        <IconButton
          icon="play-skip-back"
          label="Previous track"
          size={38}
          background="rgba(255,255,255,0.08)"
          onPress={() => void playerService.previous()}
        />
        <IconButton
          icon={status === 'playing' ? 'pause' : 'play'}
          label={status === 'playing' ? 'Pause' : 'Play'}
          size={54}
          background="#FFFFFF"
          color="#050807"
          onPress={() => void playerService.togglePlayPause()}
        />
        <IconButton
          icon="play-skip-forward"
          label="Next track"
          size={38}
          background="rgba(255,255,255,0.08)"
          onPress={() => void playerService.next()}
        />
      </View>
      {synced ? (
        <View style={{ marginTop: spacing.xs }}>
          <OffsetSlider value={offset} onChange={(next) => setSyncOffset(track.id, next)} />
          {offset !== 0 ? (
            <Pressable
              onPress={() => resetSync(track.id)}
              accessibilityRole="button"
              accessibilityLabel="Reset lyric timing"
              style={{ alignSelf: 'center', paddingVertical: 2 }}
            >
              <Text variant="micro" style={{ color: 'rgba(255,255,255,0.45)' }}>
                RESET
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {synced && Math.abs(offset) >= SYNC_MAX_MS ? (
        <Text variant="caption" align="center" style={{ color: colors.warning }}>
          Maximum sync offset reached
        </Text>
      ) : null}
    </>
  );

  const closeButton = (
    <IconButton
      icon="chevron-down"
      label="Close lyrics"
      size={38}
      background="rgba(255,255,255,0.08)"
      onPress={() => navigation.goBack()}
    />
  );

  const lyricsList = (
    <ScrollView
      key={track.id}
      ref={scrollRef}
      style={{ flex: 1 }}
      contentContainerStyle={{
        paddingHorizontal: isLandscape ? spacing.xl + spacing.xs : spacing.xl,
        // Mirror the anchor so the first and last lines can sit at the
        // spotlight position instead of being pinned to the screen edges.
        paddingTop: listPaddingTop,
        paddingBottom: isLandscape ? height * (1 - anchor) + spacing.lg : listBottomPadding,
        minHeight: isLandscape ? undefined : height * 0.7,
      }}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onContentSizeChange={() => {
        if (focused && activeIndexRef.current >= 0 && !manual && prefs.autoScroll) {
          requestAnimationFrame(() => scrollToActive(activeIndexRef.current));
        }
      }}
      onScrollBeginDrag={() => {
        setManualTrackId(track.id);
        const returnAt = manualScrollReturnAt(Date.now(), prefs.autoScroll, MANUAL_SCROLL_TIMEOUT);
        if (returnAt == null) return;
        if (scrollTimer.current) clearTimeout(scrollTimer.current);
        scrollTimer.current = setTimeout(() => {
          returnToCurrentLine();
        }, MANUAL_SCROLL_TIMEOUT);
      }}
    >
      {!hasLyrics && (loading || forceLoading || !attempted) ? (
        <View style={{ gap: spacing.lg, paddingTop: spacing.lg }}>
          <ActivityIndicator color={colors.accent} style={{ alignSelf: 'flex-start' }} />
          {Array.from({ length: 8 }, (_, index) => (
            <SkeletonBlock
              key={index}
              height={index % 3 === 0 ? 26 : 20}
              width={index % 2 === 0 ? '82%' : '64%'}
            />
          ))}
        </View>
      ) : null}

      {failed ? (
        <ErrorState
          title="Could not load lyrics"
          message="The lyrics providers could not be reached. Check your connection, then try again."
          onRetry={() => void retry()}
        />
      ) : null}

      {noLyricsFound ? (
        <EmptyState
          icon="mic-off-outline"
          title="No lyrics found"
          message="No provider has lyrics for this recording yet. Sinc will never fill in invented words."
          actionLabel="Search again"
          onAction={() => void retry()}
        />
      ) : null}

      {synced ? (
        <View>
          {lyrics?.lines.map((line, index) => {
            // Rows further than this fade to the same baseline anyway; capping
            // the value keeps their memo props stable so a line change only
            // re-renders the neighbourhood, not the whole document.
            const distance = activeIndex >= 0 ? Math.max(-4, Math.min(4, index - activeIndex)) : 0;
            const align = alignmentFor(line.text);
            if (index === activeIndex) {
              return (
                <View
                  key={`${line.timeMs}-${index}`}
                  onLayout={(event) => handleLineLayout(index, event.nativeEvent.layout.y)}
                  style={{
                    paddingVertical:
                      (experimental ? linePadding + 4 : linePadding) +
                      (isLandscape ? typography.lineGap : 0),
                  }}
                >
                  <KaraokeLine
                    line={line}
                    nextLine={lyrics.lines[index + 1]}
                    offset={offset}
                    fontSize={
                      (isLandscape
                        ? line.background?.length
                          ? 24
                          : typography.activeBase
                        : line.background?.length
                          ? experimental
                            ? 21
                            : 17
                          : experimental
                            ? 30
                            : typography.activeBase) * fontScale
                    }
                    fontFamily={fontFamily}
                    align={align}
                    options={karaokeOptions}
                    enabled={focused}
                    reduceMotion={reduceMotion}
                    reduceEffects={reduceEffects}
                    cinematic={isLandscape}
                    onSeek={handleSeekLine}
                    onShare={shareLine}
                  />
                </View>
              );
            }
            return (
              <LyricRow
                key={`${line.timeMs}-${index}`}
                line={line}
                index={index}
                distance={distance}
                align={line.speaker === 'opposite' ? 'right' : align}
                fontScale={fontScale}
                fontFamily={fontFamily}
                padding={linePadding + (isLandscape ? typography.lineGap : 0)}
                showTranslation={prefs.showTranslation}
                showRomanization={prefs.showRomanization}
                experimental={experimental}
                cinematic={isLandscape}
                onSeek={handleSeekLine}
                onShare={shareLine}
                onLayout={handleLineLayout}
              />
            );
          })}
          {attributionFooter}
        </View>
      ) : hasLyrics ? (
        <View>
          <RNText
            style={{
              fontSize: 20 * fontScale,
              lineHeight: 32,
              color: 'rgba(255,255,255,0.72)',
              fontWeight: '600',
              textAlign: alignmentFor(lyrics?.plain ?? ''),
              ...(fontFamily ? { fontFamily } : {}),
            }}
          >
            {lyrics?.plain ?? lyrics?.lines.map((line) => line.text).join('\n') ?? ''}
          </RNText>
          {attributionFooter}
        </View>
      ) : null}
    </ScrollView>
  );

  const columns = landscapeColumns(
    isLandscape ? Math.max(0, width - insets.left - insets.right) : width
  );
  const cinematic = isLandscape;
  const fadeTop = cinematic ? 'rgba(2,5,11,0.9)' : 'rgba(4,7,6,0.92)';
  const fadeBottom = cinematic ? 'rgba(2,4,9,0.96)' : 'rgba(4,7,6,0.95)';

  const portraitHeader = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.xs,
        paddingBottom: spacing.xs,
      }}
    >
      {closeButton}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        {!prefs.focusMode ? (
          <IconButton
            icon="document-text-outline"
            label="Import timed lyrics"
            size={38}
            background="rgba(255,255,255,0.08)"
            onPress={() => void handleImportLyrics()}
          />
        ) : null}
        <IconButton
          icon="options-outline"
          label="Lyrics appearance"
          size={38}
          background="rgba(255,255,255,0.08)"
          onPress={() => setSettingsVisible(true)}
        />
        {hasLyrics ? <SyncPill level={syncLevel} /> : null}
      </View>
    </View>
  );

  return (
    <View style={styles.root}>
      <LyricsBackdrop
        artworkUrl={track.artworkUrl}
        mode={prefs.backgroundMode}
        blur={prefs.backgroundBlur}
        reduceMotion={reduceMotion}
        active={focused && appActive}
        canvasUri={canvas.uri}
        canvasActive={focused && appActive && !reduceMotion}
        cinematic={cinematic}
        onCanvasError={canvas.handleError}
      />

      {isLandscape ? (
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            // In landscape the Android navigation bar sits on the left/right
            // edge; keep tappable controls out of it while the backdrop paints
            // behind it instead of leaving a pure black strip.
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
        >
          {/* Player column: 44% */}
          <View
            style={{
              width: columns.player,
              paddingHorizontal: spacing.xl,
              paddingVertical: spacing.md,
              justifyContent: 'space-between',
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              {closeButton}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                {hasLyrics ? <SyncPill level={syncLevel} /> : null}
                <IconButton
                  icon="options-outline"
                  label="Lyrics appearance"
                  size={38}
                  background="rgba(255,255,255,0.08)"
                  onPress={() => setSettingsVisible(true)}
                />
              </View>
            </View>

            <View style={{ gap: spacing.md }}>
              <View>
                <Text
                  variant="title"
                  numberOfLines={2}
                  style={{ fontSize: 30, lineHeight: 35, letterSpacing: -0.5 }}
                >
                  {track.title}
                </Text>
                <Text
                  variant="bodyLarge"
                  numberOfLines={1}
                  style={{ color: 'rgba(255,255,255,0.62)', marginTop: 4 }}
                >
                  {artistLine}
                </Text>
                {track.album?.title ? (
                  <Text
                    variant="caption"
                    numberOfLines={1}
                    style={{ color: 'rgba(255,255,255,0.4)', marginTop: 2 }}
                  >
                    {track.album.title}
                  </Text>
                ) : null}
              </View>

              <View>
                <SeekBar
                  onSeek={(value) => void playerService.seekTo(value)}
                  trackColor="rgba(255,255,255,0.16)"
                />
                {!prefs.focusMode ? <TimeLabels fallbackDurationMs={track.durationMs} /> : null}
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <IconButton
                  icon={favorite ? 'heart' : 'heart-outline'}
                  label={favorite ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
                  size={38}
                  background="rgba(255,255,255,0.08)"
                  color={favorite ? colors.accent : '#FFFFFF'}
                  onPress={() => {
                    toggleFavorite(track);
                    toast(
                      favorite ? 'Removed from Liked Songs' : 'Added to Liked Songs',
                      'success'
                    );
                  }}
                />
                <IconButton
                  icon="play-skip-back"
                  label="Previous track"
                  size={42}
                  background="rgba(255,255,255,0.08)"
                  onPress={() => void playerService.previous()}
                />
                <IconButton
                  icon={status === 'playing' ? 'pause' : 'play'}
                  label={status === 'playing' ? 'Pause' : 'Play'}
                  size={58}
                  background="#FFFFFF"
                  color="#050807"
                  onPress={() => void playerService.togglePlayPause()}
                />
                <IconButton
                  icon="play-skip-forward"
                  label="Next track"
                  size={42}
                  background="rgba(255,255,255,0.08)"
                  onPress={() => void playerService.next()}
                />
                <View style={{ width: 38 }} />
              </View>

              {!prefs.focusMode && synced && height >= 380 ? (
                <OffsetSlider value={offset} onChange={(next) => setSyncOffset(track.id, next)} />
              ) : null}

              <View style={{ flexDirection: 'row', gap: spacing.lg }}>
                {!prefs.focusMode ? (
                  <Pressable
                    onPress={() => void handleImportLyrics()}
                    accessibilityRole="button"
                    accessibilityLabel="Import timed lyrics"
                    style={{ paddingVertical: 4 }}
                  >
                    <Text variant="caption" style={{ color: 'rgba(255,255,255,0.5)' }}>
                      Import lyrics
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          </View>

          {/* Lyrics column: 56% */}
          <View style={{ flex: 1 }}>
            <View style={{ flex: 1 }}>
              <View pointerEvents="none" style={[styles.topFade, { height: 96 }]}>
                <LinearGradient colors={[fadeTop, 'rgba(2,5,11,0)']} style={{ flex: 1 }} />
              </View>
              <View pointerEvents="none" style={[styles.bottomFade, { height: 120 }]}>
                <LinearGradient colors={['rgba(2,4,9,0)', fadeBottom]} style={{ flex: 1 }} />
              </View>
              {lyricsList}

              {shouldShowReturnToCurrentLine({ synced, manual, activeIndex }) ? (
                <Pressable
                  onPress={returnToCurrentLine}
                  accessibilityRole="button"
                  accessibilityLabel="Return to the current lyric line"
                  style={({ pressed }) => ({
                    position: 'absolute',
                    alignSelf: 'center',
                    bottom: 20,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 999,
                    backgroundColor: 'rgba(255,255,255,0.16)',
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Ionicons name="arrow-down" size={13} color="#FFFFFF" />
                  <Text variant="caption" style={{ color: '#FFFFFF', fontWeight: '700' }}>
                    Current line
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>
      ) : (
        <>
          <View style={{ flex: 1 }}>
            {portraitHeader}
            <View style={{ flex: 1 }}>
              {/* Soft edge fades keep the lyric spotlight from cutting off hard. */}
              <View pointerEvents="none" style={styles.topFade}>
                <LinearGradient colors={[fadeTop, 'rgba(4,7,6,0)']} style={{ flex: 1 }} />
              </View>
              <View pointerEvents="none" style={[styles.bottomFade, { height: bottomFadeHeight }]}>
                <LinearGradient colors={['rgba(4,7,6,0)', fadeBottom]} style={{ flex: 1 }} />
              </View>
              {lyricsList}

              {shouldShowReturnToCurrentLine({ synced, manual, activeIndex }) ? (
                <Pressable
                  onPress={returnToCurrentLine}
                  accessibilityRole="button"
                  accessibilityLabel="Return to the current lyric line"
                  style={({ pressed }) => ({
                    position: 'absolute',
                    alignSelf: 'center',
                    bottom: insets.bottom + 190,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 999,
                    backgroundColor: colors.accent,
                    opacity: pressed ? 0.8 : 1,
                    shadowColor: colors.black,
                    shadowOpacity: 0.35,
                    shadowRadius: 8,
                    shadowOffset: { width: 0, height: 2 },
                    elevation: 6,
                  })}
                >
                  <Ionicons name="arrow-down" size={13} color={colors.onAccent} />
                  <Text variant="caption" style={{ color: colors.onAccent, fontWeight: '700' }}>
                    Current line
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <LinearGradient
            pointerEvents="box-none"
            colors={['rgba(4,7,6,0)', 'rgba(4,7,6,0.9)', 'rgba(4,7,6,0.99)']}
            onLayout={(event) => {
              const measured = event.nativeEvent.layout.height;
              setControlsHeight((previous) =>
                Math.abs(previous - measured) < 1 ? previous : measured
              );
            }}
            style={[
              styles.controls,
              {
                paddingHorizontal: spacing.lg,
                paddingBottom: insets.bottom + spacing.sm,
              },
            ]}
          >
            {renderControls()}
          </LinearGradient>
        </>
      )}

      <LyricsSettingsSheet visible={settingsVisible} onClose={() => setSettingsVisible(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#040706',
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  controls: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 56,
  },
  topFade: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 64,
    zIndex: 2,
  },
  bottomFade: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 2,
  },
});
