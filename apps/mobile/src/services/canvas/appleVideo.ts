/**
 * The song's official music video in Apple's catalog: a free half-minute
 * preview, served without a key. The second place to look, and the one that
 * still answers when YouTube refuses.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { itunes } from '../providers/itunes';
import { officialVideosAmong, type VideoPicture } from '../providers/ytmusic';

const PREVIEW_SECONDS = 30;

export const isAppleVideo = (address: string): boolean => address.startsWith('https://');

export function applePicture(url: string): VideoPicture {
  return { url, userAgent: 'Mozilla/5.0', durationSeconds: PREVIEW_SECONDS };
}

/** The address of the preview, or null when Apple has no video of the song. */
export async function findAppleVideo(track: CanonicalTrack): Promise<string | null> {
  const artist = track.artists[0]?.name ?? '';
  if (!artist) return null;
  const title = track.title.replace(/\s*[([].*$/, '') || track.title;
  const videos = await itunes.searchVideos(`${artist} ${title}`);
  const found = officialVideosAmong(
    track,
    videos
      // A shorter one is a trailer, and has no full preview to repeat.
      .filter((video) => video.seconds >= PREVIEW_SECONDS && isAppleVideo(video.previewUrl))
      .map((video) => ({
        videoId: video.previewUrl,
        title: video.title,
        artists: video.artist,
        album: '',
        durationSeconds: video.seconds,
        explicit: false,
        official: true,
      }))
  );
  return found[0] ?? null;
}
