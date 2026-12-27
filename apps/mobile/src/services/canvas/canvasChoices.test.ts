import { beforeEach, describe, expect, it } from 'vitest';
import {
  CENTERED,
  EVERY_SONG,
  cleanChoices,
  framingIn,
  useCanvasChoices,
  videoIdFromLink,
} from './canvasChoices';

beforeEach(() => useCanvasChoices.setState({ choices: {} }));

describe('canvas choices', () => {
  it('keeps only what can be used', () => {
    expect(
      cleanChoices({
        good: { video: 'abcdefghijk', start: -4, page: { x: 9, y: 0.2, zoom: 99 } },
        off: { video: null },
        evil: { video: 'https://evil.test/a.mp4' },
        junk: 7,
      })
    ).toEqual({
      good: { video: 'abcdefghijk', start: 0, page: { x: 1, y: 0.2, zoom: 3 } },
      off: { video: null },
    });
    expect(cleanChoices([1])).toEqual({});
  });

  it('uses the framing of the song, then that of every song', () => {
    const { merge } = useCanvasChoices.getState();
    const left = { x: 0, y: 0.5, zoom: 1 };
    const right = { x: 1, y: 0.5, zoom: 2 };
    merge(EVERY_SONG, { page: left });
    merge('a', { page: right });
    const { choices } = useCanvasChoices.getState();
    expect(framingIn(choices, 'a', 'page')).toEqual(right);
    expect(framingIn(choices, 'b', 'page')).toEqual(left);
    expect(framingIn(choices, 'a', 'mini')).toBe(CENTERED);
  });

  it('forgets the oldest songs, but never the framing of every song', () => {
    const many = Object.fromEntries(
      Array.from({ length: 600 }, (_, index) => [`s${index}`, { video: null }])
    );
    useCanvasChoices.getState().restore({ [EVERY_SONG]: { page: CENTERED }, ...many });
    const { choices } = useCanvasChoices.getState();
    expect(Object.keys(choices)).toHaveLength(501);
    expect(choices[EVERY_SONG]).toBeDefined();
    expect(choices.s0).toBeUndefined();
  });

  it.each([
    ['https://www.youtube.com/watch?v=abcdefghijk', 'abcdefghijk'],
    ['https://music.youtube.com/watch?list=x&v=abc-efg_ijk&si=1', 'abc-efg_ijk'],
    [' youtu.be/abcdefghijk?t=4 ', 'abcdefghijk'],
    ['https://youtube.com/shorts/abcdefghijk', 'abcdefghijk'],
    ['https://evil.test/watch?v=abcdefghijk', null],
    ['https://notyoutube.com/watch?v=abcdefghijk', null],
    ['hello', null],
  ])('reads %s', (link, id) => expect(videoIdFromLink(link)).toBe(id));
});
