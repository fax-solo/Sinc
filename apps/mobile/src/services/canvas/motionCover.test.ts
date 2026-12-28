import { beforeEach, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { text, search } = vi.hoisted(() => ({ text: vi.fn(), search: vi.fn() }));
vi.mock('../native', () => ({ nativeBridge: {} }));
vi.mock('../providers/http', async (original) => ({
  ...(await original<object>()),
  providerFetchText: text,
}));
vi.mock('../providers/itunes', async (original) => ({
  ...(await original<object>()),
  itunes: { searchTracks: search },
}));

import { findMotionCover, motionCoverOn, motionPicture, sizeFor } from './motionCover';

const cover = (name: string) => `https://mvod.itunes.apple.com/a/${name}.m3u8`;
const entry = (shape: string, name: string) =>
  `"${shape}":{"previewFrame":{"width":1},"video":"${cover(name)}"}`;
const song = (album: string, title = 'Snooze', artist = 'SZA') => ({
  id: `itunes:${album}0`,
  title,
  artists: [{ name: artist }],
  album: { id: `itunes:${album}`, title: 'SOS' },
  durationMs: 201_000,
  providerIds: {},
});
const track = { ...song('1'), id: 'deezer:1' } as unknown as CanonicalTrack;

const SIZES = [
  '#EXTM3U',
  '#EXT-X-I-FRAME-STREAM-INF:AVERAGE-BANDWIDTH=9,CODECS="avc1.64001f",RESOLUTION=436x582,URI="x.m3u8"',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=771242,CODECS="avc1.64001f",RESOLUTION=436x582',
  'small.m3u8',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=596233,CODECS="hvc1.2.2",RESOLUTION=470x620',
  'other-codec.m3u8',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3786990,CODECS="avc1.640028",RESOLUTION=1078x1438',
  'sharp.m3u8',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=9752475,CODECS="avc1.640028",RESOLUTION=1080x1440',
  'huge.m3u8',
].join('\n');

beforeEach(() => {
  text.mockReset();
  search.mockReset();
});

it('prefers the upright cover, and trusts only addresses of Apple', () => {
  const square = entry('motionDetailSquare', 'square');
  expect(motionCoverOn(`{${square},${entry('motionDetailTall', 'tall')}}`)).toBe(cover('tall'));
  expect(motionCoverOn(`{${square}}`)).toBe(cover('square'));
  expect(motionCoverOn('{"videoArtwork":null}')).toBeNull();
  expect(
    motionCoverOn('"motionDetailTall":{"video":"https://evil.test/mvod.itunes.apple.com/a.m3u8"}')
  ).toBeNull();
});

it('looks on every album with this recording, and on no other', async () => {
  search.mockResolvedValue([
    song('1'),
    song('7', 'Kill Bill'),
    song('8', 'Snooze', 'X'),
    song('2'),
  ]);
  text.mockResolvedValueOnce('nothing').mockResolvedValueOnce(entry('motionDetailTall', 'b'));
  expect(await findMotionCover(track)).toBe(cover('b'));
  expect(text.mock.calls.map(([url]) => url)).toEqual([
    'https://music.apple.com/us/album/1',
    'https://music.apple.com/us/album/2',
  ]);
});

it('tells "none" from "nobody answered"', async () => {
  search.mockResolvedValue([song('1')]);
  text.mockResolvedValueOnce('nothing');
  expect(await findMotionCover(track)).toBeNull();
  text.mockRejectedValueOnce(new Error('offline'));
  await expect(findMotionCover(track)).rejects.toThrow('offline');
});

it('takes the sharpest size for the settings, but not a huge one', () => {
  expect(sizeFor(SIZES, 480)).toBe('small.m3u8');
  expect(sizeFor(SIZES, 1080)).toBe('sharp.m3u8');
  expect(sizeFor(SIZES, 100)).toBe('small.m3u8');
  expect(sizeFor('#EXTM3U', 480)).toBeNull();
});

it('finds the one file and its length', async () => {
  text
    .mockResolvedValueOnce(SIZES)
    .mockResolvedValueOnce(
      '#EXT-X-MAP:URI="loop-.mp4",BYTERANGE="8@0"\n#EXTINF:2.5,\nloop-.mp4\n#EXTINF:3,\nloop-.mp4'
    );
  expect(await motionPicture(cover('c'), 480)).toMatchObject({
    url: 'https://mvod.itunes.apple.com/a/loop-.mp4',
    durationSeconds: 5.5,
    whole: true,
  });
  text.mockResolvedValue(SIZES);
  await expect(motionPicture(cover('c'), 480)).rejects.toThrow();
});
