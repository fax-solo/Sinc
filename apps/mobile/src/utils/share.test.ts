import { describe, expect, it } from 'vitest';
import { buildShareLink, SHARE_HOST } from './share';

describe('buildShareLink', () => {
  it('builds a deep link per entity type', () => {
    expect(buildShareLink('song', 'abc')).toBe(`${SHARE_HOST}/song/abc`);
    expect(buildShareLink('album', '123')).toBe(`${SHARE_HOST}/album/123`);
    expect(buildShareLink('artist', 'x')).toBe(`${SHARE_HOST}/artist/x`);
    expect(buildShareLink('playlist', 'p1')).toBe(`${SHARE_HOST}/playlist/p1`);
    expect(buildShareLink('mix', 'm1')).toBe(`${SHARE_HOST}/mix/m1`);
  });

  it('encodes ids so separators cannot escape the path', () => {
    expect(buildShareLink('artist', 'x/y?z')).toBe(`${SHARE_HOST}/artist/x%2Fy%3Fz`);
    expect(buildShareLink('song', 'أغنية')).toBe(
      `${SHARE_HOST}/song/${encodeURIComponent('أغنية')}`
    );
  });
});
