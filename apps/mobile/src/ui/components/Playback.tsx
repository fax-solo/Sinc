import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { colors, miniPlayerHeight, radii, spacing } from '../theme';
import { Text } from './Text';
import { RoundPlayButton } from './Buttons';
import { CoverLight } from './CoverLight';
import { CrossfadeButton } from './Crossfade';
import { Rise, Springy } from './Motion';
import { CoverRecord, useRecordTints } from './Record';
import { CanvasLayer } from '../canvas/CanvasLayer';
import { useSongCanvas } from '../canvas/useSongCanvas';
import { useSwipeSkip } from './useSwipeSkip';
import {
  selectCurrentTrack,
  selectIsPreview,
  usePlayerStore,
  type RepeatMode,
  type ShuffleMode,
} from '../../services/player/playerStore';
import { usePlayerProgressStore } from '../../services/player/playerProgressStore';
import { playerService } from '../../services/player/PlayerService';
import type { RootStackParamList } from '../../app/navigation/types';
import { useLightEffects } from '../../hooks/useLightEffects';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { formatDuration } from '../../utils/format';
import { seekRatioFromDrag, seekRatioFromTouch } from './seekMath';
import { usePageSides } from '../../hooks/usePageSides';

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

export function ProgressLine({ color = colors.accent }: { color?: string }) {
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const durationMs = usePlayerProgressStore((state) => state.durationMs);
  const ratio = durationMs > 0 ? clamp(positionMs / durationMs, 0, 1) : 0;
  return (
    <View style={{ height: 2, backgroundColor: 'rgba(255,255,255,0.08)' }}>
      <View style={{ width: `${ratio * 100}%`, height: 2, backgroundColor: color }} />
    </View>
  );
}

interface SeekBarProps {
  onSeek: (positionMs: number) => void;
  showThumb?: boolean;
  tint?: string;
  trackColor?: string;
  /** A thicker bar whose thumb swells and names the time while scrubbing. */
  large?: boolean;
}

