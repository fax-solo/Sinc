import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { providerFetchJson } from './http';
import { findAudiusSource, findFmaSource, findJamendoSource } from './download-source';

vi.mock('./http', () => ({ providerFetchJson: vi.fn() }));

const fetchMock = vi.mocked(providerFetchJson);

function track(title = 'Daylight', artist = 'Ariana Grande'): CanonicalTrack {
  return {
    id: `itunes:${title}`,
    title,
    durationMs: 210_000,
    artists: [{ id: `artist:${artist}`, name: artist, providerIds: {}, genres: [] }],
    providerIds: {},
    explicit: false,
  };
}

function audiusTrack(providerMetadata: Record<string, unknown> = {}): CanonicalTrack {
  return {
    ...track(),
    id: 'audius:1',
    providerIds: { audius: '1', audiusPublicId: 'public-1' },
    providerMetadata,
  };
}

function jamendoHit(license?: string) {
  return {
    audio: 'https://jamendo.test/daylight.mp3',
    name: 'Daylight',
    artist_name: 'Ariana Grande',
    duration: 210,
    ...(license ? { license_ccurl: license } : {}),
  };
}

function fmaHit(license?: string) {
  return {
    track_file: 'https://fma.test/daylight.mp3',
    title: 'Daylight',
    artist_name: 'Ariana Grande',
    duration: 210,
    ...(license ? { license_url: license } : {}),
  };
}

describe('provider download permission', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('Jamendo: missing license metadata is unknown, never granted', async () => {
    fetchMock.mockResolvedValueOnce({ results: [jamendoHit()] } as never);
    const source = await findJamendoSource(track(), 'client');
    expect(source?.permission.state).toBe('unknown');
  });

  it('Jamendo: restricted license stays restricted', async () => {
    fetchMock.mockResolvedValueOnce({
      results: [jamendoHit('https://creativecommons.org/licenses/by-nd/4.0/')],
    } as never);
    const source = await findJamendoSource(track(), 'client');
    expect(source?.permission.state).toBe('verified_restricted');
  });

  it('Jamendo: a permissive license is permitted with attribution', async () => {
    fetchMock.mockResolvedValueOnce({
      results: [jamendoHit('https://creativecommons.org/licenses/by/4.0/')],
    } as never);
    const source = await findJamendoSource(track(), 'client');
    expect(source?.permission.state).toBe('verified_permitted');
    expect(source?.permission.attribution).toContain('Attribution');
  });

  it('Jamendo: an unknown license URL is unknown', async () => {
    fetchMock.mockResolvedValueOnce({
      results: [jamendoHit('https://example.test/mystery')],
    } as never);
    expect((await findJamendoSource(track(), 'client'))?.permission.state).toBe('unknown');
  });

  it('FMA: missing license metadata is unknown', async () => {
    fetchMock.mockResolvedValueOnce({ dataset: [fmaHit()] } as never);
    expect((await findFmaSource(track(), 'key'))?.permission.state).toBe('unknown');
  });

  it('FMA: a valid license is permitted', async () => {
    fetchMock.mockResolvedValueOnce({
      dataset: [fmaHit('https://creativecommons.org/licenses/by-sa/4.0/')],
    } as never);
    expect((await findFmaSource(track(), 'key'))?.permission.state).toBe('verified_permitted');
  });

  it('Audius: a stream URL alone is not download authorization', async () => {
    const source = await findAudiusSource(audiusTrack({ audiusStreamable: true }));
    expect(source).not.toBeNull();
    expect(source?.permission.state).toBe('unknown');
  });

  it('Audius: an explicit artist-enabled download is permitted', async () => {
    const source = await findAudiusSource(
      audiusTrack({ audiusStreamable: true, audiusDownloadable: true })
    );
    expect(source?.permission.state).toBe('verified_permitted');
  });

  it('Audius: a restrictive license overrides the downloadable flag', async () => {
    const source = await findAudiusSource(
      audiusTrack({
        audiusDownloadable: true,
        audiusLicense: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
      })
    );
    expect(source?.permission.state).toBe('verified_restricted');
  });
});
