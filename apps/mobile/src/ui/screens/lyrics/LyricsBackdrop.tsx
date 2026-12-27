/**
 * Lyrics background layers.
 *
 * Four cheap modes: blurred artwork, an artwork-tinted gradient, a minimal
 * solid wash, or one slowly drifting animated layer (a single native-driven
 * loop, no per-frame JS). A dark scrim always sits on top so lyrics keep
 * contrast regardless of the artwork.
 */
import { memo, useEffect, useRef } from 'react';
import { Animated, Image, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { colors } from '../../theme';
import type {
  LyricsBackgroundBlur,
  LyricsBackgroundMode,
} from '../../../services/lyrics/lyricsPreferences';
import {
  BACKGROUND_BLUR_RADIUS,
  artworkFallbackMode,
} from '../../../services/lyrics/lyricsPreferences';
import { useLightEffects } from '../../../hooks/useLightEffects';
import type { Framing } from '../../../services/canvas/canvasChoices';
import { CanvasLayer } from '../../canvas/CanvasLayer';
import { MovingCover } from '../../canvas/MovingCover';
import { usePageSize } from '../../../hooks/usePageSize';

export interface LyricsBackdropProps {
  artworkUrl?: string;
  mode: LyricsBackgroundMode;
  blur: LyricsBackgroundBlur;
  reduceMotion: boolean;
  /** False when the screen is not focused: stops the decorative loop. */
  active?: boolean;
  /** Authorized Canvas for this exact recording, when one resolved. */
  canvasUri?: string | null;
  /** The Canvas moves with the music and rests when it is paused. */
  canvasPlaying?: boolean;
  canvasFraming?: Framing;
  /** The song has no video: its cover moves instead. */
  movingCover?: boolean;
  /** Cinematic navy treatment used by the two-column lyrics experience. */
  cinematic?: boolean;
  onCanvasError?: (message?: string) => void;
  onCanvasShowing?: (showing: boolean) => void;
}

/** Even enough to read a line anywhere, light enough to see the video. */
const CANVAS_SHADE = ['rgba(4,7,6,0.6)', 'rgba(4,7,6,0.42)', 'rgba(4,7,6,0.5)', 'rgba(4,7,6,0.9)'];
const CANVAS_SHADE_AT = [0, 0.22, 0.62, 1];
/** The blur's faded edges stay outside the screen. */
const ARTWORK_BLEED = 80;
/** Radius used on the small picture, whatever the setting asks for. */
const SMALL_BLUR = 9;
const noop = () => undefined;

export const LyricsBackdrop = memo(function LyricsBackdrop({
  artworkUrl,
  mode,
  blur,
  reduceMotion,
  active = true,
  canvasUri = null,
  canvasPlaying = false,
  canvasFraming,
  movingCover = false,
  cinematic = false,
  onCanvasError = noop,
  onCanvasShowing,
}: LyricsBackdropProps) {
  const drift = useRef(new Animated.Value(0)).current;
  const artworkFade = useRef(new Animated.Value(1)).current;
  const { width, height } = usePageSize();
  // Battery saver / low-RAM: keep the identity but shed the expensive layers -
  // the animated blob loop degrades to the static gradient and the artwork blur
  // is capped at the soft radius.
  const reduceEffects = useLightEffects();
  const fallbackMode = artworkFallbackMode(mode);
  const effectiveMode: LyricsBackgroundMode =
    reduceEffects && fallbackMode === 'animated' ? 'gradient' : fallbackMode;

  useEffect(() => {
    if (effectiveMode !== 'animated' || reduceMotion || !active) {
      drift.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(drift, { toValue: 1, duration: 16_000, useNativeDriver: true }),
        Animated.timing(drift, { toValue: 0, duration: 16_000, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [effectiveMode, reduceMotion, active, drift]);

  // A track change swaps the artwork underneath the lyrics. Fade the new one
  // in instead of popping; reduce-motion keeps the instant swap.
  useEffect(() => {
    if (reduceMotion) {
      artworkFade.setValue(1);
      return;
    }
    artworkFade.setValue(0);
    const animation = Animated.timing(artworkFade, {
      toValue: 1,
      duration: 480,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [artworkUrl, reduceMotion, artworkFade]);

  const blurRadius = reduceEffects
    ? Math.min(BACKGROUND_BLUR_RADIUS[blur], BACKGROUND_BLUR_RADIUS.soft)
    : BACKGROUND_BLUR_RADIUS[blur];
  // Blur a small picture and enlarge it: it looks the same, and the phone has a
  // fraction of the pixels to blur whenever the song changes.
  const shrink = Math.max(1, blurRadius / SMALL_BLUR);
  const artworkWidth = (width + ARTWORK_BLEED * 2) / shrink;
  const artworkHeight = (height + ARTWORK_BLEED * 2) / shrink;
  const showArtwork = Boolean(artworkUrl) && effectiveMode !== 'solid';
  const artworkOpacity =
    effectiveMode === 'artwork'
      ? cinematic
        ? 0.42
        : 0.7
      : effectiveMode === 'animated'
        ? 0.45
        : 0.18;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
      <View
        style={[
          StyleSheet.absoluteFillObject,
          { backgroundColor: cinematic ? '#02050B' : '#040706' },
        ]}
      />

      {showArtwork && artworkUrl ? (
        <Animated.View style={[styles.artworkWrap, { opacity: artworkFade }]}>
          <Image
            source={{ uri: artworkUrl }}
            blurRadius={blurRadius / shrink}
            resizeMethod="resize"
            resizeMode="cover"
            fadeDuration={0}
            style={{
              position: 'absolute',
              width: artworkWidth,
              height: artworkHeight,
              left: (width - artworkWidth) / 2,
              top: (height - artworkHeight) / 2,
              opacity: artworkOpacity,
              transform: [{ scale: shrink * 1.15 }],
            }}
          />
        </Animated.View>
      ) : null}

      {effectiveMode === 'gradient' ? (
        <LinearGradient
          colors={['rgba(7,19,12,0.9)', 'rgba(10,36,22,0.9)', 'rgba(4,7,6,0.98)']}
          locations={[0, 0.45, 1]}
          style={StyleSheet.absoluteFillObject}
        />
      ) : null}

      {effectiveMode === 'animated' ? (
        <>
          <Animated.View
            style={[
              styles.blob,
              {
                width: width * 0.9,
                height: width * 0.9,
                top: -width * 0.2,
                left: -width * 0.25,
                backgroundColor: 'rgba(30,215,96,0.16)',
                transform: [
                  {
                    translateX: drift.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, width * 0.12],
                    }),
                  },
                  {
                    translateY: drift.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, height * 0.05],
                    }),
                  },
                  { scale: drift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.18] }) },
                ],
              },
            ]}
          />
          <Animated.View
            style={[
              styles.blob,
              {
                width: width * 0.7,
                height: width * 0.7,
                bottom: -width * 0.1,
                right: -width * 0.2,
                backgroundColor: 'rgba(120,150,135,0.10)',
                transform: [
                  {
                    translateX: drift.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, -width * 0.1],
                    }),
                  },
                  {
                    translateY: drift.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, -height * 0.04],
                    }),
                  },
                  { scale: drift.interpolate({ inputRange: [0, 1], outputRange: [1.12, 1] }) },
                ],
              },
            ]}
          />
        </>
      ) : null}

      {cinematic ? (
        <View
          style={[StyleSheet.absoluteFillObject, { backgroundColor: '#1C3E6E', opacity: 0.22 }]}
        />
      ) : effectiveMode !== 'solid' ? (
        <View
          style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.accent, opacity: 0.05 }]}
        />
      ) : null}

      <LinearGradient
        colors={
          cinematic
            ? effectiveMode === 'solid'
              ? ['rgba(2,5,10,0.55)', 'rgba(2,4,8,0.92)']
              : ['rgba(2,5,10,0.28)', 'rgba(3,9,20,0.68)', 'rgba(1,3,8,0.97)']
            : effectiveMode === 'solid'
              ? ['rgba(4,7,6,0.55)', 'rgba(4,7,6,0.9)']
              : ['rgba(4,7,6,0.18)', 'rgba(4,7,6,0.55)', 'rgba(4,7,6,0.94)']
        }
        locations={effectiveMode === 'solid' ? [0, 1] : [0, 0.48, 1]}
        style={StyleSheet.absoluteFillObject}
      />

      {movingCover && artworkUrl ? (
        <MovingCover
          key={artworkUrl}
          uri={artworkUrl}
          playing={active && canvasPlaying}
          ground={cinematic ? '#02050B' : '#040706'}
        >
          <LinearGradient
            colors={CANVAS_SHADE}
            locations={CANVAS_SHADE_AT}
            style={StyleSheet.absoluteFillObject}
          />
        </MovingCover>
      ) : null}

      {/* Above the artwork's tint and shade: a Canvas brings its own colors. */}
      <CanvasLayer
        uri={canvasUri}
        playing={canvasPlaying}
        framing={canvasFraming}
        onError={onCanvasError}
        onShowing={onCanvasShowing}
        ground={cinematic ? '#02050B' : '#040706'}
      >
        <LinearGradient
          colors={CANVAS_SHADE}
          locations={CANVAS_SHADE_AT}
          style={StyleSheet.absoluteFillObject}
        />
      </CanvasLayer>
    </View>
  );
});

const styles = StyleSheet.create({
  artworkWrap: {
    ...StyleSheet.absoluteFillObject,
  },
  blob: {
    position: 'absolute',
    borderRadius: 9999,
  },
});
