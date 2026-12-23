import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Easing, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton, TextButton } from '../components/Buttons';
import { colors, spacing } from '../theme';
import { useReduceMotion } from '../../hooks/useReduceMotion';
import { useProfileStore } from '../../features/profile/profileStore';
import {
  ONBOARDING_STEPS,
  stepIndex,
  type OnboardingStep,
} from '../../features/onboarding/onboardingModel';
import { useOnboardingStore } from '../../features/onboarding/onboardingStore';
import { OnboardingBackdrop } from './OnboardingBackdrop';
import { StepProgress } from './StepProgress';
import { WelcomeStep } from './steps/WelcomeStep';
import { IdentityStep } from './steps/IdentityStep';
import { GenresStep } from './steps/GenresStep';
import { ArtistsStep } from './steps/ArtistsStep';
import { FinishStep } from './steps/FinishStep';

/**
 * The first-launch flow itself. Steps are swapped behind a single native-driven
 * slide/fade: only the step container animates, never the lists inside it.
 * Every step is a plain view (no Modal windows), so the keyboard keeps working
 * with adjustResize and the hidden status bar is never re-shown by a dialog.
 */
export function OnboardingFlow() {
  const insets = useSafeAreaInsets();
  const osReduceMotion = useReduceMotion();
  const profileReduceMotion = useProfileStore((state) => state.reduceMotion);
  const reduceMotion = osReduceMotion || profileReduceMotion;

  const [activeStep, setActiveStep] = useState<OnboardingStep>(
    () => useOnboardingStore.getState().record?.step ?? 'welcome'
  );
  const [opacity] = useState(() => new Animated.Value(1));
  const [translateX] = useState(() => new Animated.Value(0));
  const transitioning = useRef(false);

  const goTo = useCallback(
    (next: OnboardingStep, direction: 1 | -1) => {
      if (transitioning.current || next === activeStep) return;
      useOnboardingStore.getState().setStep(next);

      if (reduceMotion) {
        setActiveStep(next);
        return;
      }

      transitioning.current = true;
      Animated.parallel([
        Animated.timing(opacity, {
          toValue: 0,
          duration: 130,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(translateX, {
          toValue: -direction * 28,
          duration: 130,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]).start(() => {
        setActiveStep(next);
        translateX.setValue(direction * 28);
        Animated.parallel([
          Animated.timing(opacity, {
            toValue: 1,
            duration: 220,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(translateX, {
            toValue: 0,
            duration: 220,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
        ]).start(() => {
          transitioning.current = false;
        });
      });
    },
    [activeStep, opacity, reduceMotion, translateX]
  );

  const goNext = useCallback(() => {
    const next = ONBOARDING_STEPS[stepIndex(activeStep) + 1];
    if (next) goTo(next, 1);
  }, [activeStep, goTo]);

  const goBack = useCallback(() => {
    const index = stepIndex(activeStep);
    if (index <= 0) return;
    const previous = ONBOARDING_STEPS[index - 1];
    if (previous) goTo(previous, -1);
  }, [activeStep, goTo]);

  const skip = useCallback(() => {
    useOnboardingStore.getState().skip();
  }, []);

  // Android hardware back walks the flow backwards instead of leaving the app.
  useEffect(() => {
    if (activeStep === 'welcome') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [activeStep, goBack]);

  const renderStep = () => {
    switch (activeStep) {
      case 'welcome':
        return <WelcomeStep onStart={() => goTo('identity', 1)} onSkip={skip} />;
      case 'identity':
        return <IdentityStep reduceMotion={reduceMotion} onNext={goNext} />;
      case 'genres':
        return <GenresStep reduceMotion={reduceMotion} onNext={goNext} />;
      case 'artists':
        return <ArtistsStep onNext={goNext} />;
      case 'finish':
        return <FinishStep reduceMotion={reduceMotion} />;
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <OnboardingBackdrop reduceMotion={reduceMotion} />
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        {activeStep !== 'welcome' ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.xs,
              paddingBottom: spacing.sm,
            }}
          >
            <IconButton
              icon="chevron-back"
              label="Go back"
              size={38}
              background={colors.card}
              onPress={goBack}
            />
            <StepProgress step={activeStep} />
            {activeStep === 'identity' ? (
              <TextButton label="Skip" onPress={skip} color={colors.textMuted} />
            ) : (
              <View style={{ width: 38 }} />
            )}
          </View>
        ) : null}

        <Animated.View
          style={{
            flex: 1,
            opacity,
            transform: [{ translateX }],
          }}
        >
          {renderStep()}
        </Animated.View>
      </View>
    </View>
  );
}