export function SeekBar({
  onSeek,
  showThumb = true,
  tint = colors.accent,
  trackColor = colors.border,
  large = false,
}: SeekBarProps) {
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const durationMs = usePlayerProgressStore((state) => state.durationMs);
  const [preview, setPreview] = useState<number | null>(null);
  const widthRef = useRef(1);
  const durationRef = useRef(durationMs);
  const previewRef = useRef<number | null>(null);
  /** Gesture start as a 0..1 ratio — drag deltas are pixels, not milliseconds. */
  const dragStartRatioRef = useRef(0);
  /** Guards against a gesture that began before duration/width were known. */
  const dragActiveRef = useRef(false);
  const onSeekRef = useRef(onSeek);

  useEffect(() => {
    durationRef.current = durationMs;
  }, [durationMs]);

  useEffect(() => {
    onSeekRef.current = onSeek;
  }, [onSeek]);

  const updatePreview = (value: number) => {
    previewRef.current = value;
    setPreview(value);
  };

  const clearPreview = () => {
    previewRef.current = null;
    setPreview(null);
  };

  // Gesture handlers only read these refs after mount; creating the responder
  // once keeps an in-flight drag stable across progress re-renders.
  const pan = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        // A parent scroll view must not steal an in-flight scrub.
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (event) => {
          if (widthRef.current <= 0 || durationRef.current <= 0) {
            dragActiveRef.current = false;
            return;
          }
          dragActiveRef.current = true;
          const ratio = seekRatioFromTouch(event.nativeEvent.locationX, widthRef.current);
          dragStartRatioRef.current = ratio;
          updatePreview(ratio * durationRef.current);
        },
        onPanResponderMove: (_event, gesture) => {
          if (!dragActiveRef.current) return;
          const width = widthRef.current;
          const duration = durationRef.current;
          if (width <= 0 || duration <= 0) return;
          const ratio = seekRatioFromDrag(dragStartRatioRef.current, gesture.dx, width);
          updatePreview(ratio * duration);
        },
        onPanResponderRelease: () => {
          if (!dragActiveRef.current) {
            clearPreview();
            return;
          }
          dragActiveRef.current = false;
          const value = previewRef.current;
          const duration = durationRef.current;
          if (value != null && duration > 0) {
            onSeekRef.current(Math.round(clamp(value, 0, duration)));
          }
          clearPreview();
        },
        onPanResponderTerminate: () => {
          dragActiveRef.current = false;
          clearPreview();
        },
      }),
    []
  );

  const scrubbing = preview !== null;
  const [grip] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!large) return;
    const animation = Animated.spring(grip, {
      toValue: scrubbing ? 1 : 0,
      friction: 6,
      tension: 160,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [grip, large, scrubbing]);

  const barHeight = large ? 6 : 4;
  const thumb = large ? 14 : 12;
  const renderValue = preview ?? positionMs;
  const ratio = durationMs > 0 ? clamp(renderValue / durationMs, 0, 1) : 0;

  const adjust = (deltaMs: number) => {
    if (durationMs <= 0) return;
    const next = clamp((preview ?? positionMs) + deltaMs, 0, durationMs);
    setPreview(next);
    onSeek(Math.round(next));
    setPreview(null);
  };

  return (
    <View
      {...pan.panHandlers}
      onLayout={(event) => {
        widthRef.current = Math.max(1, event.nativeEvent.layout.width);
      }}
      accessibilityRole="adjustable"
      accessibilityLabel="Playback position"
      accessibilityValue={{
        min: 0,
        max: Math.max(1, Math.round(durationMs / 1000)),
        now: Math.round(renderValue / 1000),
        text: `${Math.round(renderValue / 1000)} seconds`,
      }}
      accessibilityActions={[
        { name: 'increment', label: 'Seek forward' },
        { name: 'decrement', label: 'Seek backward' },
      ]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment') adjust(10_000);
        if (event.nativeEvent.actionName === 'decrement') adjust(-10_000);
      }}
      style={{
        height: 28,
        justifyContent: 'center',
        marginVertical: -8,
      }}
    >
      <View
        // Keep touch coordinates relative to the full-width bar even when the
        // finger lands on the fill or thumb.
        pointerEvents="none"
        style={{
          height: barHeight,
          borderRadius: barHeight / 2,
          backgroundColor: trackColor,
          overflow: 'visible',
        }}
      >
        <View
          style={{
            width: `${ratio * 100}%`,
            height: barHeight,
            borderRadius: barHeight / 2,
            backgroundColor: tint,
          }}
        />
        {showThumb ? (
          <Animated.View
            style={{
              position: 'absolute',
              top: (barHeight - thumb) / 2,
              left: `${ratio * 100}%`,
              width: thumb,
              height: thumb,
              marginLeft: -thumb / 2,
              borderRadius: thumb / 2,
              backgroundColor: large ? colors.white : tint,
              transform: [
                { scale: grip.interpolate({ inputRange: [0, 1], outputRange: [1, 1.6] }) },
              ],
            }}
          />
        ) : null}
        {large && scrubbing ? (
          <View style={[styles.bubble, { left: `${ratio * 100}%` }]}>
            <Text variant="bodyStrong" style={{ color: colors.background }}>
              {formatDuration(renderValue)}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function PlaybackControls({
  playing,
  loading,
  shuffle,
  repeat,
  onPlay,
  onPrevious,
  onNext,
  onShuffle,
  onRepeat,
  size = 'large',
}: {
  playing: boolean;
  loading: boolean;
  shuffle: ShuffleMode;
  repeat: RepeatMode;
  onPlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onShuffle: () => void;
  onRepeat: () => void;
  size?: 'large' | 'compact';
}) {
  const large = size === 'large';
  const slot = { width: large ? 48 : 38, height: large ? 48 : 38, ...styles.centre };
  const skipIcon = large ? 32 : 21;
  const modeIcon = large ? 23 : 18;

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      <Springy
        onPress={onShuffle}
        label={shuffle === 'on' ? 'Shuffle on' : 'Shuffle off'}
        state={{ selected: shuffle === 'on' }}
        give={0.82}
        style={slot}
      >
        <Ionicons
          name="shuffle"
          size={modeIcon}
          color={shuffle === 'on' ? colors.accent : colors.textSecondary}
        />
        {shuffle === 'on' ? <ActiveDot /> : null}
      </Springy>

      <Springy onPress={onPrevious} label="Previous track" hitSlop={6} give={0.82} style={slot}>
        <Ionicons name="play-skip-back" size={skipIcon} color={colors.text} />
      </Springy>

      <RoundPlayButton
        playing={playing}
        loading={loading}
        onPress={onPlay}
        size={large ? 78 : 48}
        label={playing ? 'Pause' : 'Play'}
      />

      <Springy onPress={onNext} label="Next track" hitSlop={6} give={0.82} style={slot}>
        <Ionicons name="play-skip-forward" size={skipIcon} color={colors.text} />
      </Springy>

      <Springy
        onPress={onRepeat}
        label={repeat === 'off' ? 'Repeat off' : repeat === 'one' ? 'Repeat one' : 'Repeat all'}
        state={{ selected: repeat !== 'off' }}
        give={0.82}
        style={slot}
      >
        <Ionicons
          name="repeat"
          size={modeIcon}
          color={repeat === 'off' ? colors.textSecondary : colors.accent}
        />
        {repeat === 'one' ? (
          <View style={styles.repeatOne}>
            <Text
              style={{ fontSize: 9, lineHeight: 12, fontWeight: '900', color: colors.onAccent }}
            >
              1
            </Text>
          </View>
        ) : null}
        {repeat === 'all' ? <ActiveDot /> : null}
      </Springy>
    </View>
  );
}

function ActiveDot() {
  return <View style={styles.activeDot} />;
}

/** Says that this is a short clip, not the song. Shown only when it is one. */
export function PreviewTag({ small = false }: { small?: boolean }) {
  const isPreview = usePlayerStore(selectIsPreview);
  if (!isPreview) return null;
  return (
    <View
      accessible
      accessibilityLabel="Preview. The full song is not available right now."
      style={[styles.previewTag, small ? styles.previewTagSmall : null]}
    >
      <Text
        style={{
          fontSize: small ? 10 : 12,
          lineHeight: small ? 14 : 16,
          fontWeight: '800',
          color: colors.background,
        }}
      >
        Preview
      </Text>
    </View>
  );
}

const MINI_MARGIN = 8;
const MINI_RECORD = 46;
/** The Canvas of the mini player, for the page where its picture is chosen. */
export const MINI_CANVAS = { width: MINI_RECORD, height: miniPlayerHeight - 10 };

/** The song that is on: a small record that keeps turning, or its Canvas. */
export function MiniPlayer() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { width } = usePageSides();
  const visible = useIsFocused();
  const tints = useRecordTints();
  const track = useVisiblePlayer(selectCurrentTrack);
  const status = useVisiblePlayer((state) => state.status);
  // A slow phone keeps its video decoder for the Player and the lyrics.
  const light = useLightEffects();
  const canvas = useSongCanvas(track ?? null, !light, 'mini');
  const { drag, panHandlers } = useSwipeSkip(
    () => void playerService.next(),
    () => void playerService.previous()
  );

  if (!track) return null;
  const playing = status === 'playing';
  const loading = status === 'loading';
  const artists = track.artists.map((artist) => artist.name).join(', ');

  return (
    <Rise style={{ paddingHorizontal: MINI_MARGIN, paddingTop: 6 }}>
      <View {...panHandlers} style={styles.mini}>
        <CoverLight
          uri={track.artworkUrl}
          width={width - MINI_MARGIN * 2}
          height={miniPlayerHeight}
          strength={0.5}
          fadeOut={false}
          style={StyleSheet.absoluteFill}
        />
        <View style={styles.miniShade} />
        <Pressable
          onPress={() => navigation.navigate('Player')}
          accessibilityRole="button"
          accessibilityLabel={`Open player. ${track.title} by ${artists}`}
          style={({ pressed }) => ({
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingLeft: 8,
            paddingRight: 10,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <Animated.View style={[styles.miniSong, { transform: [{ translateX: drag }] }]}>
            <View style={styles.miniCover}>
              <CoverRecord
                uri={track.artworkUrl}
                size={MINI_RECORD}
                spinning={playing && visible}
                tints={tints.slice(0, 1)}
                labelRatio={0.62}
              />
              <CanvasLayer
                uri={canvas.uri}
                playing={canvas.playing}
                framing={canvas.framing}
                onError={canvas.handleError}
                style={styles.miniCanvas}
              />
            </View>
            <Rise key={track.id} style={{ flex: 1, gap: 1 }}>
              <Text variant="bodyStrong" numberOfLines={1} style={{ fontSize: 15 }}>
                {track.title}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <PreviewTag small />
                <Text
                  variant="small"
                  numberOfLines={1}
                  style={{ flexShrink: 1, color: 'rgba(255,255,255,0.76)' }}
                >
                  {artists}
                </Text>
              </View>
            </Rise>
          </Animated.View>
          <CrossfadeButton />
          <RoundPlayButton
            playing={playing}
            loading={loading}
            onPress={(event) => {
              // The mini-player root opens the Now Playing screen; playback
              // controls inside it must be terminals, not navigation triggers.
              event.stopPropagation();
              void playerService.togglePlayPause();
            }}
            size={40}
            label={playing ? 'Pause' : 'Play'}
          />
          <Springy
            onPress={(event) => {
              event.stopPropagation();
              void playerService.next();
            }}
            label="Next track"
            hitSlop={8}
            give={0.82}
            style={{ width: 34, height: 40, ...styles.centre }}
          >
            <Ionicons name="play-skip-forward" size={21} color={colors.text} />
          </Springy>
        </Pressable>
        <View pointerEvents="none" style={styles.miniProgress}>
          <ProgressLine />
        </View>
      </View>
    </Rise>
  );
}

export function PlayerStatusLine({ status }: { status: string }) {
  if (status === 'error')
    return (
      <Text variant="caption" style={{ color: colors.error }}>
        Playback error
      </Text>
    );
  if (status === 'loading') return <Text variant="caption">Loading audio…</Text>;
  if (status === 'paused') return <Text variant="caption">Paused</Text>;
  return null;
}

/** Compact progress bar for the queue's current row. */
export function MiniProgress({ trackId }: { trackId: string }) {
  const position = usePlayerProgressStore((state) => state.positionMs);
  const duration = usePlayerProgressStore((state) => state.durationMs);
  if (!trackId || duration <= 0) return null;
  const ratio = clamp(position / duration, 0, 1);
  return (
    <View
      style={{
        height: 3,
        borderRadius: 2,
        backgroundColor: colors.border,
        overflow: 'hidden',
        marginTop: spacing.xs,
      }}
    >
      <View style={{ width: `${ratio * 100}%`, height: 3, backgroundColor: colors.accent }} />
    </View>
  );
}

export const playbackIconSize = { large: radii.full, compact: spacing.lg };

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
  bubble: {
    position: 'absolute',
    bottom: 22,
    width: 60,
    marginLeft: -30,
    paddingVertical: 4,
    borderRadius: radii.full,
    alignItems: 'center',
    backgroundColor: colors.white,
  },
  activeDot: {
    position: 'absolute',
    bottom: 4,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.accent,
  },
  previewTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.full,
    backgroundColor: 'rgba(255,255,255,0.86)',
  },
  previewTagSmall: { alignSelf: 'center', paddingHorizontal: 6, paddingVertical: 0 },
  repeatOne: {
    position: 'absolute',
    top: 7,
    right: 6,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mini: {
    height: miniPlayerHeight,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: colors.backgroundRaised,
  },
  miniShade: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: 'rgba(11,15,14,0.42)',
  },
  miniSong: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  miniCover: { ...MINI_CANVAS, justifyContent: 'center' },
  miniCanvas: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#0B0F0E',
  },
  miniProgress: { position: 'absolute', left: 14, right: 14, bottom: 0 },
});
