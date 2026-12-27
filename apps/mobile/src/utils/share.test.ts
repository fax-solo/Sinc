import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildShareLink, SHARE_HOST } from './share';

describe('buildShareLink', () => {
  it('links to things every phone can look up', () => {
    const title = 'x';
    expect(buildShareLink({ type: 'song', id: 'deezer:1', title })).toBe(
      `${SHARE_HOST}/song/deezer%3A1`
    );
    expect(buildShareLink({ type: 'album', id: 'itunes:2', title })).toBe(
      `${SHARE_HOST}/album/itunes%3A2`
    );
    expect(buildShareLink({ type: 'playlist', id: 'ytmusic:PL/a?b', title })).toBe(
      `${SHARE_HOST}/playlist/ytmusic%3APL%2Fa%3Fb`
    );
    expect(buildShareLink({ type: 'playlist', id: 'shared:ABC23', title })).toBe(
      `${SHARE_HOST}/playlist/shared%3AABC23`
    );
  });

  it('searches by name when the id only exists on this phone', () => {
    expect(buildShareLink({ type: 'song', id: 'local:9', title: 'أغنية', subtitle: 'A & B' })).toBe(
      `${SHARE_HOST}/search?query=${encodeURIComponent('أغنية A & B')}`
    );
    expect(buildShareLink({ type: 'artist', id: 'lastfm:dua', title: 'Dua Lipa' })).toBe(
      `${SHARE_HOST}/search?query=Dua%20Lipa`
    );
  });

  it('never fails on a long title full of emoji', () => {
    expect(() =>
      buildShareLink({ type: 'song', id: 'local:1', title: `a${'🎧'.repeat(200)}` })
    ).not.toThrow();
  });

  it('does not pretend that a personal mix can be opened', () => {
    expect(buildShareLink({ type: 'mix', id: 'mix:artist:1', title: 'Mix' })).toBe(SHARE_HOST);
  });

  it('uses the host Android opens in the app and the Worker is named after', () => {
    const read = (path: string) =>
      readFileSync(fileURLToPath(new URL(path, import.meta.url).href), 'utf8');
    const host = new URL(SHARE_HOST).host;
    expect(read('../../android/app/src/main/AndroidManifest.xml')).toContain(
      `android:host="${host}"`
    );
    expect(read('../../../../infra/links/wrangler.toml')).toContain(
      `name = "${host.split('.')[0]}"`
    );
  });
});
