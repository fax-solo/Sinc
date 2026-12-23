/**
 * A non-active lyric row. Memoized: playback ticks never re-render it, only a
 * change of active line (distance) or preferences does.
 */
import { memo } from 'react';
import { Pressable } from 'react-native';
import type { LyricLine } from '@sinc/shared';
import { Text } from '../../components/Text';
import { isShapingSensitive } from './karaokeText';
import { cinematicFadeFor } from './lyricsLayout';

/** Lines fade with distance from the active one, like a spotlight. */
export function fadeFor(distance: number): number {
  const d = Math.abs(distance);
  const base = d === 1 ? 0.62 : d === 2 ? 0.48 : d === 3 ? 0.36 : 0.24;
  // Already-sung lines sit a touch further back than upcoming ones.
  return distance < 0 ? base * 0.86 : base;
}

export interface LyricRowProps {
  line: LyricLine;
  index: number;
  distance: number;
  align: 'left' | 'center' | 'right';
  fontScale: number;
  fontFamily?: string;
  padding: number;
  showTranslation: boolean;
  showRomanization: boolean;
  /** Spicy-inspired layout: smaller neighbours, stronger spotlight. */
  experimental?: boolean;
  /** Cinematic landscape layout: larger type, blue-gray neighbours. */
  cinematic?: boolean;
  onSeek: (timeMs: number) => void;
  onShare: (text: string) => void;
  onLayout: (index: number, y: number) => void;
}

export const LyricRow = memo(function LyricRow({
  line,
  index,
  distance,
  align,
  fontScale,
  fontFamily,
  padding,
  showTranslation,
  showRomanization,
  experimental = false,
  cinematic = false,
  onSeek,
  onShare,
  onLayout,
}: LyricRowProps) {
  const backing = (line.background?.length ?? 0) > 0;
  const fontSize =
    (cinematic ? (backing ? 22 : 28) : experimental ? (backing ? 16 : 20) : backing ? 17 : 23) *
    fontScale;
  const opacity = cinematic
    ? cinematicFadeFor(distance) * (backing ? 0.75 : 1)
    : fadeFor(distance) * (backing ? 0.7 : 1) * (experimental ? 0.82 : 1);
  const displayText = line.text || '♪';
  const backgroundText = (line.background ?? []).map((word) => word.text).join('');
  const primaryColor = cinematic
    ? `rgba(143,163,184,${opacity.toFixed(3)})`
    : `rgba(255,255,255,${opacity.toFixed(3)})`;

  return (
    <Pressable
      onPress={() => onSeek(line.timeMs)}
      onLongPress={() => onShare(line.text)}
      delayLongPress={350}
      onLayout={(event) => onLayout(index, event.nativeEvent.layout.y)}
      accessibilityRole="button"
      accessibilityLabel={`Seek to ${displayText}`}
      style={({ pressed }) => ({ paddingVertical: padding, opacity: pressed ? 0.55 : 1 })}
    >
      <Text
        style={{
          fontSize,
          lineHeight: Math.round(fontSize * (cinematic ? 1.3 : 1.28)),
          fontWeight: experimental || cinematic ? '800' : '700',
          textAlign: align,
          color: primaryColor,
          ...((experimental || cinematic) && !isShapingSensitive(displayText)
            ? { letterSpacing: -0.2 }
            : {}),
          ...(fontFamily ? { fontFamily } : {}),
        }}
      >
        {displayText}
      </Text>
      {backgroundText ? (
        <Text
          style={{
            fontSize: 15 * fontScale,
            lineHeight: Math.round(15 * fontScale * 1.28),
            fontWeight: '600',
            color: `rgba(255,255,255,${(opacity * 0.7).toFixed(3)})`,
            textAlign: align,
            paddingLeft: align === 'right' ? 0 : 14,
            paddingRight: align === 'right' ? 14 : 0,
            ...(fontFamily ? { fontFamily } : {}),
          }}
        >
          {backgroundText}
        </Text>
      ) : null}
      {showRomanization && line.romanization ? (
        <Text
          style={{
            fontSize: 13 * fontScale,
            lineHeight: Math.round(13 * fontScale * 1.3),
            fontWeight: '500',
            color: `rgba(255,255,255,${(opacity * 0.6).toFixed(3)})`,
            textAlign: align,
            ...(fontFamily ? { fontFamily } : {}),
          }}
        >
          {line.romanization}
        </Text>
      ) : null}
      {showTranslation && line.translation ? (
        <Text
          style={{
            fontSize: 14 * fontScale,
            lineHeight: Math.round(14 * fontScale * 1.3),
            fontWeight: '500',
            fontStyle: 'italic',
            color: `rgba(255,255,255,${(opacity * 0.65).toFixed(3)})`,
            textAlign: align,
            ...(fontFamily ? { fontFamily } : {}),
          }}
        >
          {line.translation}
        </Text>
      ) : null}
    </Pressable>
  );
});
