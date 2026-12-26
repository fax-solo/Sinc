import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  artworkOfWidth,
  artworkUrl,
  prefetchArtworks,
  setArtworkQuality,
  sharpArtworkUrl,
} from './artwork';

const { mockPrefetch } = vi.hoisted(() => ({ mockPrefetch: vi.fn(async () => true) }));

vi.mock('react-native', () => ({
  Image: { prefetch: mockPrefetch },
  PixelRatio: { getPixelSizeForLayoutSize: (size: number) => size * 2 },
}));

const consoleMock = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('artworkUrl', () => {
  it('passes remote http(s) artwork through untouched (no backend proxy)', () => {
    expect(artworkUrl('https://cdn/x?a=b')).toBe('https://cdn/x?a=b');
  });

  it('passes through local or non-http uris untouched', () => {
    expect(artworkUrl('file:///sdcard/cover.jpg')).toBe('file:///sdcard/cover.jpg');
    expect(artworkUrl('asset:cover')).toBe('asset:cover');
  });

  it('returns undefined for empty values', () => {
    expect(artworkUrl()).toBeUndefined();
    expect(artworkUrl('')).toBeUndefined();
  });
});

describe('artworkOfWidth', () => {
  const deezer = (size: number) =>
    `https://cdn-images.dzcdn.net/images/cover/ab/${size}x${size}-000000-80-0-0.jpg`;
  const apple = (size: number) =>
    `https://is1-ssl.mzstatic.com/image/thumb/a/100x100.jpg/${size}x${size}bb.jpg`;

  it.each([
    [deezer(250), deezer(750)],
    [apple(300), apple(750)],
    [
      'https://lh3.googleusercontent.com/x=w544-h544-l90-rj',
      'https://lh3.googleusercontent.com/x=w750-h750-l90-rj',
    ],
    ['https://a.b/content/c/480x480.jpg', 'https://a.b/content/c/1000x1000.jpg'],
    ['https://i.scdn.co/image/ab67616d00001e02ff', 'https://i.scdn.co/image/ab67616d0000b273ff'],
  ])('asks for a larger %s', (given, larger) => {
    expect(artworkOfWidth(given, 640)).toBe(larger);
  });

  it('never shrinks a picture, nor asks for more than there is', () => {
    expect(artworkOfWidth(deezer(500), 90)).toBe(deezer(500));
    expect(artworkOfWidth(deezer(250), 90)).toBe(deezer(250));
    expect(artworkOfWidth(deezer(250), 3000)).toBe(deezer(1400));
  });

  it('leaves addresses it does not know alone', () => {
    for (const url of ['https://x.com/100x100bb.jpg', 'file:///a/250x250-1.jpg']) {
      expect(artworkOfWidth(url, 640)).toBe(url);
    }
  });
});

describe('sharpArtworkUrl', () => {
  const deezer = (size: number, quality = 80) =>
    `https://cdn-images.dzcdn.net/images/cover/ab/${size}x${size}-000000-${quality}-0-0.jpg`;

  afterEach(() => setArtworkQuality('best'));

  it('takes the least compressed cover for large places only', () => {
    expect(sharpArtworkUrl(deezer(250), 330)).toBe(deezer(750, 100));
    expect(sharpArtworkUrl(deezer(250), 100)).toBe(deezer(250));
  });

  it('fits the screen, or stays small, when asked to', () => {
    setArtworkQuality('standard');
    expect(sharpArtworkUrl(deezer(250), 330)).toBe(deezer(750));
    setArtworkQuality('saver');
    expect(sharpArtworkUrl(deezer(250), 330)).toBe(deezer(350));
  });
});

describe('prefetchArtworks', () => {
  it('fetches the size that will be shown', () => {
    prefetchArtworks(['https://e-cdns-images.dzcdn.net/images/cover/a/250x250-0.jpg'], 1, 300);
    expect(mockPrefetch).toHaveBeenCalledWith(
      'https://e-cdns-images.dzcdn.net/images/cover/a/750x750-0.jpg'
    );
  });

  it('prefetches up to count remote artworks and skips non-http', () => {
    prefetchArtworks(
      ['https://cdn/1.jpg', 'file:///local.jpg', 'https://cdn/2.jpg', 'https://cdn/3.jpg'],
      2
    );
    expect(mockPrefetch).toHaveBeenCalledTimes(2);
    const firstCall = (mockPrefetch.mock.calls as unknown as [string][])[0];
    expect(firstCall[0]).toBe('https://cdn/1.jpg');
    void consoleMock;
  });

  it('survives a throwing prefetch', async () => {
    mockPrefetch.mockRejectedValue(new Error('no'));
    expect(() => prefetchArtworks(['https://cdn/1.jpg'])).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockPrefetch).toHaveBeenCalled();
  });
});
