/**
 * The moving cover of an album or single: a silent loop the artist made for
 * Apple Music, often upright. Its address is on the public page of the album,
 * so this can stop working when Apple changes that page.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { providerFetchText } from '../providers/http';
import { itunes, stripItunesPrefix } from '../providers/itunes';
import { isSameRecording, type VideoPicture } from '../providers/ytmusic';

const USER_AGENT = 'Mozilla/5.0';
/** A single and its album often have different covers, and only one that moves. */
const MAX_ALBUMS = 3;
/** Sharper ones are many times the size for a picture that fills a phone. */
const MAX_BITS = 4_000_000;

/** Kept as the list of all sizes: the size to use depends on the settings. */
export const isMotionCover = (address: string): boolean =>
  /^https:\/\/mvod\.itunes\.apple\.com\/[^\s"#]+\.m3u8$/.test(address);

const textOf = (url: string): Promise<string> =>
  providerFetchText(url, { headers: { 'User-Agent': USER_AGENT } }, 12_000);

/** The upright one fits a phone better than the square one. */
export function motionCoverOn(page: string): string | null {
  for (const shape of ['motionDetailTall', 'motionDetailSquare']) {
    const at = page.indexOf(`"${shape}":{`);
    const address = at < 0 ? null : /"video":"([^"]+)"/.exec(page.slice(at, at + 2_000))?.[1];
    if (address && isMotionCover(address)) return address;
  }
  return null;
}

async function albumsWith(track: CanonicalTrack): Promise<string[]> {
  const artist = track.artists[0]?.name ?? '';
  const title = track.title.replace(/\s*[([].*$/, '') || track.title;
  const own = track.id.startsWith('itunes:') ? track.album?.id : undefined;
  const songs = await itunes.searchTracks(`${artist} ${title}`, 10);
  const same = songs.filter((song) =>
    isSameRecording(track, {
      videoId: song.id,
      title: song.title,
      artists: song.artists[0]?.name ?? '',
      album: song.album?.title ?? '',
      durationSeconds: song.durationMs / 1000,
      explicit: song.explicit,
    })
  );
  const ids = [own, ...same.map((song) => song.album?.id)]
    .filter((id): id is string => Boolean(id))
    .map(stripItunesPrefix)
    .filter((id) => /^[1-9]\d*$/.test(id));
  return [...new Set(ids)].slice(0, MAX_ALBUMS);
}

/** Null when no album with the song has a moving cover. */
export async function findMotionCover(track: CanonicalTrack): Promise<string | null> {
  if (!track.artists[0]?.name) return null;
  let unanswered: unknown = null;
  for (const album of await albumsWith(track)) {
    try {
      const found = motionCoverOn(await textOf(`https://music.apple.com/us/album/${album}`));
      if (found) return found;
    } catch (error) {
      unanswered = error;
    }
  }
  if (unanswered) throw unanswered;
  return null;
}

/** An address in a list is a whole one, or a name next to that list. */
const beside = (list: string, address: string): string =>
  address.startsWith('https://') ? address : list.slice(0, list.lastIndexOf('/') + 1) + address;

/** The sharpest size within the limit that every phone can play. */
export function sizeFor(list: string, lines: number): string | null {
  const rows = list.split('\n').map((row) => row.trim());
  const sizes = rows.flatMap((row, index) => {
    const size = /RESOLUTION=(\d+)x(\d+)/.exec(row);
    const bits = Number(/AVERAGE-BANDWIDTH=(\d+)/.exec(row)?.[1] ?? 0);
    const address = rows[index + 1] ?? '';
    if (!row.startsWith('#EXT-X-STREAM-INF:') || !size || !bits) return [];
    if (!row.includes('avc1') || !address || address.startsWith('#')) return [];
    return [{ short: Math.min(Number(size[1]), Number(size[2])), bits, address }];
  });
  const fitting = sizes.filter(({ short, bits }) => short <= lines && bits <= MAX_BITS);
  const best = fitting.sort((a, b) => b.short - a.short || b.bits - a.bits)[0];
  return (best ?? sizes.sort((a, b) => a.bits - b.bits)[0])?.address ?? null;
}

export async function motionPicture(cover: string, lines: number): Promise<VideoPicture> {
  const size = sizeFor(await textOf(cover), lines);
  if (!size) throw new Error('The moving cover has no usable size');
  const list = beside(cover, size);
  const parts = await textOf(list);
  const file = /#EXT-X-MAP:URI="([^"]+\.mp4)"/.exec(parts)?.[1];
  const seconds = [...parts.matchAll(/#EXTINF:([\d.]+)/g)].reduce(
    (total, [, length]) => total + Number(length),
    0
  );
  const url = file ? beside(list, file) : '';
  if (!url.startsWith('https://') || !(seconds > 0)) {
    throw new Error('The moving cover is not one file');
  }
  return { url, userAgent: USER_AGENT, durationSeconds: seconds, whole: true };
}
