import { useEffect, useState } from 'react';
import { Animated, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { PrimaryButton } from '../../components/Buttons';
import { ProfileAvatar } from '../../components/ProfileAvatar';
import { colors, radii, spacing } from '../../theme';
import { emptyOnboardingDraft } from '../../../features/onboarding/onboardingModel';
import { useOnboardingStore } from '../../../features/onboarding/onboardingStore';

const EMPTY_DRAFT = emptyOnboardingDraft();

/**
 * Step 5: a compact preview of the local profile, then the single write path
 * (`finish`) that saves identity through the profile store and taste seeds
 * through the existing personalization action.
 */
export function FinishStep({ reduceMotion }: { reduceMotion: boolean }) {
  const draft = useOnboardingStore((state) => state.record?.draft ?? EMPTY_DRAFT);
  const [error, setError] = useState<string | null>(null);

  const [badgeScale] = useState(() => new Animated.Value(reduceMotion ? 1 : 0.55));
  const [glowOpacity] = useState(() => new Animated.Value(reduceMotion ? 1 : 0));

  useEffect(() => {
    if (reduceMotion) return;
    Animated.parallel([
      Animated.spring(badgeScale, {
        toValue: 1,
        friction: 5,
        tension: 120,
        useNativeDriver: true,
      }),
      Animated.timing(glowOpacity, {
        toValue: 1,
        duration: 420,
        useNativeDriver: true,
      }),
    ]).start();
  }, [badgeScale, glowOpacity, reduceMotion]);

  const handleFinish = () => {
    setError(null);
    const result = useOnboardingStore.getState().finish();
    if (!result.ok) {
      setError(result.error ?? 'Something went wrong. Please try again.');
    }
    // On success the gate unmounts this flow: the record is completed and
    // Home (already mounted underneath) takes over.
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.md,
          paddingBottom: spacing.lg,
        }}
      >
        <View style={{ alignItems: 'center', paddingTop: spacing.md }}>
          <Animated.View
            style={{
              width: 84,
              height: 84,
              borderRadius: 42,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors.accentSoft,
              borderWidth: 1,
              borderColor: 'rgba(30, 215, 96, 0.4)',
              transform: [{ scale: badgeScale }],
            }}
          >
            <Animated.View style={{ opacity: glowOpacity }}>
              <Ionicons name="checkmark" size={40} color={colors.accent} />
            </Animated.View>
          </Animated.View>
          <Text
            align="center"
            style={{
              marginTop: spacing.lg,
              fontSize: 30,
              lineHeight: 36,
              fontWeight: '800',
              letterSpacing: -0.8,
            }}
          >
            Your Sinc journey starts here.
          </Text>
          <Text
            variant="body"
            align="center"
            color="textSecondary"
            style={{ marginTop: 6, maxWidth: 300 }}
          >
            One last look. Everything is stored on this device - you can change it any time.
          </Text>
        </View>

        <View
          style={{
            marginTop: spacing.xl,
            padding: spacing.md,
            borderRadius: radii.xl,
            backgroundColor: colors.card,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            gap: spacing.md,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
            <ProfileAvatar
              size={58}
              borderWidth={2}
              borderColor={colors.accent}
              avatarId={draft.avatarId}
              customAvatarUri={draft.customAvatarUri}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: 18, fontWeight: '800' }}>
                @{draft.username || 'you'}
              </Text>
              {draft.displayName.trim() ? (
                <Text numberOfLines={1} variant="small" color="textSecondary">
                  {draft.displayName.trim()}
                </Text>
              ) : null}
            </View>
            <View
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: radii.full,
                backgroundColor: colors.accentSoft,
              }}
            >
              <Text variant="micro" style={{ color: colors.accent }}>
                This device
              </Text>
            </View>
          </View>

          <PreviewRow
            label="Genres"
            values={draft.genres}
            emptyLabel="No genres picked - Sinc will learn as you listen."
          />
          <PreviewRow
            label="Artists"
            values={draft.artists}
            emptyLabel="No artists picked - you can add them later."
          />
        </View>
      </ScrollView>

      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm }}>
        {error ? (
          <View
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.xs,
              padding: spacing.sm,
              borderRadius: radii.md,
              backgroundColor: 'rgba(255, 91, 101, 0.12)',
              borderWidth: 1,
              borderColor: 'rgba(255, 91, 101, 0.4)',
            }}
          >
            <Ionicons name="alert-circle-outline" size={16} color={colors.error} />
            <Text variant="caption" style={{ flex: 1, color: colors.error }}>
              {error}
            </Text>
          </View>
        ) : null}
        <PrimaryButton label="Start listening" icon="play" onPress={handleFinish} />
      </View>
    </View>
  );
}

function PreviewRow({
  label,
  values,
  emptyLabel,
}: {
  label: string;
  values: string[];
  emptyLabel: string;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text variant="micro" style={{ color: colors.textMuted }}>
        {label}
      </Text>
      {values.length === 0 ? (
        <Text variant="caption">{emptyLabel}</Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {values.map((value) => (
            <View
              key={value}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: radii.full,
                backgroundColor: colors.input,
                borderWidth: 1,
                borderColor: colors.borderSoft,
              }}
            >
              <Text variant="caption" style={{ color: colors.text, fontWeight: '600' }}>
                {value}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
