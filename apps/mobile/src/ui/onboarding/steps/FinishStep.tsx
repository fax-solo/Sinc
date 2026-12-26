import { useState } from 'react';
import { View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { colors, radii, spacing } from '../../theme';
import { emptyOnboardingDraft } from '../../../features/onboarding/onboardingModel';
import {
  useOnboardingStore,
  type FinishOnboardingResult,
} from '../../../features/onboarding/onboardingStore';
import { BigButton, Footer, Rise, StepTitle } from '../parts';
import { genreColor } from '../palette';
import { RecordTouchArea, useRecordStage } from '../RecordContext';
import { StepScroll } from '../StepScroll';

const EMPTY_DRAFT = emptyOnboardingDraft();
const PLAIN_SLEEVE = [colors.accentBright, '#0F8F40'];

/**
 * The finished record in its sleeve, then the single write path that saves
 * identity through the profile store and taste through personalization.
 */
export function FinishStep({ onFinish }: { onFinish: () => Promise<FinishOnboardingResult> }) {
  const { stage } = useRecordStage();
  const draft = useOnboardingStore((state) => state.record?.draft ?? EMPTY_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const size = stage.sleeveSize;
  const name = draft.displayName.trim() || draft.username.trim() || 'You';
  const tints = draft.genres.map(genreColor);
  const sleeve =
    tints.length === 0 ? PLAIN_SLEEVE : tints.length === 1 ? [tints[0], '#26302D'] : tints;

  const handleFinish = () => {
    setError(null);
    setSaving(true);
    void onFinish().then((result) => {
      // On success the gate unmounts this flow and Home takes over.
      if (result.ok) return;
      setSaving(false);
      setError(result.error ?? 'Your record could not be saved. Please try again.');
    });
  };

  return (
    <View style={{ flex: 1 }}>
      <StepScroll>
        <View style={{ height: size + 12 + spacing.xl }}>
          <RecordTouchArea
            centre={stage.places.finish}
            style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: '40%' }}
          />
          <Rise
            style={{
              position: 'absolute',
              top: 12,
              left: '50%',
              marginLeft: -size * 0.76,
              width: size,
              height: size,
            }}
          >
            <LinearGradient
              colors={sleeve}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={{
                flex: 1,
                borderRadius: radii.xs,
                padding: spacing.md,
                justifyContent: 'space-between',
                shadowColor: '#000',
                shadowOpacity: 0.55,
                shadowRadius: 22,
                shadowOffset: { width: 6, height: 12 },
                elevation: 14,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: '800', color: '#0B0F0E' }}>Sinc</Text>
              <Text
                numberOfLines={3}
                adjustsFontSizeToFit
                style={{
                  fontSize: Math.round(size * 0.15),
                  lineHeight: Math.round(size * 0.2),
                  fontWeight: '900',
                  letterSpacing: -1,
                  color: '#0B0F0E',
                }}
              >
                {name}
              </Text>
            </LinearGradient>
          </Rise>
        </View>

        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.lg }}>
          <Rise delay={140}>
            <StepTitle
              title="That sounds like you."
              body="Your record is ready. Your taste keeps shaping it as you listen."
            />
          </Rise>
          <Rise delay={240} style={{ gap: spacing.md }}>
            <Credits
              label="Sounds"
              values={draft.genres}
              empty="Nothing picked. Sinc learns as you listen."
            />
            <Credits
              label="Featuring"
              values={draft.artists}
              empty="No artists yet. Follow them any time."
            />
          </Rise>
        </View>
      </StepScroll>

      <Footer>
        {error ? (
          <View
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.xs,
              padding: spacing.sm,
              borderRadius: radii.md,
              backgroundColor: 'rgba(255, 91, 101, 0.14)',
            }}
          >
            <Ionicons name="alert-circle-outline" size={18} color={colors.error} />
            <Text variant="small" style={{ flex: 1, color: colors.error }}>
              {error}
            </Text>
          </View>
        ) : null}
        <BigButton label="Start listening" icon="play" onPress={handleFinish} disabled={saving} />
      </Footer>
    </View>
  );
}

function Credits({ label, values, empty }: { label: string; values: string[]; empty: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: spacing.md }}>
      <Text color="textSecondary" style={{ width: 78, lineHeight: 21 }}>
        {label}
      </Text>
      <Text
        style={{
          flex: 1,
          fontSize: 15,
          lineHeight: 21,
          fontWeight: values.length > 0 ? '700' : '400',
          color: values.length > 0 ? colors.text : colors.textSecondary,
        }}
      >
        {values.length > 0 ? values.join(', ') : empty}
      </Text>
    </View>
  );
}
