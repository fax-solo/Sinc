import { beforeEach, describe, expect, it } from 'vitest';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { purgeLegacySpicyCredentials, useLyricsSources } from './lyricsSources';

beforeEach(() => {
  storage.remove(STORAGE_KEYS.LYRICS_SOURCES);
  useLyricsSources.setState({ amllEnabled: true, revision: 0 });
});

describe('lyricsSources', () => {
  it('enables the free AMLL database by default and exposes no Spicy credential', () => {
    const state = useLyricsSources.getState();
    expect(state.amllEnabled).toBe(true);
    // There is no supported Spicy credential for a native app, so the store
    // must not even have a field that could hold one.
    expect(state).not.toHaveProperty('spicyLyricsKey');
    expect(state).not.toHaveProperty('setSpicyLyricsKey');
  });

  it('bumps the revision when a source setting changes', () => {
    const before = useLyricsSources.getState().revision;
    useLyricsSources.getState().setAmllEnabled(false);
    expect(useLyricsSources.getState().amllEnabled).toBe(false);
    expect(useLyricsSources.getState().revision).toBe(before + 1);
    // Setting the same value is not a change.
    useLyricsSources.getState().setAmllEnabled(false);
    expect(useLyricsSources.getState().revision).toBe(before + 1);
  });

  it('can reset every source setting', () => {
    useLyricsSources.getState().setAmllEnabled(false);
    useLyricsSources.getState().reset();
    expect(useLyricsSources.getState().amllEnabled).toBe(true);
  });

  it('purges a Spicy credential persisted by an older build', () => {
    storage.setString(
      STORAGE_KEYS.LYRICS_SOURCES,
      JSON.stringify({
        state: {
          amllEnabled: false,
          spicyLyricsKey: 'sl_sk_leaked_secret',
          revision: 4,
        },
        version: 0,
      })
    );

    expect(purgeLegacySpicyCredentials()).toBe(true);

    const raw = storage.getString(STORAGE_KEYS.LYRICS_SOURCES) ?? '';
    expect(raw).not.toContain('sl_sk_');
    expect(raw).not.toContain('spicyLyricsKey');
    expect(raw).toContain('"amllEnabled":false');
    expect(raw).toContain('"revision":4');
  });

  it('drops the whole settings blob when an unknown field still holds a key', () => {
    storage.setString(
      STORAGE_KEYS.LYRICS_SOURCES,
      JSON.stringify({ state: { amllEnabled: true, mystery: 'sl_pk_abc' }, version: 0 })
    );

    expect(purgeLegacySpicyCredentials()).toBe(true);
    expect(storage.getString(STORAGE_KEYS.LYRICS_SOURCES)).toBeNull();
  });

  it('ignores credential-shaped fields when rehydrating and never writes them back', async () => {
    storage.setString(
      STORAGE_KEYS.LYRICS_SOURCES,
      JSON.stringify({
        state: { amllEnabled: true, spicyLyricsKey: 'sl_sk_never_store' },
        version: 0,
      })
    );
    await useLyricsSources.persist.rehydrate();
    expect(useLyricsSources.getState()).not.toHaveProperty('spicyLyricsKey');
    expect(JSON.stringify(useLyricsSources.getState())).not.toContain('sl_sk_');

    // The next persist write uses the allowlist, so the key disappears.
    useLyricsSources.getState().setAmllEnabled(false);
    expect(storage.getString(STORAGE_KEYS.LYRICS_SOURCES)).not.toContain('sl_sk_');
  });
});
