import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Text } from './Text';
import { PrimaryButton } from './Buttons';
import { FilterChip } from './Fields';
import { BottomSheet } from './Overlays';
import { spacing } from '../theme';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { STARTER_GENRES } from '../../features/onboarding/genres';

// Re-exported for callers that already import the catalog from this module.
export { STARTER_GENRES };

export const STARTER_ARTISTS = [
  'The Weeknd',
  'Daft Punk',
  'Radiohead',
  'Queen',
  'Taylor Swift',
  'Kendrick Lamar',
  'Arctic Monkeys',
  'Coldplay',
  'Drake',
  'Billie Eilish',
  'Pink Floyd',
  'Eminem',
];

interface TastePickerModalProps {
  visible: boolean;
  onDismiss: () => void;
}

export function TastePickerModal({ visible, onDismiss }: TastePickerModalProps) {
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedArtists, setSelectedArtists] = useState<string[]>([]);
  const completeOnboarding = usePersonalizationStore((state) => state.completeOnboarding);
  const skipOnboarding = usePersonalizationStore((state) => state.skipOnboarding);

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]
    );
  };

  const toggleArtist = (artist: string) => {
    setSelectedArtists((prev) =>
      prev.includes(artist) ? prev.filter((a) => a !== artist) : [...prev, artist]
    );
  };

  const handleSave = () => {
    completeOnboarding(selectedGenres, selectedArtists);
    onDismiss();
  };

  const handleSkip = () => {
    skipOnboarding();
    onDismiss();
  };

  const count = selectedGenres.length + selectedArtists.length;

  return (
    <BottomSheet
      visible={visible}
      onClose={handleSkip}
      title="What do you love?"
      subtitle="Pick a few genres and artists, and Home starts from there."
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        style={{ flexGrow: 0, flexShrink: 1 }}
        contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }}
      >
        <ChoiceGroup
          title="Genres"
          options={STARTER_GENRES}
          selected={selectedGenres}
          onToggle={toggleGenre}
        />
        <ChoiceGroup
          title="Artists"
          options={STARTER_ARTISTS}
          selected={selectedArtists}
          onToggle={toggleArtist}
        />
      </ScrollView>
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.xs }}>
        <PrimaryButton
          label={count > 0 ? `Save ${count} pick${count === 1 ? '' : 's'}` : 'Save'}
          onPress={handleSave}
        />
        <PrimaryButton label="Skip for now" variant="ghost" compact onPress={handleSkip} />
      </View>
    </BottomSheet>
  );
}

function ChoiceGroup({
  title,
  options,
  selected,
  onToggle,
}: {
  title: string;
  options: readonly string[];
  selected: string[];
  onToggle: (option: string) => void;
}) {
  return (
    <View style={{ marginTop: spacing.sm, marginBottom: spacing.md }}>
      <Text
        accessibilityRole="header"
        style={{ fontSize: 18, fontWeight: '900', letterSpacing: -0.4, marginBottom: spacing.sm }}
      >
        {title}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
        {options.map((option) => (
          <FilterChip
            key={option}
            label={option}
            active={selected.includes(option)}
            onPress={() => onToggle(option)}
          />
        ))}
      </View>
    </View>
  );
}
