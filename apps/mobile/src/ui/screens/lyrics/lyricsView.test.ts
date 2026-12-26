import { describe, expect, it } from 'vitest';
import {
  manualScrollReturnAt,
  shouldFollowActiveLine,
  shouldShowReturnToCurrentLine,
  syncLevelLabel,
} from './lyricsView';

describe('lyrics view decisions', () => {
  it('follows the active line only when synced, not manual and auto-scroll is on', () => {
    const base = { synced: true, manual: false, autoScroll: true, activeIndex: 3 };
    expect(shouldFollowActiveLine(base)).toBe(true);
    expect(shouldFollowActiveLine({ ...base, manual: true })).toBe(false);
    expect(shouldFollowActiveLine({ ...base, autoScroll: false })).toBe(false);
    expect(shouldFollowActiveLine({ ...base, synced: false })).toBe(false);
    expect(shouldFollowActiveLine({ ...base, activeIndex: -1 })).toBe(false);
  });

  it('schedules a snap-back only when auto-scroll is enabled', () => {
    expect(manualScrollReturnAt(1000, true, 4500)).toBe(5500);
    expect(manualScrollReturnAt(1000, false, 4500)).toBeNull();
  });

  it('shows the return button only when there is an active line to return to', () => {
    expect(shouldShowReturnToCurrentLine({ synced: true, manual: true, activeIndex: 2 })).toBe(
      true
    );
    expect(shouldShowReturnToCurrentLine({ synced: true, manual: false, activeIndex: 2 })).toBe(
      false
    );
    expect(shouldShowReturnToCurrentLine({ synced: true, manual: true, activeIndex: -1 })).toBe(
      false
    );
    expect(shouldShowReturnToCurrentLine({ synced: false, manual: true, activeIndex: 2 })).toBe(
      false
    );
  });

  it('names the actual synchronization type', () => {
    expect(syncLevelLabel('word')).toBe('Word by word');
    expect(syncLevelLabel('line')).toBe('Line by line');
    expect(syncLevelLabel('static')).toBe('Not timed');
  });
});
