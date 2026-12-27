import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, Easing, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton, TextButton } from '../components/Buttons';
import { NoteBurst } from '../components/Motion';
import { colors, radii, spacing } from '../theme';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import {
  ONBOARDING_STEPS,
  emptyOnboardingDraft,
  stepIndex,
  type OnboardingStep,
} from '../../features/onboarding/onboardingModel';
import {
  useOnboardingStore,
  type FinishOnboardingResult,
} from '../../features/onboarding/onboardingStore';
import { CoverWall } from './CoverWall';
import { OnboardingBackdrop } from './OnboardingBackdrop';
import { RecordContext } from './RecordContext';
import { StepProgress } from './StepProgress';
import { Vinyl } from './Vinyl';
import { genreColor } from './palette';
import { HEADER_HEIGHT, createStage } from './stage';
import { WelcomeStep } from './steps/WelcomeStep';
import { AccountStep } from './steps/AccountStep';
import { IdentityStep } from './steps/IdentityStep';
import { GenresStep } from './steps/GenresStep';
import { ArtistsStep } from './steps/ArtistsStep';
import { FinishStep } from './steps/FinishStep';
import type { AccountMode } from '../../features/account/useAccountForm';
import { useAccountStore } from '../../services/online/accountStore';
import { isOnlineConfigured } from '../../services/online/onlineApi';
import { usePageSides } from '../../hooks/usePageSides';
import { usePageSize } from '../../hooks/usePageSize';

const EMPTY_DRAFT = emptyOnboardingDraft();

/**
 * First launch as pressing a record. Behind the welcome wall of covers waits one
 * vinyl that travels between the other steps. Every answer changes it: the photo
 * becomes its label, each genre cuts a coloured groove, and it ends up in a
 * sleeve with the person's name on it.
 *
 * Every step is a plain view (no Modal windows), so the keyboard keeps working
 * with adjustResize and the hidden status bar is never re-shown by a dialog.
 */
