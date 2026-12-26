/**
 * Artwork URL routing (local build). Artwork is loaded straight from the
 * third-party CDNs — no backend proxy. Non-http URIs (local files, bundled
 * assets) pass through untouched, and empty strings yield `undefined`.
 */
import { Image, PixelRatio } from 'react-native';

export function artworkUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  return url;
}

/** Close steps: a phone halves a picture that is much larger than its place. */
const WIDTHS = [250, 350, 500, 750, 1000];

/**
 * The same picture, large enough for `pixels`. The picture servers name the
 * width in the address, and catalogs hand out small ones. Never goes below the
 * width it was given, so that small covers keep sharing one cached file.
 */
export function artworkOfWidth(url: string, pixels: number): string {
  const width = WIDTHS.find((step) => step >= pixels) ?? 1000;
  const larger = (pattern: RegExp, name: (size: number) => string) =>
    url.replace(pattern, (whole, given: string) => (Number(given) >= width ? whole : name(width)));

  if (/^https:\/\/[\w.-]+\.(?:dzcdn\.net|deezer\.com)\/images\//.test(url)) {
    return larger(/\/(\d+)x\d+(?=-)/, (size) => `/${size}x${size}`);
  }
  if (/^https:\/\/[\w.-]+\.mzstatic\.com\//.test(url)) {
    return larger(/\/(\d+)x\d+bb(?=[.-])/, (size) => `/${size}x${size}bb`);
  }
  if (/^https:\/\/[\w.-]+\.(?:googleusercontent|ggpht)\.com\//.test(url)) {
    return larger(/=w(\d+)-h\d+/, (size) => `=w${size}-h${size}`);
  }
  // Spotify keeps two sizes that matter, Audius three.
  if (width > 300 && url.startsWith('https://i.scdn.co/')) {
    return url.replace(/\/ab67616d0000(?:1e02|4851)/, '/ab67616d0000b273');
  }
  if (width > 500) return url.replace(/\/(?:150x150|480x480)\.jpg$/, '/1000x1000.jpg');
  return url;
}

/** For a place `size` wide on this screen. */
export const sharpArtworkUrl = (url: string, size: number): string =>
  artworkOfWidth(url, PixelRatio.getPixelSizeForLayoutSize(size));

/** For the notification, the lock screen and the file of a download. */
export const coverForSystem = (url: string | null | undefined, pixels = 500): string | undefined =>
  url ? artworkOfWidth(url, pixels) : undefined;

/** Warms the native image cache for the first `count` artworks (no-ops on
 *  web). Fire-and-forget: failures are silently ignored. */
export function prefetchArtworks(
  urls: Array<string | null | undefined>,
  count = 10,
  size = 0
): void {
  let remaining = count;
  for (const url of urls) {
    if (remaining <= 0) break;
    const uri = artworkUrl(url);
    if (!uri || !/^https?:\/\//i.test(uri)) continue;
    remaining -= 1;
    void Image.prefetch(sharpArtworkUrl(uri, size)).catch(() => undefined);
  }
}
