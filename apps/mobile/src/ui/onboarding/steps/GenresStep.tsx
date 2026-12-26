import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { colors, radii, spacing } from '../../theme';
import { STARTER_GENRES } from '../../../features/onboarding/genres';
import { MAX_ONBOARDING_GENRES } from '../../../features/onboarding/onboardingModel';
import { useOnboardingStore } from '../../../features/onboarding/onboardingStore';
import { useLimitNotice } from '../useLimitNotice';
import { BigButton, Footer, Rise, Springy, StepTitle } from '../parts';
import { genreColor } from '../palette';
import { RecordTouchArea, useRecordStage } from '../RecordContext';
import { StepScroll } from '../StepScroll';

const EMPTY_SELECTION: string[] = [];
const ON_COLOR = '#0B0F0E';

export function GenresStep({ onNext }: { onNext: () => void }) {
  const { stage } = useRecordStage();
  const place = stage.places.genres;
  const selected = useOnboardingStore((state) => state.record?.draft.genres ?? EMPTY_SELECTION);
  const { notice, flash } = useLimitNotice();
  const full = selected.length >= MAX_ONBOARDING_GENRES;

  const toggle = (genre: string) => {
    const limitReached = useOnboardingStore.getState().toggleGenre(genre);
    if (limitReached) flash('Your record is full. Tap a sound to take it off.');
  };

  return (
    <View style={{ flex: 1 }}>
      <StepScroll>
        <RecordTouchArea centre={place} style={{ height: place.diameter + spacing.lg }} />
        <View style={{ paddingHorizontal: spacing.lg }}>
          <Rise>
            <StepTitle
              title="Pick your sounds"
              body={`Each one cuts a new groove. Choose up to ${MAX_ONBOARDING_GENRES}.`}
            />
          </Rise>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: spacing.lg }}>
            {STARTER_GENRES.map((genre, index) => (
              <Rise key={genre} delay={80 + index * 28}>
                <GenreChip
                  genre={genre}
                  selected={selected.includes(genre)}
                  dimmed={full && !selected.includes(genre)}
                  onPress={() => toggle(genre)}
                />
              </Rise>
            ))}
          </View>
        </View>
      </StepScroll>

      <Footer>
        <Text
          variant="small"
          align="center"
          accessibilityLiveRegion="polite"
          style={{ minHeight: 18, color: notice ? colors.text : colors.textSecondary }}
        >
          {notice ??
            (selected.length === 0
              ? 'Nothing yet. You can also leave it blank.'
              : `${selected.length} of ${MAX_ONBOARDING_GENRES} grooves cut`)}
        </Text>
        <BigButton label="Continue" onPress={onNext} />
      </Footer>
    </View>
  );
}

function GenreChip({
  genre,
  selected,
  dimmed,
  onPress,
}: {
  genre: string;
  selected: boolean;
  dimmed: boolean;
  onPress: () => void;
}) {
  const tint = genreColor(genre);
  return (
    <Springy
      onPress={onPress}
      label={`${genre}${selected ? ', selected' : ''}`}
      state={{ selected }}
      style={{
        height: 46,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        paddingLeft: 14,
        paddingRight: 18,
        borderRadius: radii.full,
        backgroundColor: selected ? tint : 'rgba(255,255,255,0.08)',
        opacity: dimmed ? 0.5 : 1,
      }}
    >
      <View style={{ width: 16, height: 16, alignItems: 'center', justifyContent: 'center' }}>
        {selected ? (
          <Ionicons name="checkmark" size={17} color={ON_COLOR} />
        ) : (
          <View
            style={{ width: 12, height: 12, borderRadius: 6, borderWidth: 3, borderColor: tint }}
          />
        )}
      </View>
      <Text style={{ fontSize: 15, fontWeight: '700', color: selected ? ON_COLOR : colors.text }}>
        {genre}
      </Text>
    </Springy>
  );
}
