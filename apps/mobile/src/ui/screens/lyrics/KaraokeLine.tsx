/**
 * The active lyric line.
 *
 * Only this component follows the playback clock: it re-renders ~10x/second
 * while the rest of the list stays memoized. With real word timestamps each
 * timed unit fills inside its own window; with line-only LRC the fill is spread
 * across the line. Word text is concatenated exactly as the source wrote it, so
 * Japanese/Chinese lines keep their original spacing.
 */
import { memo, useEffect, useMemo } from 'react';
import { Animated, Pressable, View } from 'react-native';
import { Text as RNText } from 'react-native';
import type { LyricLine, LyricWord } from '@sinc/shared';
import { colors } from '../../theme';
import {
  lineProgressAt,
  lineWindow,
  normalizeWords,
  wordStateAt,
} from '../../../services/lyrics/lyricSync';
import { useSmoothedPosition } from './useSmoothedPosition';
import { highlightSegments, interpolateAlpha, isShapingSensitive } from './karaokeText';

export interface KaraokeStyleOptions {
  wordAnimation: boolean;
  highlightStyle: 'fill' | 'glow';
  activeWordIntensity: 'soft' | 'medium' | 'strong';
  showTranslation: boolean;
  showRomanization: boolean;
  /** Spicy-inspired layout instead of the classic one. */
  experimental: boolean;
}

const GLOW: Record<KaraokeStyleOptions['activeWordIntensity'], { radius: number; alpha: number }> =
  {
    soft: { radius: 8, alpha: 0.35 },
    medium: { radius: 14, alpha: 0.55 },
    strong: { radius: 22, alpha: 0.8 },
  };

const UPCOMING = 'rgba(255,255,255,0.30)';
const UPCOMING_EXPERIMENTAL = 'rgba(255,255,255,0.42)';
const UPCOMING_ON_VIDEO = 'rgba(255,255,255,0.7)';
const SUNG = '#FFFFFF';

type WordStatus = 'sung' | 'current' | 'upcoming';

interface WordUnitProps {
  text: string;
  status: WordStatus;
  /** 0..1 progress inside the word (only meaningful when current). */
  fraction: number;
  animate: boolean;
  highlightStyle: KaraokeStyleOptions['highlightStyle'];
  intensity: KaraokeStyleOptions['activeWordIntensity'];
  baseColor: string;
  experimental: boolean;
  /** Cinematic landscape treatment: white spotlight, restrained glow. */
  cinematic: boolean;
  /** Drops the (expensive) glow shadow on constrained devices. */
  reduceEffects: boolean;
}

/**
 * One timed unit. Memoized on primitives: only the current word's fraction
 * changes between ticks, so the rest of the line reconciles to no work.
 */
const WordUnit = memo(function WordUnit({
  text,
  status,
  fraction,
  animate,
  highlightStyle,
  intensity,
  baseColor,
  experimental,
  cinematic,
  reduceEffects,
}: WordUnitProps) {
  const glow = GLOW[intensity];
  const white = experimental || cinematic;

  if (status !== 'current') {
    return (
      <RNText
        style={{
          color: status === 'sung' ? SUNG : baseColor,
          ...(experimental && status === 'sung' ? { opacity: 0.96 } : {}),
        }}
      >
        {text}
      </RNText>
    );
  }

  // Experimental keeps the sung text white (no green tint); classic uses the
  // accent for its fill style. Cinematic is always a white spotlight.
  const accent = white ? '#FFFFFF' : highlightStyle === 'fill' ? colors.accent : '#FFFFFF';
  const shadowRgb = white ? '255,255,255' : '30,215,96';
  const shadow = reduceEffects
    ? undefined
    : {
        textShadowColor: `rgba(${shadowRgb}, ${
          experimental ? Math.min(1, glow.alpha + 0.15) : cinematic ? glow.alpha * 0.45 : glow.alpha
        })`,
        textShadowOffset: { width: 0, height: 0 },
        textShadowRadius: experimental
          ? glow.radius + 4
          : cinematic
            ? glow.radius * 0.6
            : glow.radius,
      };

  if (!animate) {
    return <RNText style={[{ color: accent }, shadow]}>{text}</RNText>;
  }

  // Arabic and other joining scripts must never be split into per-letter
  // Text nodes: each fragment would lose its contextual glyph forms. Animate
  // the whole word's colour instead, keeping the run shaped by the platform.
  if (isShapingSensitive(text)) {
    const alpha = interpolateAlpha(fraction, 0.45, 1);
    const color = white
      ? `rgba(255,255,255,${alpha.toFixed(3)})`
      : highlightStyle === 'fill'
        ? `rgba(30, 215, 96, ${alpha.toFixed(3)})`
        : `rgba(255,255,255,${alpha.toFixed(3)})`;
    return <RNText style={[{ color }, shadow]}>{text}</RNText>;
  }

  const segments = highlightSegments(text, fraction);
  if (!segments) return <RNText style={[{ color: accent }, shadow]}>{text}</RNText>;
  const { sung, current, pending, sub } = segments;

  const currentColor = cinematic
    ? `rgba(255,255,255,${(0.55 + 0.45 * sub).toFixed(3)})`
    : experimental
      ? `rgba(255,255,255,${(0.45 + 0.55 * sub).toFixed(3)})`
      : highlightStyle === 'fill'
        ? `rgba(30, 215, 96, ${(0.35 + 0.65 * sub).toFixed(3)})`
        : `rgba(255,255,255, ${(0.45 + 0.55 * sub).toFixed(3)})`;

  return (
    <RNText>
      {sung ? <RNText style={{ color: accent }}>{sung}</RNText> : null}
      {current ? <RNText style={[{ color: currentColor }, shadow]}>{current}</RNText> : null}
      {pending ? <RNText style={{ color: baseColor }}>{pending}</RNText> : null}
    </RNText>
  );
});

