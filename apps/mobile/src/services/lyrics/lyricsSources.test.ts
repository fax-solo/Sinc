import { beforeEach, describe, expect, it } from 'vitest';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useLyricsSources } from './lyricsSources';

beforeEach(() => {
  storage.remove(STORAGE_KEYS.LYRICS_SOURCES);
  useLyricsSources.setState({ amllEnabled: true, spicyLyricsKey: '' });
});

describe('lyricsSources', () => {
  it('enables the free AMLL database by default and ships no Spicy key', () => {
    const state = useLyricsSources.getState();
    expect(state.amllEnabled).toBe(true);
    expect(state.spicyLyricsKey).toBe('');
  });

  it('trims and stores a user-provided Spicy key locally', () => {
    useLyricsSources.getState().setSpicyLyricsKey('  sl_sk_test  ');
    expect(useLyricsSources.getState().spicyLyricsKey).toBe('sl_sk_test');
  });

  it('can disable AMLL and reset every source setting', () => {
    useLyricsSources.getState().setAmllEnabled(false);
    useLyricsSources.getState().setSpicyLyricsKey('sl_sk_test');
    expect(useLyricsSources.getState().amllEnabled).toBe(false);

    useLyricsSources.getState().reset();
    expect(useLyricsSources.getState().amllEnabled).toBe(true);
    expect(useLyricsSources.getState().spicyLyricsKey).toBe('');
  });
});
