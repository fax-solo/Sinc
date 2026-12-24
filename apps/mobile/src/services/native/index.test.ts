import { beforeEach, describe, expect, it, vi } from 'vitest';

const ytDownload = vi.fn(async (..._args: unknown[]) => null);

vi.mock('react-native', () => ({
  NativeEventEmitter: class {
    addListener() {}
    removeListener() {}
    removeAllListeners() {}
    emit() {}
  },
  NativeModules: {
    SincYt: {
      download: (...args: unknown[]) => ytDownload(...args),
    },
  },
  Platform: { OS: 'android', Version: 0, select: (specs: Record<string, unknown>) => specs },
}));

import { nativeBridge } from './index';

describe('SincYt.download bridge', () => {
  beforeEach(() => {
    ytDownload.mockClear();
  });

  it('forwards every native argument including permission and license', async () => {
    await nativeBridge.yt.download(
      'job-1',
      'Artist - Title',
      'file.m4a',
      210_000,
      'https://media.example/audio',
      'Title',
      false,
      'Artist',
      'Album',
      'https://art.example/cover',
      'Title.m4a',
      'https://preview.example/clip',
      '256',
      'Music/Sinc',
      'verified_permitted',
      'https://creativecommons.org/licenses/by/4.0/'
    );

    expect(ytDownload).toHaveBeenCalledTimes(1);
    expect(ytDownload.mock.calls[0]).toEqual([
      'job-1',
      'Artist - Title',
      'file.m4a',
      210_000,
      'https://media.example/audio',
      'Title',
      false,
      'Artist',
      'Album',
      'https://art.example/cover',
      'Title.m4a',
      'https://preview.example/clip',
      '256',
      'Music/Sinc',
      'verified_permitted',
      'https://creativecommons.org/licenses/by/4.0/',
    ]);
    // SincYtModule.download declares 16 arguments plus the RN Promise.
    expect(ytDownload.mock.calls[0]?.length).toBe(16);
  });
});
