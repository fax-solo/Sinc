import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkForUpdates, fetchLatestRelease, isVersionOlder, APP_VERSION } from './appUpdates';

describe('isVersionOlder', () => {
  it('compares dotted numeric versions', () => {
    expect(isVersionOlder('0.1.0', '0.2.0')).toBe(true);
    expect(isVersionOlder('0.2.0', '0.1.0')).toBe(false);
    expect(isVersionOlder('1.0.0', '1.0.1')).toBe(true);
    expect(isVersionOlder('1.0.1', '1.0.0')).toBe(false);
    expect(isVersionOlder('1.0.0', '1.0.0')).toBe(false);
  });

  it('handles differing segment counts and invalid segments', () => {
    expect(isVersionOlder('1', '1.0.1')).toBe(true);
    expect(isVersionOlder('1.0.1', '1')).toBe(false);
    expect(isVersionOlder('abc', '1.0.0')).toBe(true);
  });
});

const CHECKSUM = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function releaseAsset(name: string, url = `https://example.com/${name}`) {
  return { name, browser_download_url: url };
}

const releasePayload = {
  tag_name: 'v1.2.3',
  name: 'sinc 1.2.3',
  body: 'Release notes',
  published_at: '2026-01-02T03:04:05Z',
  assets: [releaseAsset('sinc-1.2.3-10203.apk'), releaseAsset('sinc-1.2.3-10203.apk.sha256')],
};

function stubFetchOk(
  body: unknown,
  checksumText: string | null = `${CHECKSUM}  sinc-1.2.3-10203.apk\n`
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).endsWith('.sha256')) {
        if (checksumText == null) return { ok: true, text: async () => '' };
        return { ok: true, text: async () => checksumText };
      }
      return { ok: true, json: async () => body };
    })
  );
}

function stubFetchError() {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchLatestRelease', () => {
  it('parses the version and SHA-256 checksum from the release assets', async () => {
    stubFetchOk(releasePayload);
    const latest = await fetchLatestRelease();
    expect(latest).toEqual({
      versionName: '1.2.3',
      versionCode: 10203,
      apkUrl: 'https://example.com/sinc-1.2.3-10203.apk',
      sha256: CHECKSUM,
      notes: 'Release notes',
      publishedAt: '2026-01-02T03:04:05Z',
    });
  });

  it('uppercases checksums safely to lowercase hex', async () => {
    stubFetchOk(releasePayload, `${CHECKSUM.toUpperCase()}  sinc-1.2.3-10203.apk`);
    expect((await fetchLatestRelease())?.sha256).toBe(CHECKSUM);
  });

  it('returns null checksum when the checksum asset is missing or malformed', async () => {
    stubFetchOk({ ...releasePayload, assets: [releaseAsset('sinc-1.2.3-10203.apk')] });
    const latest = await fetchLatestRelease();
    expect(latest?.versionName).toBe('1.2.3');
    expect(latest?.sha256).toBeNull();

    stubFetchOk(releasePayload, 'not-a-checksum');
    expect((await fetchLatestRelease())?.sha256).toBeNull();

    stubFetchOk(releasePayload, null);
    expect((await fetchLatestRelease())?.sha256).toBeNull();
  });

  it('returns null when no release asset matches the sync name', async () => {
    stubFetchOk({
      ...releasePayload,
      assets: [releaseAsset('app-universal.apk', 'https://example.com/x.apk')],
    });
    expect(await fetchLatestRelease()).toBeNull();
  });

  it('returns null on a non-ok response', async () => {
    stubFetchError();
    expect(await fetchLatestRelease()).toBeNull();
  });

  it('returns null when the network request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await fetchLatestRelease()).toBeNull();
  });
});

describe('checkForUpdates', () => {
  it('reports an available update when the latest release is newer', async () => {
    stubFetchOk(releasePayload);
    const result = await checkForUpdates();
    expect(result.available).toBe(true);
    expect(result.latest?.versionName).toBe('1.2.3');
  });

  it('reports up to date when the latest release is not newer than APP_VERSION', async () => {
    stubFetchOk({
      ...releasePayload,
      assets: [
        releaseAsset(`sinc-${APP_VERSION}-99.apk`, 'https://example.com/old.apk'),
        releaseAsset(`sinc-${APP_VERSION}-99.apk.sha256`, 'https://example.com/old.apk.sha256'),
      ],
    });
    const result = await checkForUpdates();
    expect(result.available).toBe(false);
    expect(result.latest?.versionName).toBe(APP_VERSION);
  });

  it('reports no update and no latest when the fetch fails', async () => {
    stubFetchError();
    expect(await checkForUpdates()).toEqual({ available: false, latest: null });
  });
});
