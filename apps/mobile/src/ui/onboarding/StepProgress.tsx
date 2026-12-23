import { useEffect, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { colors } from '../theme';
import {
  ONBOARDING_STEPS,
  stepIndex,
  type OnboardingStep,
} from '../../features/onboarding/onboardingModel';

/**
 * Thin progress rail for the flow. The fill is one small view animated on the
 * JS driver (width cannot run natively) - the only non-native animation in
 * onboarding, and cheap enough for low-end devices.
 */
export function StepProgress({ step }: { step: OnboardingStep }) {
  const [progress] = useState(() => new Animated.Value(stepIndex(step)));

  useEffect(() => {
    Animated.timing(progress, {
      toValue: stepIndex(step),
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [progress, step]);

  const width = progress.interpolate({
    inputRange: [0, ONBOARDING_STEPS.length - 1],
    outputRange: ['0%', '100%'],
  });

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Setup progress"
      accessibilityValue={{
        min: 1,
        max: ONBOARDING_STEPS.length,
        now: stepIndex(step) + 1,
      }}
      style={{
        flex: 1,
        height: 3,
        borderRadius: 2,
        backgroundColor: 'rgba(255,255,255,0.10)',
        overflow: 'hidden',
      }}
    >
      <Animated.View
        style={{ width, height: '100%', borderRadius: 2, backgroundColor: colors.accent }}
      />
    </View>
  );
}
