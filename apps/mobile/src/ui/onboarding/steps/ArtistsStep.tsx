import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { SearchInput } from '../../components/Fields';
import { colors, radii, spacing } from '../../theme';
import { MAX_ONBOARDING_ARTISTS } from '../../../features/onboarding/onboardingModel';
import {
  MAX_ARTIST_RESULTS,
  searchOnboardingArtists,
  type OnboardingArtist,
} from '../../../features/onboarding/artistSearch';
import { useOnboardingStore } from '../../../features/onboarding/onboardingStore';
import { deezer } from '../../../services/providers/deezer';
import { sharpArtworkUrl } from '../../../api/artwork';
import { useLimitNotice } from '../useLimitNotice';
import { BigButton, Footer, Rise, Springy, StepTitle } from '../parts';
import { initialColor, suggestedArtists } from '../palette';
import { RecordTouchArea, useRecordStage } from '../RecordContext';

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
  const { stage } = useRecordStage();
  const place = stage.places.artists;
  const [suggestions] = useState(() =>
    suggestedArtists(useOnboardingStore.getState().record?.draft.genres ?? EMPTY_SELECTION)
  );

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

  // Photos for the suggestions are a bonus: tinted initials show until one
  // arrives, and a failed lookup changes nothing.
  useEffect(() => {
    const photos = new AbortController();
    for (const name of suggestions) {
      const key = name.toLowerCase();
      void deezer
        .searchArtists(name, 3, { signal: photos.signal })
        .then((found) => {
          const artwork = found.find((artist) => artist.name.toLowerCase() === key)?.artworkUrl;
          if (artwork && !photos.signal.aborted) {
            setArtworkByName((previous) => ({ ...previous, [key]: artwork }));
          }
        })
        .catch(() => undefined);
    }
    return () => photos.abort();
  }, [suggestions]);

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

  // Suggestions show their own check mark. Listing them here as well would push
  // the grid down under the finger that just tapped it.
  const chips =
    status === 'idle' ? selected.filter((name) => !suggestions.includes(name)) : selected;
  const selectedSet = new Set(selected.map((name) => name.toLowerCase()));

  return (
    <View style={{ flex: 1 }}>
      <RecordTouchArea
        centre={place}
        style={{ position: 'absolute', top: 0, right: 0, width: '36%', height: 150 }}
      />
      <View style={{ paddingHorizontal: spacing.lg }}>
        <Rise style={{ minHeight: 150, width: '66%', justifyContent: 'center' }}>
          <StepTitle title="Who’s on repeat?" body="Tap a few favorites, or search for anyone." />
        </Rise>
        <SearchInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search artists"
          returnKeyType="search"
          onSubmitEditing={() => void runSearch(query)}
        />
      </View>

      {chips.length > 0 ? (
        <ScrollView
          horizontal
          style={{ flexGrow: 0 }}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            gap: spacing.xs,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.sm,
          }}
        >
          {chips.map((name) => (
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
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              rowGap: spacing.md,
              paddingTop: spacing.lg,
              paddingBottom: spacing.md,
            }}
          >
            {suggestions.map((name, index) => {
              const isSelected = selectedSet.has(name.toLowerCase());
              return (
                <Rise key={name} delay={90 + index * 45} style={{ width: '33.33%' }}>
                  <Springy
                    onPress={() =>
                      toggle({ id: name, name, artworkUrl: artworkByName[name.toLowerCase()] })
                    }
                    label={`${name}${isSelected ? ', selected' : ''}`}
                    state={{ selected: isSelected }}
                    style={{ alignItems: 'center', gap: 7, paddingHorizontal: 4 }}
                  >
                    <View
                      style={{
                        padding: 3,
                        borderRadius: radii.full,
                        borderWidth: 3,
                        borderColor: isSelected ? colors.accent : 'transparent',
                      }}
                    >
                      <ArtistArtwork
                        name={name}
                        artworkUrl={artworkByName[name.toLowerCase()]}
                        size={74}
                      />
                      {isSelected ? (
                        <View style={checkBadge}>
                          <Ionicons name="checkmark" size={15} color={colors.onAccent} />
                        </View>
                      ) : null}
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '700' }}>
                      {name}
                    </Text>
                  </Springy>
                </Rise>
              );
            })}
          </ScrollView>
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

      <Footer>
        {notice ? (
          <Text variant="small" align="center" accessibilityLiveRegion="polite" color="text">
            {notice}
          </Text>
        ) : null}
        <BigButton
          label={
            selected.length > 0
              ? `Continue with ${selected.length} artist${selected.length === 1 ? '' : 's'}`
              : 'Continue without artists'
          }
          onPress={onNext}
        />
      </Footer>
    </View>
  );
}

const checkBadge = {
  position: 'absolute',
  right: 0,
  bottom: 0,
  width: 26,
  height: 26,
  borderRadius: 13,
  borderWidth: 3,
  borderColor: colors.background,
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: colors.accent,
} as const;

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
        source={{ uri: sharpArtworkUrl(artworkUrl, size) }}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.input }}
      />
    );
  }
  const tint = initialColor(name);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: `${tint}26`,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text
        style={{
          fontSize: Math.max(11, size * 0.36),
          fontWeight: '800',
          color: tint,
        }}
      >
        {name.trim().charAt(0).toUpperCase() || '?'}
      </Text>
    </View>
  );
}
