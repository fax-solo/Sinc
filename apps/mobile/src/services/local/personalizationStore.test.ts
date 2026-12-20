import { beforeEach, describe, expect, it } from 'vitest';
import type { ListeningEvent } from '@sinc/shared';
import { usePersonalizationStore } from './personalizationStore';
import { useLibraryStore } from '../library/libraryStore';
import { listeningJournal } from '../history/listeningJournal';

describe('personalizationStore', () => {
  beforeEach(() => {
    usePersonalizationStore.getState().clearAllPersonalization();
    usePersonalizationStore.getState().setEnabled(true);
  });

  it('records listening events in a bounded ring buffer', () => {
    const store = usePersonalizationStore.getState();
    expect(store.events).toHaveLength(0);

    store.recordEvent({
      trackId: 'track-1',
      trackTitle: 'Song One',
      artistName: 'Artist A',
      eventType: 'track_started',
      playbackDurationMs: 0,
      trackDurationMs: 180000,
      completionRatio: 0,
    });

    const updated = usePersonalizationStore.getState();
    expect(updated.events).toHaveLength(1);
    expect(updated.events[0].trackId).toBe('track-1');
    expect(updated.events[0].id).toBeDefined();
    expect(updated.events[0].timestamp).toBeDefined();
  });

  it('updates discovery mode and syncs discoveryPreference to libraryStore', () => {
    const store = usePersonalizationStore.getState();
    store.setDiscoveryMode('familiar');

    expect(usePersonalizationStore.getState().discoveryMode).toBe('familiar');
    expect(usePersonalizationStore.getState().discoveryPreference).toBe(0.15);
    expect(useLibraryStore.getState().discoveryPreference).toBe(0.15);

    store.setDiscoveryMode('exploration');
    expect(usePersonalizationStore.getState().discoveryMode).toBe('exploration');
    expect(usePersonalizationStore.getState().discoveryPreference).toBe(0.85);
    expect(useLibraryStore.getState().discoveryPreference).toBe(0.85);
  });

  it('resets taste profile without clearing library items', () => {
    const store = usePersonalizationStore.getState();
    store.completeOnboarding(['Rock'], ['Artist X']);
    store.recordEvent({
      trackId: 't-1',
      artistName: 'Artist X',
      eventType: 'track_completed',
      playbackDurationMs: 180000,
      trackDurationMs: 180000,
      completionRatio: 1.0,
    });

    expect(usePersonalizationStore.getState().events).toHaveLength(1);
    expect(usePersonalizationStore.getState().initialFavoriteGenres).toContain('Rock');

    store.resetTasteProfile();

    const afterReset = usePersonalizationStore.getState();
    expect(afterReset.events).toHaveLength(0);
    expect(afterReset.initialFavoriteGenres).toHaveLength(0);
    expect(afterReset.initialFavoriteArtists).toHaveLength(0);
  });

  it('does not record events when personalization is disabled', () => {
    const store = usePersonalizationStore.getState();
    store.setEnabled(false);

    store.recordEvent({
      trackId: 't-blocked',
      artistName: 'No Track',
      eventType: 'track_started',
      playbackDurationMs: 0,
      trackDurationMs: 180000,
      completionRatio: 0,
    });

    expect(usePersonalizationStore.getState().events).toHaveLength(0);
  });

  it('records unfollows as negative events', () => {
    useLibraryStore.setState({ followedArtists: [], followedArtistIds: new Set() });
    const before = usePersonalizationStore
      .getState()
      .events.filter((event) => event.eventType === 'artist_unfollowed').length;
    const artist = { id: 'artist-x', name: 'Artist X', providerIds: {}, genres: [] };
    useLibraryStore.setState({
      followedArtists: [artist],
      followedArtistIds: new Set([artist.id]),
    });
    useLibraryStore.setState({ followedArtists: [], followedArtistIds: new Set() });

    const unfollowed = usePersonalizationStore
      .getState()
      .events.filter((event) => event.eventType === 'artist_unfollowed');
    expect(unfollowed).toHaveLength(before + 1);
    expect(unfollowed[unfollowed.length - 1]?.artistName).toBe('Artist X');
  });

  it('computes the taste profile from the listening journal when available', () => {
    const event: ListeningEvent = {
      id: 'journal-1',
      trackId: 'journal-track',
      trackTitle: 'Journal Song',
      artistName: 'Journal Artist',
      eventType: 'track_completed',
      timestamp: Date.now(),
      playbackDurationMs: 180000,
      trackDurationMs: 180000,
      completionRatio: 1,
      idempotencyId: 'journal-1',
    };
    listeningJournal.append(event);

    const profile = usePersonalizationStore.getState().getTasteProfile();

    expect(profile.topArtists.some((artist) => artist.name === 'Journal Artist')).toBe(true);
  });

  it('reset clears the listening journal and aggregated listening stats', () => {
    const event: ListeningEvent = {
      id: 'journal-reset',
      trackId: 't1',
      artistName: 'A',
      eventType: 'track_started',
      timestamp: Date.now(),
      playbackDurationMs: 0,
      trackDurationMs: 1000,
      completionRatio: 0,
      idempotencyId: 'journal-reset',
    };
    listeningJournal.append(event);
    useLibraryStore.setState({
      playStats: { t1: { count: 1, completedCount: 0, lastPlayedAt: 1 } },
      skipStats: { t1: 1 },
      artistPlayStats: { A: 1 },
    });

    usePersonalizationStore.getState().resetTasteProfile();

    expect(listeningJournal.getRecordCount()).toBe(0);
    expect(useLibraryStore.getState().playStats).toEqual({});
    expect(useLibraryStore.getState().skipStats).toEqual({});
    expect(useLibraryStore.getState().artistPlayStats).toEqual({});
  });
});