export function OnboardingFlow() {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const { height } = useWindowDimensions();
  const { width } = usePageSize();
  const reduceMotion = useCalmMotion();
  const draft = useOnboardingStore((state) => state.record?.draft ?? EMPTY_DRAFT);

  // The keyboard can shrink the window; the record must not jump because of it.
  const [frame, setFrame] = useState({ width, height });
  if (frame.width !== width || height > frame.height) setFrame({ width, height });
  const stage = useMemo(
    () => createStage(frame.width, frame.height, insets.top),
    [frame, insets.top]
  );

  const [activeStep, setActiveStep] = useState<OnboardingStep>(
    () => useOnboardingStore.getState().record?.step ?? 'welcome'
  );
  // The record leaves for the next step before the words have changed.
  const [recordStep, setRecordStep] = useState(activeStep);
  const [burst, setBurst] = useState(0);
  const [accountMode, setAccountMode] = useState<AccountMode>('create');
  const signedIn = useAccountStore((state) => state.token !== null);
  const place = stage.places[recordStep];

  const [motion] = useState(() => ({
    content: new Animated.Value(1),
    slide: new Animated.Value(0),
    x: new Animated.Value(place.x),
    y: new Animated.Value(place.y + (reduceMotion ? 0 : frame.height * 0.7)),
    scale: new Animated.Value(place.diameter / stage.baseDiameter),
    bump: new Animated.Value(1),
    turn: new Animated.Value(0),
    scrollY: new Animated.Value(0),
    leave: new Animated.Value(0),
  }));
  const transitioning = useRef(false);
  const leaving = useRef(false);

  useEffect(() => {
    const targets: Array<[Animated.Value, number]> = [
      [motion.x, place.x],
      [motion.y, place.y],
      [motion.scale, place.diameter / stage.baseDiameter],
      [motion.scrollY, 0],
    ];
    if (reduceMotion) {
      for (const [value, target] of targets) value.setValue(target);
      return;
    }
    Animated.parallel(
      targets.map(([value, toValue]) =>
        Animated.spring(value, { toValue, friction: 9, tension: 42, useNativeDriver: true })
      )
    ).start();
  }, [motion, place, reduceMotion, stage.baseDiameter]);

  // Every new groove gives the record a little push.
  const grooveCount = draft.genres.length;
  const previousGrooves = useRef(grooveCount);
  useEffect(() => {
    const added = grooveCount > previousGrooves.current;
    previousGrooves.current = grooveCount;
    if (!added || reduceMotion) return;
    motion.bump.setValue(1.07);
    Animated.spring(motion.bump, {
      toValue: 1,
      friction: 4,
      tension: 120,
      useNativeDriver: true,
    }).start();
  }, [grooveCount, motion, reduceMotion]);

  const celebrate = useCallback(() => {
    if (!reduceMotion) setBurst((count) => count + 1);
  }, [reduceMotion]);

  const goTo = useCallback(
    (next: OnboardingStep, direction: 1 | -1) => {
      if (transitioning.current || leaving.current || next === activeStep) return;
      useOnboardingStore.getState().setStep(next);
      setRecordStep(next);
      if (next === 'finish') celebrate();

      if (reduceMotion) {
        setActiveStep(next);
        return;
      }

      transitioning.current = true;
      Animated.parallel([
        Animated.timing(motion.content, { toValue: 0, duration: 140, useNativeDriver: true }),
        Animated.timing(motion.slide, {
          toValue: -direction * 36,
          duration: 140,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }),
      ]).start(() => {
        setActiveStep(next);
        // The new step brings in its own parts one after another.
        motion.slide.setValue(direction * 20);
        motion.content.setValue(1);
        Animated.spring(motion.slide, {
          toValue: 0,
          friction: 9,
          tension: 60,
          useNativeDriver: true,
        }).start();
        transitioning.current = false;
      });
    },
    [activeStep, celebrate, motion, reduceMotion]
  );

  const goNext = useCallback(() => {
    const next = ONBOARDING_STEPS[stepIndex(activeStep) + 1];
    if (next) goTo(next, 1);
  }, [activeStep, goTo]);

  // Someone who chose no account goes back to that choice, not to its form, and
  // someone who is signed in has no choice left to go back to.
  const previousStep =
    activeStep === 'account' && signedIn
      ? undefined
      : activeStep === 'identity' && !signedIn
        ? 'welcome'
        : ONBOARDING_STEPS[stepIndex(activeStep) - 1];
  const goBack = useCallback(() => {
    if (previousStep) goTo(previousStep, -1);
  }, [goTo, previousStep]);

  const skip = useCallback(() => {
    useOnboardingStore.getState().skip();
  }, []);

  /** The record grows past the edges of the screen and Home appears behind it. */
  const finish = useCallback((): Promise<FinishOnboardingResult> => {
    const save = () => useOnboardingStore.getState().finish();
    if (reduceMotion) return Promise.resolve(save());
    if (leaving.current) return Promise.resolve({ ok: true });
    leaving.current = true;
    return new Promise((resolve) => {
      Animated.timing(motion.leave, {
        toValue: 1,
        duration: 950,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      }).start(() => {
        const result = save();
        if (!result.ok) {
          leaving.current = false;
          motion.leave.setValue(0);
        }
        resolve(result);
      });
    });
  }, [motion, reduceMotion]);

  // Android hardware back walks the flow backwards instead of leaving the app.
  useEffect(() => {
    if (activeStep === 'welcome') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [activeStep, goBack]);

  const context = useMemo(
    () => ({ stage, reduceMotion, turn: motion.turn, scrollY: motion.scrollY }),
    [motion, reduceMotion, stage]
  );
  const lastGenre = draft.genres[draft.genres.length - 1];
  const tint = lastGenre && recordStep !== 'welcome' ? genreColor(lastGenre) : colors.accent;
  const tints = draft.genres.length > 0 ? draft.genres.map(genreColor) : [colors.accent];
  const avatar = useMemo(
    () => (recordStep === 'welcome' ? null : { id: draft.avatarId, uri: draft.customAvatarUri }),
    [draft.avatarId, draft.customAvatarUri, recordStep]
  );

  const renderStep = () => {
    switch (activeStep) {
      case 'welcome':
        return (
          <WelcomeStep
            onAccount={
              isOnlineConfigured()
                ? (mode) => {
                    setAccountMode(mode);
                    goTo('account', 1);
                  }
                : undefined
            }
            onWithout={() => goTo('identity', 1)}
            onSkip={skip}
          />
        );
      case 'account':
        return (
          <AccountStep
            initialMode={accountMode}
            onNext={goNext}
            onFinish={finish}
            onCelebrate={celebrate}
          />
        );
      case 'identity':
        return <IdentityStep onNext={goNext} />;
      case 'genres':
        return <GenresStep onNext={goNext} />;
      case 'artists':
        return <ArtistsStep onNext={goNext} />;
      case 'finish':
        return <FinishStep onFinish={finish} />;
    }
  };

  const contentLeave = motion.leave.interpolate({
    inputRange: [0, 0.35],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <RecordContext.Provider value={context}>
      <Animated.View
        style={{
          flex: 1,
          overflow: 'hidden',
          opacity: motion.leave.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 1, 0] }),
        }}
      >
        <OnboardingBackdrop
          tint={tint}
          centre={recordStep === 'welcome' ? stage.places.identity : place}
          radius={frame.width * 0.95}
          reduceMotion={reduceMotion}
        />
        <CoverWall
          visible={recordStep === 'welcome'}
          width={frame.width}
          height={Math.round(frame.height * 0.72)}
          reduceMotion={reduceMotion}
        />

        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: -stage.baseDiameter / 2,
            top: -stage.baseDiameter / 2,
            width: stage.baseDiameter,
            height: stage.baseDiameter,
            transform: [
              { translateX: motion.x },
              { translateY: Animated.subtract(motion.y, motion.scrollY) },
              { scale: Animated.multiply(motion.scale, motion.bump) },
              { scale: motion.leave.interpolate({ inputRange: [0, 1], outputRange: [1, 6] }) },
            ],
          }}
        >
          <NoteBurst trigger={burst} tints={tints} />
          <Vinyl
            size={stage.baseDiameter}
            genres={recordStep === 'welcome' ? EMPTY_DRAFT.genres : draft.genres}
            avatar={avatar}
            turn={motion.turn}
            reduceMotion={reduceMotion}
          />
        </Animated.View>

        <Animated.View
          pointerEvents="box-none"
          style={{
            flex: 1,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            ...sides.pad(),
            opacity: contentLeave,
          }}
        >
          <View style={styles.header} pointerEvents="box-none">
            {activeStep !== 'welcome' ? (
              <>
                {previousStep ? (
                  <IconButton
                    icon="chevron-back"
                    label="Go back"
                    size={40}
                    background="rgba(255,255,255,0.10)"
                    onPress={goBack}
                  />
                ) : null}
                {activeStep === 'account' ? (
                  <View style={{ flex: 1 }} />
                ) : (
                  <StepProgress step={activeStep} reduceMotion={reduceMotion} />
                )}
                <View style={{ minWidth: 40, alignItems: 'flex-end' }}>
                  {activeStep === 'account' && !signedIn ? (
                    <TextButton
                      label="Not now"
                      onPress={() => goTo('identity', 1)}
                      color={colors.text}
                      // The record passes behind it.
                      style={{
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderRadius: radii.full,
                        backgroundColor: 'rgba(11,15,14,0.72)',
                      }}
                    />
                  ) : null}
                  {activeStep === 'identity' ? (
                    <TextButton label="Skip" onPress={skip} color={colors.textSecondary} />
                  ) : null}
                </View>
              </>
            ) : null}
          </View>

          <Animated.View
            key={activeStep}
            pointerEvents="box-none"
            style={{
              flex: 1,
              opacity: motion.content,
              transform: [{ translateX: motion.slide }],
            }}
          >
            {renderStep()}
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </RecordContext.Provider>
  );
}

const styles = StyleSheet.create({
  header: {
    height: HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
  },
});
