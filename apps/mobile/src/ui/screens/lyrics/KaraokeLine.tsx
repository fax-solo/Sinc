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

export interface KaraokeStyleOptions {
  wordAnimation: boolean;
  highlightStyle: 'fill' | 'glow';
  activeWordIntensity: 'soft' | 'medium' | 'strong';
  showTranslation: boolean;
  showRomanization: boolean;
}

const GLOW: Record<KaraokeStyleOptions['activeWordIntensity'], { radius: number; alpha: number }> =
  {
    soft: { radius: 8, alpha: 0.35 },
    medium: { radius: 14, alpha: 0.55 },
    strong: { radius: 22, alpha: 0.8 },
  };

const UPCOMING = 'rgba(255,255,255,0.30)';
const SUNG = '#FFFFFF';

function splitGraphemes(text: string): string[] {
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        locale?: string,
        options?: { granularity: string }
      ) => { segment(input: string): Iterable<{ segment: string }> };
    }
  ).Segmenter;
  if (Segmenter) {
    try {
      return Array.from(
        new Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
        (part) => part.segment
      );
    } catch {
      // Fall through to code points.
    }
  }
  return Array.from(text);
}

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
}: WordUnitProps) {
  const glow = GLOW[intensity];

  if (status !== 'current') {
    return <RNText style={{ color: status === 'sung' ? SUNG : baseColor }}>{text}</RNText>;
  }

  const accent = highlightStyle === 'fill' ? colors.accent : '#FFFFFF';
  const shadow = {
    textShadowColor: `rgba(30, 215, 96, ${glow.alpha})`,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: glow.radius,
  };

  if (!animate) {
    return <RNText style={[{ color: accent }, shadow]}>{text}</RNText>;
  }

  const letters = splitGraphemes(text);
  const scaled = Math.min(1, Math.max(0, fraction)) * letters.length;
  const cut = Math.min(letters.length, Math.floor(scaled));
  const sub = cut < letters.length ? scaled - cut : 1;
  const sung = letters.slice(0, cut).join('');
  const current = letters[cut] ?? '';
  const pending = letters.slice(cut + 1).join('');

  return (
    <RNText>
      {sung ? <RNText style={{ color: accent }}>{sung}</RNText> : null}
      {current ? (
        <RNText
          style={[
            {
              color:
                highlightStyle === 'fill'
                  ? `rgba(30, 215, 96, ${(0.35 + 0.65 * sub).toFixed(3)})`
                  : `rgba(255,255,255, ${(0.45 + 0.55 * sub).toFixed(3)})`,
            },
            shadow,
          ]}
        >
          {current}
        </RNText>
      ) : null}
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
}: {
  words: LyricWord[];
  state: { index: number; fraction: number };
  animate: boolean;
  highlightStyle: KaraokeStyleOptions['highlightStyle'];
  intensity: KaraokeStyleOptions['activeWordIntensity'];
  baseColor: string;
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
  onSeek: (timeMs: number) => void;
  onShare: (text: string) => void;
}

export function KaraokeLine({
  line,
  nextLine,
  offset,
  fontSize,
  fontFamily,
  align,
  options,
  enabled,
  onSeek,
  onShare,
}: KaraokeLineProps) {
  const positionMs = useSmoothedPosition(enabled);
  const position = positionMs + offset;
  // An Animated.Value is a stable mutable handle, not render state; useMemo
  // keeps it for the component's lifetime without tripping the refs rule.
  const enter = useMemo(() => new Animated.Value(0), []);

  useEffect(() => {
    Animated.timing(enter, {
      toValue: 1,
      duration: 240,
      useNativeDriver: true,
    }).start();
  }, [enter]);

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
    const letters = splitGraphemes(displayText);
    const scaled = Math.min(1, Math.max(0, progress)) * letters.length;
    const cut = Math.min(letters.length, Math.floor(scaled));
    return {
      sung: letters.slice(0, cut).join(''),
      current: letters[cut] ?? '',
      pending: letters.slice(cut + 1).join(''),
      sub: cut < letters.length ? scaled - cut : 0,
    };
  }, [wordSynced, displayText, progress]);

  const glow = GLOW[options.activeWordIntensity];
  const lineHeight = Math.round(fontSize * 1.28);

  return (
    <Animated.View
      style={{
        opacity: enter,
        transform: [
          {
            translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }),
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
            fontWeight: '800',
            textAlign: align,
            ...(fontFamily ? { fontFamily } : {}),
            color: '#FFFFFF',
            textShadowColor: 'rgba(255,255,255,0.18)',
            textShadowOffset: { width: 0, height: 0 },
            textShadowRadius: 14,
          }}
        >
          {wordSynced ? (
            <TimedWords
              words={words}
              state={wordState}
              animate={options.wordAnimation}
              highlightStyle={options.highlightStyle}
              intensity={options.activeWordIntensity}
              baseColor={UPCOMING}
            />
          ) : (
            <>
              <RNText style={{ color: SUNG }}>{lineFill?.sung}</RNText>
              {lineFill?.current ? (
                <RNText
                  style={{
                    color: `rgba(30, 215, 96, ${(0.35 + 0.65 * lineFill.sub).toFixed(3)})`,
                    textShadowColor: `rgba(30, 215, 96, ${glow.alpha})`,
                    textShadowOffset: { width: 0, height: 0 },
                    textShadowRadius: glow.radius,
                  }}
                >
                  {lineFill.current}
                </RNText>
              ) : null}
              <RNText style={{ color: UPCOMING }}>{lineFill?.pending}</RNText>
            </>
          )}
        </RNText>

        {backgroundWords.length > 0 ? (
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
              animate={options.wordAnimation}
              highlightStyle={options.highlightStyle}
              intensity="soft"
              baseColor="rgba(255,255,255,0.34)"
            />
          </RNText>
        ) : null}

        {options.showRomanization && line.romanization ? (
          <RNText
            style={{
              fontSize: Math.max(12, fontSize * 0.6),
              lineHeight: Math.round(Math.max(12, fontSize * 0.6) * 1.3),
              fontWeight: '500',
              color: 'rgba(255,255,255,0.55)',
              textAlign: align,
              marginTop: 2,
              ...(fontFamily ? { fontFamily } : {}),
            }}
          >
            {line.romanization}
          </RNText>
        ) : null}

        {options.showTranslation && line.translation ? (
          <RNText
            style={{
              fontSize: Math.max(12, fontSize * 0.58),
              lineHeight: Math.round(Math.max(12, fontSize * 0.58) * 1.35),
              fontWeight: '500',
              fontStyle: 'italic',
              color: 'rgba(255,255,255,0.6)',
              textAlign: align,
              marginTop: 2,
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
}
