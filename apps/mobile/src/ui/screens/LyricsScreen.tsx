import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import LinearGradient from 'react-native-linear-gradient';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { Artwork } from '../components/Artwork';
import { IconButton } from '../components/Buttons';
import { EmptyState, ErrorState, SkeletonBlock } from '../components/State';
import { SeekBar } from '../components/Playback';
import { colors, spacing } from '../theme';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { usePlayerProgressStore } from '../../services/player/playerProgressStore';
import { playerService } from '../../services/player/PlayerService';
import { useLyricsStore, SYNC_STEP_MS, SYNC_MAX_MS } from '../../services/lyrics/lyricsStore';
import { formatDuration } from '../../utils/format';
import { useReduceMotion } from '../../hooks/useReduceMotion';
import type { RootStackParamList } from '../../app/navigation/types';

const MANUAL_SCROLL_TIMEOUT = 4500;
const SUNG = '#FFFFFF';

/** Lines wrapped in brackets/parentheses are backing vocals in most LRC files. */
function isBackingVocal(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    (trimmed.startsWith('(') && trimmed.endsWith(')')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  );
}

/** Lines fade with distance from the active one, like a spotlight. */
function fadeFor(distance: number): number {
  const d = Math.abs(distance);
  const base = d === 1 ? 0.55 : d === 2 ? 0.4 : d === 3 ? 0.3 : 0.18;
  // Already-sung lines sit a touch further back than upcoming ones.
  return distance < 0 ? base * 0.82 : base;
}

/**
 * The active line with word-level karaoke fill. Progress is 0..1 across the
 * line; each word lights up as the estimated sung position passes it. Word
 * timing is interpolated from character length because LRC has no per-word
 * timestamps.
 */
function ActiveLine({
  text,
  progress,
  fontSize,
}: {
  text: string;
  progress: number;
  fontSize: number;
}) {
  const words = useMemo(() => {
    const tokens = text.split(/(\s+)/);
    const lettersOf = (token: string) => token.replace(/\s+/g, '').length;
    const total = tokens.reduce((sum, token) => sum + lettersOf(token), 0);
    return tokens.map((token, index) => {
      const before = tokens.slice(0, index).reduce((sum, previous) => sum + lettersOf(previous), 0);
      const start = total > 0 ? before / total : 1;
      const end = total > 0 ? (before + lettersOf(token)) / total : 1;
      return { token, start, end };
    });
  }, [text]);

  return (
    <Text
      style={{
        fontSize,
        lineHeight: Math.round(fontSize * 1.28),
        fontWeight: '800',
        color: SUNG,
        textShadowColor: 'rgba(255,255,255,0.22)',
        textShadowOffset: { width: 0, height: 0 },
        textShadowRadius: 16,
      }}
    >
      {words.map(({ token, start, end }, index) => {
        const wordProgress =
          end > start ? Math.min(1, Math.max(0, (progress - start) / (end - start))) : 1;
        const alpha = 0.28 + 0.72 * wordProgress;
        return (
          <Text
            key={`${index}-${token}`}
            style={{ color: `rgba(255,255,255,${alpha.toFixed(3)})` }}
          >
            {token}
          </Text>
        );
      })}
    </Text>
  );
}

