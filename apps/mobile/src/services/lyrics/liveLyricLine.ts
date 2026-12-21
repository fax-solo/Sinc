/**
 * Always-on lyric line for the playback notification.
 *
 * Subscribes to track changes, the lyrics cache and playback progress, and
 * pushes only the current line to native. Lyrics are resolved through the
 * normal cached chain, so each track costs at most one lookup and nothing is
 * fetched twice.
 */
import { usePlayerProgressStore } from '../player/playerProgressStore';
import { selectCurrentTrack, usePlayerStore } from '../player/playerStore';
import { nativeBridge } from '../native';
import { useLyricsStore } from './lyricsStore';

/** Index of the last line at or before the position (binary search). */
export function activeLineIndex(
  lines: ReadonlyArray<{ timeMs: number }>,
  positionMs: number
): number {
  let low = 0;
  let high = lines.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

let started = false;

export function initLiveLyricLine(): void {
  if (started) return;
  started = true;

  let currentTrackId: string | null = null;
  let lastLine: string | null = null;

  const push = (line: string | null): void => {
    if (line === lastLine) return;
    lastLine = line;
    void nativeBridge.player.setLyricLine?.(line)?.catch(() => undefined);
  };

  const update = (): void => {
    const track = selectCurrentTrack(usePlayerStore.getState());
    if (!track) {
      currentTrackId = null;
      push(null);
      return;
    }
    if (track.id !== currentTrackId) {
      currentTrackId = track.id;
      push(null);
      void useLyricsStore
        .getState()
        .loadLyrics(track)
        .catch(() => undefined);
      return;
    }
    const lyrics = useLyricsStore.getState().cache[track.id];
    if (!lyrics || !lyrics.synced || lyrics.lines.length === 0) {
      push(null);
      return;
    }
    const offset = useLyricsStore.getState().offsets[track.id] ?? 0;
    const position = usePlayerProgressStore.getState().positionMs + offset;
    const index = activeLineIndex(lyrics.lines, position);
    push(index >= 0 ? lyrics.lines[index].text : null);
  };

  usePlayerStore.subscribe(update);
  useLyricsStore.subscribe(update);
  usePlayerProgressStore.subscribe(update);
  update();
}
