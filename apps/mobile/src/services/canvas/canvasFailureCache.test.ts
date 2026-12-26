import { beforeEach, expect, it, vi } from 'vitest';
import {
  canvasRecentlyFailed,
  forgetCanvasFailure,
  markCanvasFailed,
  onCanvasFailureForgotten,
  resetCanvasFailureCacheForTests,
} from './canvasFailureCache';

beforeEach(resetCanvasFailureCacheForTests);

it('tells open screens once a song they gave up on has a Canvas', () => {
  const heard = vi.fn();
  const stop = onCanvasFailureForgotten(heard);
  forgetCanvasFailure('song');
  expect(heard).not.toHaveBeenCalled();

  markCanvasFailed('song');
  forgetCanvasFailure('song');
  expect(heard.mock.calls).toEqual([['song']]);
  expect(canvasRecentlyFailed('song')).toBe(false);

  stop();
  markCanvasFailed('song');
  forgetCanvasFailure('song');
  expect(heard).toHaveBeenCalledTimes(1);
});
