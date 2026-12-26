/**
 * Small pure decisions shared by the lyrics screen's scroll and chrome logic.
 * Kept separate from the component so the manual-scroll rules are testable.
 */
import type { LyricsSyncLevel } from '../../../services/lyrics/lyricSync';

export interface FollowState {
  synced: boolean;
  manual: boolean;
  autoScroll: boolean;
  activeIndex: number;
}

/** The list may follow the active line only when nothing overrides it. */
export function shouldFollowActiveLine(state: FollowState): boolean {
  return state.synced && !state.manual && state.autoScroll && state.activeIndex >= 0;
}

/**
 * When a manual scroll should snap back. With auto-scroll off the user keeps
 * their place until they explicitly ask to return.
 */
export function manualScrollReturnAt(
  nowMs: number,
  autoScroll: boolean,
  timeoutMs: number
): number | null {
  return autoScroll ? nowMs + timeoutMs : null;
}

/** Show the "current line" escape hatch only when there is a line to return to. */
export function shouldShowReturnToCurrentLine(state: {
  synced: boolean;
  manual: boolean;
  activeIndex: number;
}): boolean {
  return state.synced && state.manual && state.activeIndex >= 0;
}

export function syncLevelLabel(level: LyricsSyncLevel): string {
  if (level === 'word') return 'Word by word';
  if (level === 'line') return 'Line by line';
  return 'Not timed';
}
