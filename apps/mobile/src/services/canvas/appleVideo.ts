/**
 * The song's official music video in Apple's catalog: a free half-minute
 * preview, served without a key. The second place to look, and the one that
 * still answers when YouTube refuses.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { itunes } from '../providers/itunes';
import { isMusicClip, officialVideosAmong, type VideoPicture } from '../providers/ytmusic';

const PREVIEW_SECONDS = 30;
const OTHER_STORE = 'FR';

export const isAppleVideo = (address: string): boolean => address.startsWith('https://');

export function applePicture(url: string): VideoPicture {
  return { url, userAgent: 'Mozilla/5.0', durationSeconds: PREVIEW_SECONDS };
}

/** The address of the preview, or null when Apple has no video of the song. */
export async function findAppleVideo(track: CanonicalTrack): Promise<string | null> {
  const artist = track.artists[0]?.name ?? '';
  if (!artist) return null;
  const title = track.title.replace(/\s*[([].*$/, '') || track.title;
  const query = `${artist} ${title}`;
  let videos = await itunes.searchVideos(query);
  // Some videos play in other countries only, which their own stores know.
  if (videos.length > 0 && videos.every((video) => !video.previewUrl)) {
    videos = await itunes.searchVideos(query, 10, OTHER_STORE);
  }
  const found = officialVideosAmong(
    track,
    videos
      // A shorter one is a trailer, and has no full preview to repeat.
      .filter((video) => video.seconds >= PREVIEW_SECONDS && isAppleVideo(video.previewUrl))
      .filter(({ title: name, seconds }) => isMusicClip(track, { title: name, seconds }))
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
