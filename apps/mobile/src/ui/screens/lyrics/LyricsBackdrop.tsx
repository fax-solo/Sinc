/**
 * Lyrics background layers.
 *
 * Four cheap modes: blurred artwork, an artwork-tinted gradient, a minimal
 * solid wash, or one slowly drifting animated layer (a single native-driven
 * loop, no per-frame JS). A dark scrim always sits on top so lyrics keep
 * contrast regardless of the artwork.
 */
import { memo, useEffect, useRef } from 'react';
import { Animated, Image, StyleSheet, View, useWindowDimensions } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { colors } from '../../theme';
import type {
  LyricsBackgroundBlur,
  LyricsBackgroundMode,
} from '../../../services/lyrics/lyricsPreferences';
import {
  BACKGROUND_BLUR_RADIUS,
  artworkFallbackMode,
  backgroundAllowsCanvas,
} from '../../../services/lyrics/lyricsPreferences';
import { useDevicePerformance } from '../../../services/display/devicePerformance';
import { CanvasVideo } from './CanvasVideo';

export interface LyricsBackdropProps {
  artworkUrl?: string;
  mode: LyricsBackgroundMode;
  blur: LyricsBackgroundBlur;
  reduceMotion: boolean;
  /** False when the screen is not focused: stops the decorative loop. */
  active?: boolean;
  /** Authorized Canvas for this exact recording, when one resolved. */
  canvasUri?: string | null;
  /** Whether the Canvas may decode right now (focus + foreground). */
  canvasActive?: boolean;
  /** Cinematic navy treatment used by the two-column lyrics experience. */
  cinematic?: boolean;
  onCanvasError?: (message: string) => void;
}

export const LyricsBackdrop = memo(function LyricsBackdrop({
  artworkUrl,
  mode,
  blur,
  reduceMotion,
  active = true,
  canvasUri,
  canvasActive = active,
  cinematic = false,
  onCanvasError,
}: LyricsBackdropProps) {
  const drift = useRef(new Animated.Value(0)).current;
  const artworkFade = useRef(new Animated.Value(1)).current;
  const { width, height } = useWindowDimensions();
  const { powerSaveMode, lowRamDevice } = useDevicePerformance();
  // Battery saver / low-RAM: keep the identity but shed the expensive layers -
  // the animated blob loop degrades to the static gradient and the artwork blur
  // is capped at the soft radius.
  const reduceEffects = powerSaveMode || lowRamDevice;
  // Canvas modes are a source preference on top of the artwork treatment.
  // Gradient/solid/animated are explicit non-Canvas choices.
  const wantsCanvas = backgroundAllowsCanvas(mode);
  const fallbackMode = artworkFallbackMode(mode);
  const effectiveMode: LyricsBackgroundMode =
    reduceEffects && fallbackMode === 'animated' ? 'gradient' : fallbackMode;
  const showCanvas = wantsCanvas && !reduceEffects && Boolean(canvasUri);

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
  const showArtwork = Boolean(artworkUrl) && effectiveMode !== 'solid';
  const artworkOpacity =
    effectiveMode === 'artwork'
      ? cinematic
        ? showCanvas
          ? 0.2
          : 0.42
        : 0.7
      : effectiveMode === 'animated'
        ? 0.45
        : showCanvas
          ? 0.22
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
            blurRadius={blurRadius}
            resizeMethod="resize"
            resizeMode="cover"
            fadeDuration={0}
            style={[styles.artwork, { opacity: artworkOpacity }]}
          />
        </Animated.View>
      ) : null}

      {showCanvas && canvasUri ? (
        <CanvasVideo
          uri={canvasUri}
          active={canvasActive}
          style={StyleSheet.absoluteFillObject}
          onError={onCanvasError}
        />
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
    </View>
  );
});

const styles = StyleSheet.create({
  artworkWrap: {
    ...StyleSheet.absoluteFillObject,
  },
  artwork: {
    position: 'absolute',
    top: -80,
    left: -80,
    right: -80,
    bottom: -80,
    transform: [{ scale: 1.15 }],
  },
  blob: {
    position: 'absolute',
    borderRadius: 9999,
  },
});
