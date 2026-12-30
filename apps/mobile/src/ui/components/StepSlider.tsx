import { useEffect, useRef, useState } from 'react';
import { PanResponder, View } from 'react-native';
import { colors } from '../theme';
import { seekRatioFromDrag, seekRatioFromTouch } from './seekMath';

const THUMB = 24;
const TRACK = 6;

/** A slider that stops at whole numbers. Tap anywhere on it, or drag. */
export function StepSlider({
  value,
  min,
  max,
  onChange,
  onDone,
  label,
  valueText,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Once at the end of a tap or drag, for values that are costly to apply. */
  onDone?: (value: number) => void;
  label: string;
  /** What a screen reader says for the value. */
  valueText: string;
}) {
  const width = useRef(1);
  const startRatio = useRef(0);
  const chosen = useRef(value);
  const choose = useRef<(ratio: number) => void>(() => {});
  const finish = useRef<() => void>(() => {});
  useEffect(() => {
    choose.current = (ratio) => {
      const next = Math.round(min + ratio * (max - min));
      chosen.current = next;
      if (next !== value) onChange(next);
    };
    finish.current = () => onDone?.(chosen.current);
  }, [max, min, onChange, onDone, value]);

  // Made once: a new responder would drop a drag that is under way.
  // eslint-disable-next-line react-hooks/refs
  const [pan] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // The page must not start to scroll in the middle of a drag.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        startRatio.current = seekRatioFromTouch(
          event.nativeEvent.locationX - THUMB / 2,
          width.current
        );
        choose.current(startRatio.current);
      },
      onPanResponderMove: (_event, gesture) =>
        choose.current(seekRatioFromDrag(startRatio.current, gesture.dx, width.current)),
      onPanResponderRelease: () => finish.current(),
      onPanResponderTerminate: () => finish.current(),
    })
  );

  const step = (by: number) => {
    const next = Math.min(max, Math.max(min, value + by));
    onChange(next);
    onDone?.(next);
  };
  const percent = `${((value - min) / (max - min)) * 100}%` as const;

  return (
    <View
      {...pan.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: value, text: valueText }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => step(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
      style={{ height: 44, justifyContent: 'center' }}
    >
      {/* Touches are measured from the view they land on, so that is always the outer one. */}
      <View
        pointerEvents="none"
        onLayout={(event) => {
          width.current = Math.max(1, event.nativeEvent.layout.width);
        }}
        style={{
          height: TRACK,
          marginHorizontal: THUMB / 2,
          borderRadius: TRACK / 2,
          backgroundColor: 'rgba(255,255,255,0.18)',
        }}
      >
        <View
          style={{
            width: percent,
            height: TRACK,
            borderRadius: TRACK / 2,
            backgroundColor: colors.accent,
          }}
        />
        <View
          style={{
            position: 'absolute',
            top: (TRACK - THUMB) / 2,
            left: percent,
            width: THUMB,
            height: THUMB,
            marginLeft: -THUMB / 2,
            borderRadius: THUMB / 2,
            backgroundColor: colors.white,
          }}
        />
      </View>
    </View>
  );
}
