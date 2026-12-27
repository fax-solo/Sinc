import { useEffect, useState } from 'react';
import { Animated, View } from 'react-native';
import { colors } from '../theme';
import {
  ONBOARDING_STEPS,
  stepIndex,
  type OnboardingStep,
} from '../../features/onboarding/onboardingModel';

/** The welcome screen and the optional account come before the record is made. */
const COUNTED_STEPS = ONBOARDING_STEPS.slice(stepIndex('identity'));

export function StepProgress({
  step,
  reduceMotion,
}: {
  step: OnboardingStep;
  reduceMotion: boolean;
}) {
  const current = stepIndex(step);
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Setup progress"
      accessibilityValue={{
        min: 1,
        max: COUNTED_STEPS.length,
        now: COUNTED_STEPS.indexOf(step) + 1,
      }}
      style={{ flex: 1, flexDirection: 'row', gap: 6 }}
    >
      {COUNTED_STEPS.map((item) => (
        <Segment key={item} filled={stepIndex(item) <= current} reduceMotion={reduceMotion} />
      ))}
    </View>
  );
}

function Segment({ filled, reduceMotion }: { filled: boolean; reduceMotion: boolean }) {
  const [fill] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduceMotion) {
      fill.setValue(filled ? 1 : 0);
      return;
    }
    Animated.spring(fill, {
      toValue: filled ? 1 : 0,
      friction: 9,
      tension: 50,
      useNativeDriver: true,
    }).start();
  }, [fill, filled, reduceMotion]);

  return (
    <View
      style={{
        flex: 1,
        height: 5,
        borderRadius: 3,
        overflow: 'hidden',
        backgroundColor: 'rgba(255,255,255,0.12)',
      }}
    >
      <Animated.View
        style={{ flex: 1, borderRadius: 3, backgroundColor: colors.accent, opacity: fill }}
      />
    </View>
  );
}
