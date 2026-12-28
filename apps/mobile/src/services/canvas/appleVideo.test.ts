import { beforeEach, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { search } = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('../native', () => ({ nativeBridge: {} }));
vi.mock('../providers/itunes', () => ({ itunes: { searchVideos: search } }));

import { findAppleVideo } from './appleVideo';

const track = {
  id: 'deezer:1',
  title: 'Saviour (feat. First Aid Kit)',
  artists: [{ name: 'George Ezra' }],
  durationMs: 212_000,
} as unknown as CanonicalTrack;
const video = (artist: string, title: string, seconds = 214) => ({
  artist,
  title,
  seconds,
  previewUrl: `https://apple.test/${artist}/${title}`,
});

beforeEach(() => search.mockReset());

it('finds the video of the song, whoever else is credited', async () => {
  search.mockResolvedValue([
    video('George Ezra', 'Budapest'),
    video('George Ezra & First Aid Kit', 'Saviour (feat. First Aid Kit)'),
  ]);
  expect(await findAppleVideo(track)).toContain('Saviour');
  expect(search).toHaveBeenCalledWith('George Ezra Saviour');
});

it('asks another country when this one has the video without a preview', async () => {
  search
    .mockResolvedValueOnce([{ ...video('George Ezra', 'Saviour'), previewUrl: '' }])
    .mockResolvedValueOnce([video('George Ezra', 'Saviour')]);
  expect(await findAppleVideo(track)).toContain('Saviour');
  search.mockResolvedValue([]);
  expect(await findAppleVideo(track)).toBeNull();
  expect(search).toHaveBeenCalledTimes(3);
});

it('takes no cover, other song, lyric video or trailer', async () => {
  search.mockResolvedValue([
    video('Prudence', 'Saviour (George Ezra Cover)'),
    video('George Ezra', 'Budapest'),
    video('George Ezra', 'Saviour (Lyric Video)'),
    video('George Ezra', 'Saviour', 20),
  ]);
  expect(await findAppleVideo(track)).toBeNull();
});
