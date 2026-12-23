import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { PrimaryButton } from '../../components/Buttons';
import { SearchInput } from '../../components/Fields';
import { colors, radii, spacing } from '../../theme';
import { MAX_ONBOARDING_ARTISTS } from '../../../features/onboarding/onboardingModel';
import {
  MAX_ARTIST_RESULTS,
  searchOnboardingArtists,
  type OnboardingArtist,
} from '../../../features/onboarding/artistSearch';
import { useOnboardingStore } from '../../../features/onboarding/onboardingStore';
import { useLimitNotice } from '../useLimitNotice';

const EMPTY_SELECTION: string[] = [];

type SearchStatus = 'idle' | 'loading' | 'ready' | 'error';

const SEARCH_DEBOUNCE_MS = 400;

/**
 * Step 4: favorite artists through the existing provider search. Every wait is
 * bounded (debounce, provider timeout, abort on new query) and the step can
 * always be skipped - a failed search never blocks finishing onboarding.
 */
export function ArtistsStep({ onNext }: { onNext: () => void }) {
  const selected = useOnboardingStore((state) => state.record?.draft.artists ?? EMPTY_SELECTION);
  const { notice, flash } = useLimitNotice();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<OnboardingArtist[]>([]);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [artworkByName, setArtworkByName] = useState<Record<string, string>>({});

  const requestId = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const runSearch = useCallback(async (term: string) => {
    controller.current?.abort();
    const trimmed = term.trim();
    if (!trimmed) {
      requestId.current += 1;
      setStatus('idle');
      setResults([]);
      return;
    }
    const nextController = new AbortController();
    controller.current = nextController;
    const id = ++requestId.current;
    setStatus('loading');
    try {
      const found = await searchOnboardingArtists(trimmed, {
        signal: nextController.signal,
        limit: MAX_ARTIST_RESULTS,
      });
      if (id !== requestId.current) return;
      setResults(found);
      setStatus('ready');
      setArtworkByName((previous) => {
        const next = { ...previous };
        for (const artist of found) {
          const key = artist.name.toLowerCase();
          if (artist.artworkUrl && !next[key]) next[key] = artist.artworkUrl;
        }
        return next;
      });
    } catch {
      // A stale or aborted request must not touch the current UI state.
      if (id !== requestId.current || nextController.signal.aborted) return;
      setResults([]);
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    const handle = setTimeout(() => {
      void runSearch(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [query, runSearch]);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    []
  );

  const toggle = (artist: OnboardingArtist) => {
    const limitReached = useOnboardingStore.getState().toggleArtist(artist.name);
    if (limitReached) {
      flash(`You can pick up to ${MAX_ONBOARDING_ARTISTS} artists.`);
      return;
    }
    const artwork = artist.artworkUrl;
    if (artwork) {
      setArtworkByName((previous) => ({
        ...previous,
        [artist.name.toLowerCase()]: artwork,
      }));
    }
  };

  const selectedSet = new Set(selected.map((name) => name.toLowerCase()));

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md }}>
        <Text style={{ fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.8 }}>
          Who’s on repeat?
        </Text>
        <Text
          variant="body"
          color="textSecondary"
          style={{ marginTop: 6, marginBottom: spacing.md }}
        >
          Search any artist you love. This step is optional.
        </Text>
        <SearchInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search artists"
          returnKeyType="search"
          onSubmitEditing={() => void runSearch(query)}
        />
      </View>

      {selected.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            gap: spacing.xs,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.sm,
          }}
        >
          {selected.map((name) => (
            <Pressable
              key={name}
              onPress={() => useOnboardingStore.getState().toggleArtist(name)}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${name}`}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingLeft: 4,
                paddingRight: 10,
                paddingVertical: 4,
                borderRadius: radii.full,
                backgroundColor: colors.accentSoft,
                borderWidth: 1,
                borderColor: colors.accent,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <ArtistArtwork name={name} artworkUrl={artworkByName[name.toLowerCase()]} size={26} />
              <Text numberOfLines={1} style={{ maxWidth: 130, fontSize: 12, fontWeight: '700' }}>
                {name}
              </Text>
              <Ionicons name="close" size={13} color={colors.accent} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View style={{ flex: 1, paddingHorizontal: spacing.lg }}>
        {status === 'idle' ? (
          <HintCard
            icon="headset-outline"
            title="Build your starting point"
            body="Picked artists get extra weight in your first mixes. You can continue without any."
          />
        ) : null}

        {status === 'loading' ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              paddingTop: spacing.md,
            }}
          >
            <ActivityIndicator size="small" color={colors.accent} />
            <Text variant="small" color="textMuted">
              Searching artists…
            </Text>
          </View>
        ) : null}

        {status === 'error' ? (
          <View
            style={{
              marginTop: spacing.md,
              padding: spacing.md,
              borderRadius: radii.lg,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              gap: spacing.sm,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
              <Ionicons name="wifi-outline" size={17} color={colors.warning} />
              <Text style={{ fontSize: 14, fontWeight: '700' }}>Artist search is unavailable</Text>
            </View>
            <Text variant="caption">
              Check your connection or try again. You can also continue with just your genres.
            </Text>
            <Pressable
              onPress={() => void runSearch(query)}
              accessibilityRole="button"
              accessibilityLabel="Retry artist search"
              style={({ pressed }) => ({
                alignSelf: 'flex-start',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: radii.full,
                backgroundColor: colors.input,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons name="refresh" size={13} color={colors.text} />
              <Text variant="caption" style={{ color: colors.text, fontWeight: '700' }}>
                Retry
              </Text>
            </Pressable>
          </View>
        ) : null}

        {status === 'ready' && results.length === 0 ? (
          <HintCard
            icon="search-outline"
            title={`No artists found for “${query.trim()}”`}
            body="Try a different spelling, or continue and add artists later."
          />
        ) : null}

        {status === 'ready' && results.length > 0 ? (
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingTop: spacing.xs, paddingBottom: spacing.md }}
          >
            {results.map((artist) => {
              const isSelected = selectedSet.has(artist.name.toLowerCase());
              return (
                <Pressable
                  key={artist.id}
                  onPress={() => toggle(artist)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`${artist.name}${isSelected ? ', selected' : ''}`}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                    padding: 8,
                    borderRadius: radii.md,
                    borderWidth: 1,
                    borderColor: isSelected ? colors.accent : 'transparent',
                    backgroundColor: isSelected ? colors.accentSoft : 'transparent',
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <ArtistArtwork name={artist.name} artworkUrl={artist.artworkUrl} size={44} />
                  <Text
                    numberOfLines={1}
                    style={{ flex: 1, fontSize: 15, fontWeight: '600', color: colors.text }}
                  >
                    {artist.name}
                  </Text>
                  <Ionicons
                    name={isSelected ? 'checkmark-circle' : 'add-circle-outline'}
                    size={20}
                    color={isSelected ? colors.accent : colors.textMuted}
                  />
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.xs }}>
        <View style={{ minHeight: 15 }}>
          {notice ? (
            <Text variant="caption" style={{ color: colors.accent }}>
              {notice}
            </Text>
          ) : null}
        </View>
        <PrimaryButton
          label={
            selected.length > 0
              ? `Continue with ${selected.length} artist${selected.length === 1 ? '' : 's'}`
              : 'Continue without artists'
          }
          icon="arrow-forward"
          onPress={onNext}
        />
      </View>
    </View>
  );
}

function HintCard({
  icon,
  title,
  body,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  body: string;
}) {
  return (
    <View
      style={{
        marginTop: spacing.md,
        padding: spacing.md,
        borderRadius: radii.lg,
        backgroundColor: 'rgba(255,255,255,0.035)',
        borderWidth: 1,
        borderColor: colors.borderSoft,
        flexDirection: 'row',
        gap: spacing.sm,
        alignItems: 'flex-start',
      }}
    >
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: 17,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.input,
        }}
      >
        <Ionicons name={icon} size={17} color={colors.textSecondary} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: 14, fontWeight: '700' }} numberOfLines={2}>
          {title}
        </Text>
        <Text variant="caption" style={{ marginTop: 2 }}>
          {body}
        </Text>
      </View>
    </View>
  );
}

function ArtistArtwork({
  name,
  artworkUrl,
  size,
}: {
  name: string;
  artworkUrl?: string;
  size: number;
}) {
  if (artworkUrl) {
    return (
      <Image
        source={{ uri: artworkUrl }}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.input }}
      />
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: colors.input,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text
        style={{
          fontSize: Math.max(11, size * 0.36),
          fontWeight: '800',
          color: colors.textSecondary,
        }}
      >
        {name.trim().charAt(0).toUpperCase() || '?'}
      </Text>
    </View>
  );
}
