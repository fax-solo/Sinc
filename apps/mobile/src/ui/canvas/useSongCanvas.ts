/** The Canvas of the song that is on, for a page that wants to show it. */
import { useIsFocused } from '@react-navigation/native';
import type { CanonicalTrack } from '@sinc/shared';
import { useAppActive } from '../../hooks/useAppActive';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { useDevicePerformance } from '../../services/display/devicePerformance';
import { useLyricsPreferences } from '../../services/lyrics/lyricsPreferences';
import { usePlayerStore } from '../../services/player/playerStore';
import {
  framingIn,
  useCanvasChoices,
  type CanvasPlace,
  type Framing,
} from '../../services/canvas/canvasChoices';
import { canvasSeen } from '../../services/canvas/canvasMemory';
import { useCanvasPlayback } from './useCanvasPlayback';

export interface SongCanvas {
  /** Null on a page nobody sees: only one page at a time holds a decoder. */
  uri: string | null;
  /** It has been on screen before: the page can open with it. */
  familiar: boolean;
  /** The picture moves with the music and rests when it is paused. */
  playing: boolean;
  /** The part of the picture that shows here. */
  framing: Framing;
  /** It is certain that there is no video: something else may take its place. */
  missing: boolean;
  handleError: (message?: string) => void;
}

export function useSongCanvas(
  track: CanonicalTrack | null,
  enabled = true,
  place: CanvasPlace = 'page'
): SongCanvas {
  const focused = useIsFocused();
  const appActive = useAppActive();
  const calm = useCalmMotion();
  const { powerSaveMode, lowRamDevice } = useDevicePerformance();
  const onlineEnabled = useLyricsPreferences((state) => state.onlineCanvas);
  const songPlaying = usePlayerStore((state) => state.status === 'playing');
  // Moving pictures cost battery and can be unpleasant: respect every "less".
  const choices = useCanvasChoices((state) => state.choices);
  const wanted = track !== null && choices[track.id]?.video !== null;
  const allowed = enabled && wanted && !calm && !powerSaveMode && !lowRamDevice;
  const canvas = useCanvasPlayback(track, {
    enabled: allowed,
    active: focused && appActive,
    onlineEnabled,
    playing: songPlaying,
  });
  const uri = allowed && focused ? canvas.uri : null;
  return {
    uri,
    familiar: canvasSeen(uri),
    playing: appActive && songPlaying,
    framing: framingIn(choices, track?.id ?? '', place),
    missing: allowed && focused && canvas.settled && !canvas.uri,
    handleError: canvas.handleError,
  };
}