function statusFor(index: number, state: { index: number }): WordStatus {
  if (index < state.index) return 'sung';
  if (index === state.index) return 'current';
  return 'upcoming';
}

function fractionFor(index: number, state: { index: number; fraction: number }): number {
  return index === state.index ? state.fraction : index < state.index ? 1 : 0;
}

function TimedWords({
  words,
  state,
  animate,
  highlightStyle,
  intensity,
  baseColor,
  experimental,
  cinematic,
  reduceEffects,
}: {
  words: LyricWord[];
  state: { index: number; fraction: number };
  animate: boolean;
  highlightStyle: KaraokeStyleOptions['highlightStyle'];
  intensity: KaraokeStyleOptions['activeWordIntensity'];
  baseColor: string;
  experimental: boolean;
  cinematic: boolean;
  reduceEffects: boolean;
}) {
  return (
    <>
      {words.map((word, index) => (
        <WordUnit
          key={`${index}-${word.timeMs}-${word.text}`}
          text={word.text}
          status={statusFor(index, state)}
          fraction={fractionFor(index, state)}
          animate={animate}
          highlightStyle={highlightStyle}
          intensity={intensity}
          baseColor={baseColor}
          experimental={experimental}
          cinematic={cinematic}
          reduceEffects={reduceEffects}
        />
      ))}
    </>
  );
}

export interface KaraokeLineProps {
  line: LyricLine;
  nextLine?: LyricLine;
  offset: number;
  fontSize: number;
  fontFamily?: string;
  align: 'left' | 'center' | 'right';
  options: KaraokeStyleOptions;
  /** The screen is focused; stops the ticker when navigated away. */
  enabled: boolean;
  /** Suppresses decorative motion (word fill, enter transition). */
  reduceMotion?: boolean;
  /** Drops glow shadows on low-RAM / battery-saver devices. */
  reduceEffects?: boolean;
  /** Cinematic two-column treatment: white spotlight, blue-gray neighbours. */
  cinematic?: boolean;
  /** A Canvas is playing behind the lyrics. */
  onVideo?: boolean;
  onSeek: (timeMs: number) => void;
  onShare: (text: string) => void;
}

/**
 * Memoized so unrelated screen updates (opening a settings sheet, a seek bar
 * tick elsewhere) never re-render the active line's subtree. Its own smoothed
 * clock still re-renders it every displayed frame while it is the active line.
 */
