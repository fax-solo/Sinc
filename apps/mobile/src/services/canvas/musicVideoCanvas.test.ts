import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { canvas, find, channel, picture, apple, cover, moving, NotReady } = vi.hoisted(() => ({
  NotReady: class extends Error {},
  canvas: {
    available: vi.fn(),
    local: vi.fn(),
    clip: vi.fn(),
    keep: vi.fn(),
    remove: vi.fn(async () => undefined),
    clearRecent: vi.fn(async () => undefined),
  },
  find: vi.fn(),
  channel: vi.fn(),
  picture: vi.fn(),
  apple: vi.fn(),
  cover: vi.fn(),
  moving: vi.fn(),
}));
vi.mock('../native', () => ({ nativeBridge: { canvas } }));
vi.mock('../display/devicePerformance', () => ({
  getDevicePerformance: () => ({ modestDevice: true }),
}));
vi.mock('../providers/ytmusic', () => ({
  findOfficialVideos: find,
  findChannelVideos: channel,
  pictureOf: picture,
  PictureNotReadyError: NotReady,
}));

vi.mock('./appleVideo', async (original) => ({
  ...(await original<object>()),
  findAppleVideo: apple,
}));
vi.mock('./motionCover', async (original) => ({
  ...(await original<object>()),
  findMotionCover: cover,
  motionPicture: moving,
}));

import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { canvasStorageKey } from './canvasIdentity';
import { canvasChoiceOf, useCanvasChoices } from './canvasChoices';
import { foundCanvas, rememberCanvas } from './canvasMemory';
import {
  chooseCanvas,
  forgetStreamedClip,
  keepMusicVideoClip,
  loopWindow,
  musicVideoClip,
  musicVideoUnderway,
  renewClips,
} from './musicVideoCanvas';

const track = { id: 'deezer:1', title: 'Song', artists: [] } as unknown as CanonicalTrack;
const key = canvasStorageKey(track);
const COVER = 'https://mvod.itunes.apple.com/a/loop.m3u8';
const LOOP = {
  url: 'https://mvod.itunes.apple.com/a/loop.mp4',
  userAgent: 'UA',
  durationSeconds: 23,
  whole: true,
};
const file = { key, localUri: 'file:///recent/song.mp4', sizeBytes: 9 };

beforeEach(() => {
  vi.resetAllMocks();
  storage.remove(STORAGE_KEYS.YT_CLIPS);
  canvas.remove.mockResolvedValue(undefined);
  useCanvasChoices.setState({ choices: {} });
  forgetStreamedClip(key);
  canvas.available.mockReturnValue(true);
  canvas.local.mockResolvedValue(null);
  canvas.clip.mockResolvedValue(file);
  canvas.keep.mockResolvedValue({ ...file, localUri: 'file:///canvas/song.mp4' });
  find.mockResolvedValue(['video']);
  channel.mockResolvedValue([]);
  apple.mockResolvedValue(null);
  cover.mockResolvedValue(null);
  moving.mockResolvedValue(LOOP);
  picture.mockResolvedValue({ url: 'https://v.test/1', userAgent: 'UA', durationSeconds: 200 });
});

