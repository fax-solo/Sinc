import type { CanonicalTrack } from '@sinc/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { useProfileStore } from '../../features/profile/profileStore';
import { useLibraryStore } from '../library/libraryStore';
import { accountDocs, playlistKey } from './accountDocs';
import { accountKey } from './accountKey';
import { fromShared } from './sharedLookup';
import { toShared } from './sharedPlaylists';

const track = (id: string, extra: Partial<CanonicalTrack> = {}): CanonicalTrack => ({
  id,
  title: `Song ${id}`,
  artists: [{ id: 'deezer:9', name: 'Artist', providerIds: { deezer: '9' }, genres: [] }],
  durationMs: 1000,
  providerIds: { deezer: id },
  explicit: false,
  ...extra,
});

const library = () => useLibraryStore.getState();

beforeEach(() => {
  useLibraryStore.setState({ playlists: [], favoriteTracks: [], favoriteIds: new Set() });
  useProfileStore.getState().resetProfile();
});

describe('accountKey', () => {
  it('stays the same forever, whatever the capitals of the username', async () => {
    const key = await accountKey('Tester', 'correct horse é');
    // Changing this value locks every existing account out.
    expect(key).toBe('86eed07188ee659dac1da82d7a61c930f1d6439e6f63dcae33030078513a2fbf');
    expect(await accountKey('tester', 'correct horse e\u0301')).toBe(key);
    expect(await accountKey('tester2', 'correct horse é')).not.toBe(key);
  });
});

describe('accountDocs', () => {
  it('writes a playlist it read, without what only makes sense on this phone', async () => {
    const id = library().addPlaylist('Mine', [
      track('deezer:1', { previewUrl: 'https://p.test/x', artworkUrl: 'file:///local.jpg' }),
    ]);
    const key = playlistKey(id);
    const body = (await accountDocs.read(key)) as string;
    expect(body).not.toContain('p.test');
    expect(body).not.toContain('file:');
    useLibraryStore.setState({ playlists: [] });
    expect(await accountDocs.read(key)).toBeUndefined();
    await accountDocs.write(key, body);
    expect(library().playlists[0].name).toBe('Mine');
    expect(await accountDocs.read(key)).toBe(body);
  });

  it("keeps this phone's own copy of a song it knows", async () => {
    const own = track('deezer:1', { artworkUrl: 'file:///local.jpg' });
    library().addPlaylist('Mine', [own]);
    await accountDocs.write('likes', JSON.stringify({ tracks: [track('deezer:1')] }));
    expect(library().favoriteTracks[0]).toBe(own);
    expect(library().favoriteIds.has('deezer:1')).toBe(true);
  });

  it('skips damaged songs and refuses a playlist stored under another name', async () => {
    await accountDocs.write('likes', '{"tracks":[null,{"id":1},"x"]}');
    expect(library().favoriteTracks).toEqual([]);
    await accountDocs.write('playlist:other', '{"id":"mine","name":"x","tracks":[]}');
    expect(library().playlists).toEqual([]);
  });

  it('keeps a song from an old library that has no ids', async () => {
    // Undefined fields do not survive JSON.stringify.
    const old = { ...track('old:1'), providerIds: undefined };
    await accountDocs.write('likes', JSON.stringify({ tracks: [old] }));
    expect(library().favoriteTracks).toEqual([{ ...old, providerIds: {} }]);
  });

  it('merges playlists with the newer name and the songs of both', () => {
    const doc = (name: string, updatedAt: number, ...ids: string[]) =>
      JSON.stringify({ id: 'p', name, updatedAt, createdAt: 1, tracks: ids.map((i) => track(i)) });
    const merged = JSON.parse(
      accountDocs.merge('playlist:p', doc('Old', 1, 'a', 'b'), doc('New', 2, 'b', 'c'), false)
    ) as { name: string; tracks: CanonicalTrack[] };
    expect(merged.name).toBe('New');
    expect(merged.tracks.map((item) => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('applies only known settings and never the username or download folder', async () => {
    useProfileStore.getState().updateProfile({ username: 'me' });
    await accountDocs.write(
      'profile',
      JSON.stringify({
        username: 'other',
        displayName: 'Name',
        theme: 'pink',
        downloadQuality: 'high',
        downloadFolder: '/evil',
        reduceMotion: 'yes',
      })
    );
    const profile = useProfileStore.getState();
    expect(profile.username).toBe('me');
    expect(profile.displayName).toBe('Name');
    expect(profile.downloadQuality).toBe('high');
    expect(profile.downloadFolder).not.toBe('/evil');
    expect(typeof profile.reduceMotion).toBe('boolean');
    expect(['dark', 'light', 'system']).toContain(profile.theme);
  });

  it('gives a signed-in phone the look of the account, then its own changes count', () => {
    expect(accountDocs.merge('profile', '{"a":1}', '{"a":2}', true)).toBe('{"a":2}');
    expect(accountDocs.merge('profile', '{"a":1}', '{"a":2}', false)).toBe('{"a":1}');
    const none = '{"base64":""}';
    expect(accountDocs.merge('avatar', '{"base64":"x"}', none, true)).toBe('{"base64":"x"}');
    expect(accountDocs.merge('avatar', none, '{"base64":"y"}', true)).toBe('{"base64":"y"}');
  });
});

describe('shared playlists', () => {
  it('rebuilds songs from names and catalog ids only', () => {
    const [known, local] = toShared(
      {
        id: 'p',
        name: 'Mine',
        createdAt: 1,
        updatedAt: 1,
        tracks: [
          track('deezer:1'),
          track('youtube:x', { providerIds: { youtube: 'https://evil.test/a.mp3' } }),
        ],
      },
      'me'
    ).tracks.map(fromShared);
    expect(known.id).toBe('deezer:1');
    expect(known.providerIds).toEqual({ deezer: '1' });
    expect(local.id).toMatch(/^shared:/);
    expect(local.providerIds).toEqual({});
    expect(local.title).toBe('Song youtube:x');
  });

  it('does not take the link along when a playlist is duplicated', () => {
    const id = library().addPlaylist('Mine', [track('deezer:1')]);
    library().setPlaylistShare(id, { id: 'ABC', key: 'k' });
    const copy = library().duplicatePlaylist(id);
    expect(library().playlists.find((item) => item.id === copy)?.share).toBeUndefined();
    expect(library().playlists.find((item) => item.id === id)?.share?.id).toBe('ABC');
  });
});
