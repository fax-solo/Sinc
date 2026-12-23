import { useState, type ComponentProps } from 'react';
import { Animated, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { PrimaryButton } from '../../components/Buttons';
import { colors, radii, spacing } from '../../theme';
import { STARTER_GENRES } from '../../../features/onboarding/genres';
import { MAX_ONBOARDING_GENRES } from '../../../features/onboarding/onboardingModel';
import { useOnboardingStore } from '../../../features/onboarding/onboardingStore';
import { useLimitNotice } from '../useLimitNotice';

const EMPTY_SELECTION: string[] = [];

/** Decorative only: these do not imply any ranking or metadata. */
const GENRE_ICONS: Record<string, ComponentProps<typeof Ionicons>['name']> = {
  Pop: 'sparkles',
  Rock: 'flash',
  'Hip-Hop': 'mic',
  Electronic: 'pulse',
  'R&B': 'heart',
  Indie: 'leaf',
  Alternative: 'disc',
  Jazz: 'moon',
  Classical: 'musical-notes',
  Metal: 'flame',
  Folk: 'sunny',
  Dance: 'radio',
  Latin: 'globe',
  'K-Pop': 'star',
};
const FALLBACK_ICON: ComponentProps<typeof Ionicons>['name'] = 'musical-notes';

export function GenresStep({
  reduceMotion,
  onNext,
}: {
  reduceMotion: boolean;
  onNext: () => void;
}) {
  const selected = useOnboardingStore((state) => state.record?.draft.genres ?? EMPTY_SELECTION);
  const { notice, flash } = useLimitNotice();
  const { width } = useWindowDimensions();
  const cardWidth = (width - spacing.lg * 2 - spacing.sm) / 2;

  const toggle = (genre: string) => {
    const limitReached = useOnboardingStore.getState().toggleGenre(genre);
    if (limitReached) flash(`You can pick up to ${MAX_ONBOARDING_GENRES} genres.`);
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
        <Text style={{ fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.8 }}>
          What moves you?
        </Text>
        <Text variant="body" color="textSecondary" style={{ marginTop: 6 }}>
          Pick the sounds you reach for. They seed your first mixes.
        </Text>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: spacing.lg,
            marginBottom: spacing.sm,
          }}
        >
          <Text variant="caption" style={{ color: colors.textSecondary, fontWeight: '700' }}>
            FAVORITE GENRES
          </Text>
          <View
            style={{
              paddingHorizontal: 10,
              paddingVertical: 3,
              borderRadius: radii.full,
              backgroundColor: selected.length > 0 ? colors.accentSoft : colors.card,
            }}
          >
            <Text
              variant="caption"
              style={{
                color: selected.length > 0 ? colors.accent : colors.textMuted,
                fontWeight: '800',
              }}
            >
              {selected.length} / {MAX_ONBOARDING_GENRES}
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {STARTER_GENRES.map((genre) => (
            <GenreCard
              key={genre}
              genre={genre}
              selected={selected.includes(genre)}
              width={cardWidth}
              reduceMotion={reduceMotion}
              onPress={() => toggle(genre)}
            />
          ))}
        </View>

        <View style={{ minHeight: 18, marginTop: spacing.sm }}>
          {notice ? (
            <Text variant="caption" style={{ color: colors.accent }}>
              {notice}
            </Text>
          ) : null}
        </View>
      </ScrollView>

      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.xs }}>
        <PrimaryButton label="Continue" icon="arrow-forward" onPress={onNext} />
        <Text variant="caption" align="center">
          {selected.length === 0
            ? 'Pick at least one to personalize your first mixes.'
            : 'You can change this later in Settings.'}
        </Text>
      </View>
    </View>
  );
}

function GenreCard({
  genre,
  selected,
  width,
  reduceMotion,
  onPress,
}: {
  genre: string;
  selected: boolean;
  width: number;
  reduceMotion: boolean;
  onPress: () => void;
}) {
  const [scale] = useState(() => new Animated.Value(1));

  const handlePress = () => {
    onPress();
    if (reduceMotion) return;
    scale.setValue(0.96);
    Animated.spring(scale, {
      toValue: 1,
      friction: 4,
      tension: 140,
      useNativeDriver: true,
    }).start();
  };

  return (
    <Pressable
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${genre}${selected ? ', selected' : ''}`}
    >
      <Animated.View
        style={{
          width,
          minHeight: 96,
          justifyContent: 'space-between',
          padding: spacing.md,
          borderRadius: radii.lg,
          borderWidth: 1,
          borderColor: selected ? colors.accent : colors.borderSoft,
          backgroundColor: selected ? colors.accentSoft : colors.card,
          transform: [{ scale }],
        }}
      >
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: selected ? colors.accent : colors.input,
          }}
        >
          <Ionicons
            name={GENRE_ICONS[genre] ?? FALLBACK_ICON}
            size={17}
            color={selected ? colors.onAccent : colors.textSecondary}
          />
        </View>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.xxs,
          }}
        >
          <Text numberOfLines={1} style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>
            {genre}
          </Text>
          {selected ? <Ionicons name="checkmark-circle" size={16} color={colors.accent} /> : null}
        </View>
      </Animated.View>
    </Pressable>
  );
}
