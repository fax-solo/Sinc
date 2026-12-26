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

/** `best` asks for covers with hardly any compression, `saver` for small ones. */
export type ArtworkQuality = 'saver' | 'standard' | 'best';

let artworkQuality: ArtworkQuality = 'best';

/** The display preferences own the choice; this module only applies it. */
export function setArtworkQuality(quality: ArtworkQuality): void {
  artworkQuality = quality;
}

/** Close steps: a phone halves a picture that is much larger than its place. */
const WIDTHS = [250, 350, 500, 750, 1000, 1400];
const LARGEST = 1400;
/** Below this nobody sees the compression, and rows show many at once. */
const CLEAN_FROM = 500;

/**
 * The same picture, large enough for `pixels`. The picture servers name the
 * width in the address, and catalogs hand out small ones. Never goes below the
 * width it was given, so that small covers keep sharing one cached file.
 */
export function artworkOfWidth(url: string, pixels: number): string {
  const width = WIDTHS.find((step) => step >= pixels) ?? LARGEST;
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
export function sharpArtworkUrl(url: string, size: number): string {
  const pixels = PixelRatio.getPixelSizeForLayoutSize(size);
  if (artworkQuality === 'saver') return artworkOfWidth(url, Math.min(pixels / 2, 350));
  const sharp = artworkOfWidth(url, pixels);
  if (artworkQuality !== 'best' || pixels < CLEAN_FROM) return sharp;
  // Deezer names the JPEG quality as well, and has 80 and 100.
  return sharp.replace(/(\.(?:dzcdn\.net|deezer\.com)\/images\/.*-\d{6})-80-/, '$1-100-');
}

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