export const KaraokeLine = memo(function KaraokeLine({
  line,
  nextLine,
  offset,
  fontSize,
  fontFamily,
  align,
  options,
  enabled,
  reduceMotion = false,
  reduceEffects = false,
  cinematic = false,
  onVideo = false,
  onSeek,
  onShare,
}: KaraokeLineProps) {
  const positionMs = useSmoothedPosition(enabled);
  const position = positionMs + offset;
  const experimental = options.experimental;
  // Cinematic mode spotlights the whole active line in white; muted blue-gray
  // belongs to the surrounding lines, not to the line the singer is on.
  const upcomingColor = onVideo
    ? UPCOMING_ON_VIDEO
    : cinematic
      ? 'rgba(255,255,255,0.92)'
      : experimental
        ? UPCOMING_EXPERIMENTAL
        : UPCOMING;
  // An Animated.Value is a stable mutable handle, not render state; useMemo
  // keeps it for the component's lifetime without tripping the refs rule.
  const enter = useMemo(() => new Animated.Value(0), []);

  useEffect(() => {
    if (reduceMotion) {
      enter.setValue(1);
      return;
    }
    const animation = Animated.timing(enter, {
      toValue: 1,
      duration: 240,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [enter, reduceMotion]);

  const words = useMemo(() => normalizeWords(line.words), [line.words]);
  const backgroundWords = useMemo(() => normalizeWords(line.background), [line.background]);
  const wordSynced = words.length > 0;
  const wordState = wordStateAt(words, position);
  const backgroundState = wordStateAt(backgroundWords, position);
  const timing = lineWindow(line, nextLine?.timeMs);
  const progress = lineProgressAt(line, position, nextLine?.timeMs);
  const displayText = line.text || '♪';

  const gapMs = nextLine ? nextLine.timeMs - timing.endMs : 0;
  const showDots = gapMs > 6000 && position > timing.endMs;
  const gapProgress = showDots ? Math.min(1, (position - timing.endMs) / gapMs) : 0;

  const lineFill = useMemo(() => {
    if (wordSynced) return null;
    return highlightSegments(displayText, progress);
  }, [wordSynced, displayText, progress]);
  // Arabic (and other joining scripts) cannot be split for a progressive fill:
  // render the complete line and interpolate its colour instead.
  const wholeRunLine = !wordSynced && isShapingSensitive(displayText);

  const glow = GLOW[options.activeWordIntensity];
  const lineHeight = Math.round(fontSize * (experimental ? 1.22 : 1.28));
  const backingAlign: 'flex-start' | 'center' | 'flex-end' =
    align === 'right' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start';

  return (
    <Animated.View
      style={{
        // From dim, not from nothing: the line was already readable before.
        opacity: enter.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }),
        transform: [
          {
            translateY: enter.interpolate({
              inputRange: [0, 1],
              outputRange: [experimental ? 16 : 10, 0],
            }),
          },
          {
            // No visual change in classic mode; the Spicy-style line settles
            // into place with a slight scale.
            scale: enter.interpolate({
              inputRange: [0, 1],
              outputRange: [experimental ? 0.96 : 1, 1],
            }),
          },
        ],
      }}
    >
      <Pressable
        onPress={() => onSeek(line.timeMs)}
        onLongPress={() => onShare(line.text)}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={`Seek to ${displayText}`}
      >
        <RNText
          style={{
            fontSize,
            lineHeight,
            fontWeight: experimental ? '900' : '800',
            textAlign: align,
            ...(fontFamily ? { fontFamily } : {}),
            // Letter spacing breaks Arabic joining; only apply it to runs the
            // platform shapes per character anyway.
            ...((experimental || cinematic) && !isShapingSensitive(displayText)
              ? { letterSpacing: experimental ? -0.4 : -0.2 }
              : {}),
            color: '#FFFFFF',
            ...(reduceEffects
              ? {}
              : {
                  textShadowColor: cinematic ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.18)',
                  textShadowOffset: { width: 0, height: 0 },
                  textShadowRadius: cinematic ? 8 : experimental ? 18 : 14,
                }),
          }}
        >
          {wordSynced ? (
            <TimedWords
              words={words}
              state={wordState}
              animate={options.wordAnimation && !reduceMotion}
              highlightStyle={options.highlightStyle}
              intensity={options.activeWordIntensity}
              baseColor={upcomingColor}
              experimental={experimental}
              cinematic={cinematic}
              reduceEffects={reduceEffects}
            />
          ) : wholeRunLine ? (
            <RNText
              style={{
                color: reduceMotion
                  ? '#FFFFFF'
                  : experimental || cinematic
                    ? `rgba(255,255,255,${interpolateAlpha(progress).toFixed(3)})`
                    : `rgba(30, 215, 96, ${interpolateAlpha(progress, 0.35, 1).toFixed(3)})`,
                ...(reduceEffects
                  ? {}
                  : {
                      textShadowColor:
                        experimental || cinematic
                          ? `rgba(255,255,255,${cinematic ? glow.alpha * 0.45 : glow.alpha})`
                          : `rgba(30, 215, 96, ${glow.alpha})`,
                      textShadowOffset: { width: 0, height: 0 },
                      textShadowRadius: cinematic ? glow.radius * 0.6 : glow.radius,
                    }),
              }}
            >
              {displayText}
            </RNText>
          ) : (
            <>
              <RNText style={{ color: SUNG }}>{lineFill?.sung}</RNText>
              {lineFill?.current ? (
                <RNText
                  style={{
                    color: reduceMotion
                      ? experimental || cinematic
                        ? '#FFFFFF'
                        : colors.accent
                      : cinematic
                        ? `rgba(255,255,255,${(0.55 + 0.45 * lineFill.sub).toFixed(3)})`
                        : experimental
                          ? `rgba(255,255,255,${(0.45 + 0.55 * lineFill.sub).toFixed(3)})`
                          : `rgba(30, 215, 96, ${(0.35 + 0.65 * lineFill.sub).toFixed(3)})`,
                    ...(reduceEffects
                      ? {}
                      : {
                          textShadowColor:
                            experimental || cinematic
                              ? `rgba(255,255,255,${cinematic ? glow.alpha * 0.45 : glow.alpha})`
                              : `rgba(30, 215, 96, ${glow.alpha})`,
                          textShadowOffset: { width: 0, height: 0 },
                          textShadowRadius: cinematic ? glow.radius * 0.6 : glow.radius,
                        }),
                  }}
                >
                  {lineFill.current}
                </RNText>
              ) : null}
              <RNText style={{ color: upcomingColor }}>{lineFill?.pending}</RNText>
            </>
          )}
        </RNText>

        {backgroundWords.length > 0 ? (
          experimental ? (
            <View
              style={{
                alignSelf: backingAlign,
                maxWidth: '100%',
                marginTop: 5,
                paddingHorizontal: 9,
                paddingVertical: 3,
                borderRadius: 10,
                backgroundColor: 'rgba(255,255,255,0.05)',
                borderWidth: 1,
                borderColor: 'rgba(255,255,255,0.07)',
              }}
            >
              <RNText
                style={{
                  fontSize: Math.max(12, fontSize * 0.55),
                  lineHeight: Math.round(Math.max(12, fontSize * 0.55) * 1.3),
                  fontWeight: '600',
                  fontStyle: 'italic',
                  color: 'rgba(255,255,255,0.58)',
                  textAlign: align,
                  ...(fontFamily ? { fontFamily } : {}),
                }}
              >
                <TimedWords
                  words={backgroundWords}
                  state={backgroundState}
                  animate={options.wordAnimation && !reduceMotion}
                  highlightStyle={options.highlightStyle}
                  intensity="soft"
                  baseColor="rgba(255,255,255,0.38)"
                  experimental
                  cinematic={false}
                  reduceEffects={reduceEffects}
                />
              </RNText>
            </View>
          ) : (
            <RNText
              style={{
                fontSize: Math.max(13, fontSize * 0.66),
                lineHeight: Math.round(Math.max(13, fontSize * 0.66) * 1.3),
                fontWeight: '600',
                color: 'rgba(255,255,255,0.5)',
                textAlign: align,
                marginTop: 2,
                ...(fontFamily ? { fontFamily } : {}),
              }}
            >
              <TimedWords
                words={backgroundWords}
                state={backgroundState}
                animate={options.wordAnimation && !reduceMotion}
                highlightStyle={options.highlightStyle}
                intensity="soft"
                baseColor="rgba(255,255,255,0.34)"
                experimental={false}
                cinematic={false}
                reduceEffects={reduceEffects}
              />
            </RNText>
          )
        ) : null}

        {options.showRomanization && line.romanization ? (
          <RNText
            style={{
              fontSize: Math.max(12, fontSize * (experimental ? 0.54 : 0.6)),
              lineHeight: Math.round(Math.max(12, fontSize * (experimental ? 0.54 : 0.6)) * 1.3),
              fontWeight: experimental ? '600' : '500',
              color: experimental ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.55)',
              textAlign: align,
              marginTop: experimental ? 4 : 2,
              ...(experimental ? { letterSpacing: 0.3 } : {}),
              ...(fontFamily ? { fontFamily } : {}),
            }}
          >
            {line.romanization}
          </RNText>
        ) : null}

        {options.showTranslation && line.translation ? (
          <RNText
            style={{
              fontSize: Math.max(12, fontSize * (experimental ? 0.52 : 0.58)),
              lineHeight: Math.round(Math.max(12, fontSize * (experimental ? 0.52 : 0.58)) * 1.35),
              fontWeight: '500',
              fontStyle: 'italic',
              color: experimental ? 'rgba(255,255,255,0.58)' : 'rgba(255,255,255,0.6)',
              textAlign: align,
              marginTop: experimental ? 3 : 2,
              ...(fontFamily ? { fontFamily } : {}),
            }}
          >
            {line.translation}
          </RNText>
        ) : null}

        {showDots ? (
          <View
            style={{
              flexDirection: 'row',
              gap: 7,
              marginTop: 6,
              paddingLeft: 2,
              justifyContent:
                align === 'right' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start',
            }}
          >
            {[0, 1, 2].map((dot) => {
              const alpha = Math.max(0, Math.min(1, gapProgress * 3 - dot));
              return (
                <View
                  key={dot}
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: 2.5,
                    backgroundColor: `rgba(30, 215, 96, ${(0.2 + 0.7 * alpha).toFixed(3)})`,
                  }}
                />
              );
            })}
          </View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
});