describe('music video Canvas', () => {
  it('repeats a part from the middle or the chosen start, never past the end', () => {
    expect(loopWindow(200, 12)).toEqual({ startMs: 70_000, endMs: 82_000 });
    expect(loopWindow(200, 20, 30)).toEqual({ startMs: 30_000, endMs: 50_000 });
    expect(loopWindow(200, 20, 195)).toEqual({ startMs: 180_000, endMs: 200_000 });
    expect(loopWindow(8, 12)).toEqual({ startMs: 0, endMs: 8_000 });
  });

  it('cuts the clip once for pages that ask together', async () => {
    expect(musicVideoUnderway(track)).toBe(false);
    const both = Promise.all([musicVideoClip(track), musicVideoClip(track)]);
    expect(musicVideoUnderway(track)).toBe(true);
    const [a, b] = await both;
    expect(a?.uri).toBe(file.localUri);
    expect(b).toBe(a);
    expect(canvas.clip.mock.calls).toEqual([['https://v.test/1', 'UA', key, 70_000, 20_000]]);
  });

  it('asks for the chosen lines, and starts over when they change', async () => {
    const asked = () => picture.mock.calls.at(-1)?.[2]?.lines;
    await musicVideoClip(track);
    expect(asked()).toBe(480);
    useDisplayPreferences.getState().setCanvasQuality(1080);
    canvas.clearRecent.mockResolvedValue(undefined);
    rememberCanvas(key, { uri: file.localUri });
    await renewClips();
    expect(canvas.clearRecent).toHaveBeenCalledTimes(1);
    expect(foundCanvas(key, true)).toBeNull();
    await musicVideoClip(track);
    expect(asked()).toBe(1080);
    useDisplayPreferences.getState().setCanvasQuality('auto');
  });

  it('needs no network for a clip that is on the phone', async () => {
    canvas.local.mockResolvedValue(file);
    expect((await musicVideoClip(track))?.uri).toBe(file.localUri);
    expect(find).not.toHaveBeenCalled();
  });

  it('remembers that a song has no video, but not that nobody answered', async () => {
    find.mockRejectedValueOnce(new Error('offline'));
    await expect(musicVideoClip(track)).rejects.toThrow('offline');
    find.mockResolvedValue([]);
    expect(await musicVideoClip(track)).toBeNull();
    expect(await musicVideoClip(track)).toBeNull();
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("looks on the artist's channel when the first video shows nothing", async () => {
    const good = { url: 'https://v.test/2', userAgent: 'UA', durationSeconds: 200 };
    channel.mockResolvedValue(['video', 'live']);
    picture.mockImplementation(async (id: string) => (id === 'live' ? good : null));
    await musicVideoClip(track);
    expect(canvas.clip.mock.calls[0]?.[0]).toBe(good.url);
    expect(picture.mock.calls.map(([id]) => id)).toEqual(['video', 'live']);
    // Next time it goes straight to the one that worked.
    await musicVideoClip(track);
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('takes the video from Apple when YouTube refuses, and remembers it', async () => {
    const url = 'https://video-ssl.itunes.apple.com/a.m4v';
    find.mockRejectedValue(new Error('refused'));
    apple.mockResolvedValue(url);
    await musicVideoClip(track);
    expect(canvas.clip.mock.calls[0]).toEqual([url, 'Mozilla/5.0', key, 10_000, 20_000]);
    expect(channel).not.toHaveBeenCalled();
    await musicVideoClip(track);
    expect(apple).toHaveBeenCalledTimes(1);
    // Its address has died: look again instead of trying it forever.
    canvas.clip.mockRejectedValueOnce(new Error('404'));
    await expect(musicVideoClip(track)).rejects.toThrow('404');
    await musicVideoClip(track);
    expect(apple).toHaveBeenCalledTimes(2);
  });

  it('waits for a video that is not ready only when Apple has none', async () => {
    const ready = { url: 'https://v.test/3', userAgent: 'UA', durationSeconds: 200 };
    picture.mockRejectedValueOnce(new NotReady()).mockResolvedValueOnce(ready);
    await musicVideoClip(track);
    expect(apple).toHaveBeenCalledTimes(1);
    expect(picture).toHaveBeenLastCalledWith('video', undefined, {
      patient: true,
      lines: 480,
    });
    expect(canvas.clip.mock.calls[0]?.[0]).toBe(ready.url);
    expect(channel).not.toHaveBeenCalled();
  });

  it('does not conclude "none" while one source is silent', async () => {
    find.mockRejectedValue(new Error('refused'));
    await expect(musicVideoClip(track)).rejects.toThrow('refused');
    expect(await musicVideoClip(track).catch(() => 'again')).toBe('again');
  });

  it('looks again for songs an older version gave up on', async () => {
    storage.setObject(STORAGE_KEYS.YT_CLIPS, [[track.id, null, Date.now()]]);
    expect(await musicVideoClip(track)).not.toBeNull();
  });

  it('keeps a video that an older version found', async () => {
    storage.setObject(STORAGE_KEYS.YT_CLIPS, [[track.id, 'older', Date.now(), 4]]);
    await musicVideoClip(track);
    expect(picture.mock.calls[0]?.[0]).toBe('older');
    expect(find).not.toHaveBeenCalled();
  });

  it('shows the whole moving cover when there is no video, and remembers it', async () => {
    find.mockResolvedValue([]);
    cover.mockResolvedValue(COVER);
    await musicVideoClip(track);
    expect(canvas.clip.mock.calls[0]).toEqual([LOOP.url, 'UA', key, 0, 23_000]);
    expect(channel).not.toHaveBeenCalled();
    await musicVideoClip(track);
    expect(cover).toHaveBeenCalledTimes(1);
    expect(moving).toHaveBeenLastCalledWith(COVER, 480);
    canvas.available.mockReturnValue(false);
    expect((await musicVideoClip(track))?.uri).toBe(LOOP.url);
  });

  it('puts the moving cover before the video when the settings say so', async () => {
    cover.mockResolvedValue(COVER);
    await musicVideoClip(track);
    expect(cover).not.toHaveBeenCalled();
    useDisplayPreferences.getState().setCanvasFirst('cover');
    await musicVideoClip(track);
    expect(canvas.clip.mock.calls.map(([url]) => url)).toEqual(['https://v.test/1', LOOP.url]);
    cover.mockResolvedValue(null);
    storage.remove(STORAGE_KEYS.YT_CLIPS);
    await musicVideoClip(track);
    expect(canvas.clip.mock.calls.at(-1)?.[0]).toBe('https://v.test/1');
    useDisplayPreferences.getState().setCanvasFirst('video');
  });

  it('saves the clip with a download', async () => {
    expect((await keepMusicVideoClip(track))?.uri).toBe('file:///canvas/song.mp4');
    canvas.keep.mockResolvedValue(null);
    await expect(keepMusicVideoClip(track)).rejects.toThrow();
  });

  it('repeats a part of the online video in the browser', async () => {
    canvas.available.mockReturnValue(false);
    expect((await musicVideoClip(track))?.uri).toBe('https://v.test/1#t=70,90');
    await musicVideoClip(track);
    expect(picture).toHaveBeenCalledTimes(1);
    expect(await keepMusicVideoClip(track)).toBeNull();
  });

  it('prefers the piece it can hold in memory, and streams when that fails', async () => {
    const piece = vi.fn().mockResolvedValue({ uri: 'blob:x#t=0,14.7', sizeBytes: 9 });
    canvas.available.mockReturnValue(false);
    Object.assign(canvas, { piece });
    expect((await musicVideoClip(track))?.uri).toBe('blob:x#t=0,14.7');
    expect(piece).toHaveBeenCalledWith('https://v.test/1', 'UA', 70, 20);
    forgetStreamedClip(key);
    piece.mockRejectedValue(new Error('403'));
    expect((await musicVideoClip(track))?.uri).toBe('https://v.test/1#t=70,90');
    Object.assign(canvas, { piece: undefined });
  });

  describe('chosen by the user', () => {
    const pick = { video: 'abcdefghijk', title: 'Live', start: 30, seconds: 200 };

    it('shows that video from there, and drops the old clip', async () => {
      await chooseCanvas(track, pick);
      const chosen = canvasStorageKey(track);
      expect(chosen).not.toBe(key);
      expect(picture.mock.calls[0]?.[0]).toBe(pick.video);
      expect(canvas.clip.mock.calls[0]?.slice(2)).toEqual([chosen, 30_000, 20_000]);
      expect(foundCanvas(chosen, true)?.uri).toBe(file.localUri);
      expect(canvas.remove).toHaveBeenCalledWith(key);
      expect(find).not.toHaveBeenCalled();
    });

    it('asks again for a video that was not ready', async () => {
      picture.mockRejectedValueOnce(new NotReady());
      await chooseCanvas(track, pick);
      expect(picture).toHaveBeenCalledTimes(2);
      expect(canvas.clip).toHaveBeenCalledTimes(1);
    });

    it('stays as it was when the video cannot be used', async () => {
      useCanvasChoices.getState().merge(track.id, { mini: { x: 0, y: 0, zoom: 2 } });
      const before = canvasChoiceOf(track.id);
      picture.mockResolvedValue(null);
      await expect(chooseCanvas(track, pick)).rejects.toThrow();
      expect(canvasChoiceOf(track.id)).toEqual(before);
      expect(canvas.remove).not.toHaveBeenCalled();
    });

    it('shows none when it is turned off, and finds one again afterwards', async () => {
      await chooseCanvas(track, { video: null });
      expect(await musicVideoClip(track)).toBeNull();
      expect(picture).not.toHaveBeenCalled();
      await chooseCanvas(track, null);
      expect(canvasChoiceOf(track.id)).toBeUndefined();
      expect(await musicVideoClip(track)).not.toBeNull();
    });
  });
});