export function LyricsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height, width } = useWindowDimensions();
  const isLandscape = width > height;
  const track = usePlayerStore(selectCurrentTrack);
  const status = usePlayerStore((state) => state.status);
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const durationMs = usePlayerProgressStore((state) => state.durationMs);
  const lyrics = useLyricsStore((state) => (track ? (state.cache[track.id] ?? null) : null));
  const loading = useLyricsStore((state) => (track ? Boolean(state.loading[track.id]) : false));
  const offset = useLyricsStore((state) => (track ? (state.offsets[track.id] ?? 0) : 0));
  const loadLyrics = useLyricsStore((state) => state.loadLyrics);
  const clearLyrics = useLyricsStore((state) => state.clearLyrics);
  const adjustSync = useLyricsStore((state) => state.adjustSync);
  const resetSync = useLyricsStore((state) => state.resetSync);

  const scrollRef = useRef<ScrollView>(null);
  const linePositions = useRef<Record<number, number>>({});
  const manualUntil = useRef(0);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [attemptedTrackId, setAttemptedTrackId] = useState<string | null>(null);
  const [forceLoading, setForceLoading] = useState(false);
  const [manual, setManual] = useState(false);
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    linePositions.current = {};
    if (!track) return;
    if (lyrics && (lyrics.lines.length > 0 || lyrics.plain)) return;
    let active = true;
    void loadLyrics(track).then(() => {
      if (active) setAttemptedTrackId(track.id);
    });
    return () => {
      active = false;
    };
    // Deliberately keyed by track; a cached plain/synced lyric needs no refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.id]);

  useEffect(
    () => () => {
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    },
    []
  );

  const synced = lyrics?.synced === true && lyrics.lines.length > 0;
  const effectivePosition = positionMs + offset;
  const activeIndex = useMemo(() => {
    if (!synced || !lyrics) return -1;
    let index = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (lyrics.lines[i].timeMs <= effectivePosition) index = i;
      else break;
    }
    return index;
  }, [synced, lyrics, effectivePosition]);

  // Word fill for the active line. The expected sung duration is estimated
  // from the line length so a long instrumental gap does not leave the line
  // half-lit while waiting for the next one.
  const activeProgress = useMemo(() => {
    if (!lyrics || activeIndex < 0) return 0;
    const line = lyrics.lines[activeIndex];
    if (!line) return 0;
    const nextStart = lyrics.lines[activeIndex + 1]?.timeMs ?? line.timeMs + 4000;
    const estimated = Math.min(
      8000,
      Math.max(1200, 600 + line.text.replace(/\s+/g, '').length * 70)
    );
    const span = Math.min(Math.max(400, nextStart - line.timeMs), estimated);
    return Math.min(1, Math.max(0, (effectivePosition - line.timeMs) / span));
  }, [lyrics, activeIndex, effectivePosition]);

  const activeIndexRef = useRef(activeIndex);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  const scrollToActive = (index: number) => {
    const y = linePositions.current[index];
    if (y == null) return;
    scrollRef.current?.scrollTo({
      y: Math.max(0, y - height * (isLandscape ? 0.38 : 0.32)),
      animated: !reduceMotion,
    });
  };

  /** Escape hatch from manual scrolling: jump straight back to the sung line. */
  const returnToCurrentLine = () => {
    manualUntil.current = 0;
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    setManual(false);
    const index = activeIndexRef.current;
    if (index >= 0) scrollToActive(index);
  };

  useEffect(() => {
    if (!synced || manual || activeIndex < 0) return;
    scrollToActive(activeIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, synced, manual, height]);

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

  // Wide layout: artwork + transport on the left, lyrics on the right. The
  // artwork shrinks so the controls always fit without covering the lyrics.
  const sideWidth = Math.min(width * 0.42, 460);
  const sideHeight = height - insets.top - insets.bottom;
  const artworkSize = Math.max(72, Math.min(sideWidth - spacing.xl, sideHeight - 185, 380));

  /**
   * Shared transport block: bottom sheet in portrait, left column in
   * landscape. `withTrackInfo` is the wide layout from the reference.
   */
  const renderControls = (withTrackInfo: boolean) => (
    <>
      <SeekBar onSeek={(value) => void playerService.seekTo(value)} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: -6 }}>
        <Text variant="caption" style={{ color: 'rgba(255,255,255,0.55)' }}>
          {formatDuration(positionMs)}
        </Text>
        <Text variant="caption" style={{ color: 'rgba(255,255,255,0.55)' }}>
          {durationMs > 0
            ? formatDuration(durationMs)
            : track.durationMs > 0
              ? formatDuration(track.durationMs)
              : '--:--'}
        </Text>
      </View>
      {withTrackInfo ? (
        <View style={{ alignItems: 'center', marginTop: 6, marginBottom: 2 }}>
          <Text variant="headline" numberOfLines={1}>
            {track.title}
          </Text>
          <Text variant="small" numberOfLines={1} style={{ color: 'rgba(255,255,255,0.6)' }}>
            {artistLine}
          </Text>
        </View>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: withTrackInfo ? spacing.lg : spacing.xl,
          marginTop: withTrackInfo ? spacing.xs : 0,
        }}
      >
        <IconButton
          icon="play-skip-back"
          label="Previous track"
          size={withTrackInfo ? 32 : 38}
          background="rgba(255,255,255,0.08)"
          onPress={() => void playerService.previous()}
        />
        <IconButton
          icon={status === 'playing' ? 'pause' : 'play'}
          label={status === 'playing' ? 'Pause' : 'Play'}
          size={withTrackInfo ? 44 : 54}
          background="#FFFFFF"
          color="#050807"
          onPress={() => void playerService.togglePlayPause()}
        />
        <IconButton
          icon="play-skip-forward"
          label="Next track"
          size={withTrackInfo ? 32 : 38}
          background="rgba(255,255,255,0.08)"
          onPress={() => void playerService.next()}
        />
      </View>
      {!withTrackInfo && synced ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
            marginTop: spacing.xs,
          }}
        >
          <IconButton
            icon="remove"
            label="Show lyrics 250 milliseconds later"
            size={30}
            background="rgba(255,255,255,0.08)"
            onPress={() => adjustSync(track.id, -SYNC_STEP_MS)}
          />
          <Pressable
            onPress={() => resetSync(track.id)}
            accessibilityRole="button"
            accessibilityLabel="Reset lyric timing"
            style={{ minWidth: 62, alignItems: 'center', paddingVertical: 4 }}
          >
            <Text
              variant="caption"
              style={{ color: offset !== 0 ? '#FFFFFF' : 'rgba(255,255,255,0.45)' }}
            >
              {offset === 0 ? 'SYNC' : `${offset > 0 ? '+' : ''}${(offset / 1000).toFixed(2)}s`}
            </Text>
            {offset !== 0 ? (
              <Text variant="micro" style={{ fontSize: 8, color: 'rgba(255,255,255,0.45)' }}>
                RESET
              </Text>
            ) : null}
          </Pressable>
          <IconButton
            icon="add"
            label="Show lyrics 250 milliseconds earlier"
            size={30}
            background="rgba(255,255,255,0.08)"
            onPress={() => adjustSync(track.id, SYNC_STEP_MS)}
          />
        </View>
      ) : null}
      {!withTrackInfo && synced && Math.abs(offset) >= SYNC_MAX_MS ? (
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

  const syncedPill = (
    <View style={styles.syncedPill}>
      <Text variant="micro" style={{ color: 'rgba(255,255,255,0.72)' }}>
        SYNCED
      </Text>
    </View>
  );

  return (
    <View style={styles.root}>
      {/* Album-art wash: a scaled, blurred copy of the cover tints the whole
          screen, then a dark gradient keeps the lyrics readable. */}
      {track.artworkUrl ? (
        <Image
          source={{ uri: track.artworkUrl }}
          blurRadius={48}
          resizeMode="cover"
          style={styles.artworkWash}
        />
      ) : null}
      <View
        style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.accent, opacity: 0.08 }]}
      />
      <LinearGradient
        colors={['rgba(4,7,6,0.35)', 'rgba(4,7,6,0.78)', 'rgba(4,7,6,0.97)']}
        locations={[0, 0.55, 1]}
        style={StyleSheet.absoluteFillObject}
      />

      <View
        style={{
          flex: 1,
          flexDirection: isLandscape ? 'row' : 'column',
          paddingTop: insets.top,
          paddingBottom: isLandscape ? insets.bottom : 0,
        }}
      >
        {isLandscape ? (
          <View
            style={{
              width: sideWidth,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              justifyContent: 'center',
            }}
          >
            <View style={{ alignSelf: 'center' }}>
              <Artwork uri={track.artworkUrl} size={artworkSize} radius={12} />
              <View style={{ position: 'absolute', top: 6, left: 6 }}>
                <IconButton
                  icon="chevron-down"
                  label="Close lyrics"
                  size={32}
                  background="rgba(4,7,6,0.66)"
                  onPress={() => navigation.goBack()}
                />
              </View>
              {synced ? (
                <View style={[styles.syncedPill, { position: 'absolute', top: 10, right: 8 }]}>
                  <Text variant="micro" style={{ color: 'rgba(255,255,255,0.72)' }}>
                    SYNCED
                  </Text>
                </View>
              ) : null}
            </View>
            <View style={{ marginTop: spacing.sm }}>{renderControls(true)}</View>
          </View>
        ) : (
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
            {synced ? syncedPill : null}
          </View>
        )}

        <View style={{ flex: 1 }}>
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingHorizontal: spacing.xl,
              paddingTop: spacing.lg,
              paddingBottom: isLandscape ? spacing.xxl : 250,
              minHeight: isLandscape ? undefined : height * 0.7,
            }}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onContentSizeChange={() => {
              if (activeIndexRef.current >= 0 && !manual) {
                requestAnimationFrame(() => scrollToActive(activeIndexRef.current));
              }
            }}
            onScrollBeginDrag={() => {
              manualUntil.current = Date.now() + MANUAL_SCROLL_TIMEOUT;
              setManual(true);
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
                message="LRCLIB could not be reached. Check your connection, then try again."
                onRetry={() => void retry()}
              />
            ) : null}

            {noLyricsFound ? (
              <EmptyState
                icon="mic-off-outline"
                title="No lyrics found"
                message="LRCLIB has no lyrics for this recording yet. Sinc will never fill in invented words."
                actionLabel="Search again"
                onAction={() => void retry()}
              />
            ) : null}

            {synced ? (
              <View>
                {lyrics?.lines.map((line, index) => {
                  const active = index === activeIndex;
                  const distance = activeIndex >= 0 ? index - activeIndex : 0;
                  const backing = isBackingVocal(line.text);
                  const fontSize = backing ? 17 : active ? 26 : 23;
                  const lineHeight = Math.round(fontSize * 1.28);
                  const opacity = active ? 1 : fadeFor(distance) * (backing ? 0.7 : 1);
                  return (
                    <Pressable
                      key={`${line.timeMs}-${index}`}
                      onPress={() => {
                        manualUntil.current = 0;
                        setManual(false);
                        void playerService.seekTo(Math.max(0, line.timeMs - offset));
                      }}
                      onLayout={(event) => {
                        linePositions.current[index] = event.nativeEvent.layout.y;
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Seek to ${line.text}`}
                      style={({ pressed }) => ({
                        paddingVertical: active ? 9 : 6,
                        opacity: pressed ? 0.55 : 1,
                      })}
                    >
                      {active ? (
                        <ActiveLine
                          text={line.text || '♪'}
                          progress={activeProgress}
                          fontSize={fontSize}
                        />
                      ) : (
                        <Text
                          style={{
                            fontSize,
                            lineHeight,
                            fontWeight: '700',
                            color: `rgba(255,255,255,${opacity.toFixed(3)})`,
                          }}
                        >
                          {line.text || '♪'}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
              </View>
            ) : hasLyrics ? (
              <Text
                style={{
                  fontSize: 20,
                  lineHeight: 32,
                  color: 'rgba(255,255,255,0.72)',
                  fontWeight: '600',
                }}
              >
                {lyrics?.plain ?? lyrics?.lines.map((line) => line.text).join('\n') ?? ''}
              </Text>
            ) : null}
          </ScrollView>

          {synced && manual && activeIndex >= 0 ? (
            <Pressable
              onPress={returnToCurrentLine}
              accessibilityRole="button"
              accessibilityLabel="Return to the current lyric line"
              style={({ pressed }) => ({
                position: 'absolute',
                alignSelf: 'center',
                bottom: isLandscape ? 16 : insets.bottom + 190,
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

      {!isLandscape ? (
        <LinearGradient
          pointerEvents="box-none"
          colors={['rgba(4,7,6,0)', 'rgba(4,7,6,0.82)', 'rgba(4,7,6,0.98)']}
          style={[
            styles.controls,
            {
              paddingHorizontal: spacing.lg,
              paddingBottom: insets.bottom + spacing.sm,
            },
          ]}
        >
          {renderControls(false)}
        </LinearGradient>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#040706',
  },
  artworkWash: {
    position: 'absolute',
    top: -80,
    left: -80,
    right: -80,
    bottom: -80,
    opacity: 0.7,
    transform: [{ scale: 1.15 }],
  },
  syncedPill: {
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
    paddingTop: 44,
  },
});
