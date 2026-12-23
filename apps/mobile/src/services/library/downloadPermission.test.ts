import { describe, expect, it } from 'vitest';
import {
  DownloadPermissionError,
  describePermission,
  permissionAllowsDownload,
  permissionFromLicenseUrl,
  permissionFromTrackMetadata,
  strongestPermission,
  type DownloadPermission,
} from './downloadPermission';

function trackWith(providerMetadata: Record<string, unknown>) {
  return { providerMetadata };
}

describe('permissionFromLicenseUrl', () => {
  it('never grants permission when the license metadata is missing', () => {
    for (const value of [undefined, null, '', '   ']) {
      const permission = permissionFromLicenseUrl(value, { provider: 'Jamendo' });
      expect(permission.state).toBe('unknown');
      expect(permissionAllowsDownload(permission)).toBe(false);
    }
  });

  it('accepts public-domain dedications without attribution', () => {
    for (const url of [
      'https://creativecommons.org/publicdomain/zero/1.0/',
      'http://creativecommons.org/publicdomain/mark/1.0/',
      'https://creativecommons.org/publicdomain/1.0/',
    ]) {
      const permission = permissionFromLicenseUrl(url);
      expect(permission.state).toBe('verified_permitted');
      expect(permission.attribution).toBeUndefined();
    }
  });

  it('accepts CC BY and BY-SA and records the attribution obligation', () => {
    for (const url of [
      'https://creativecommons.org/licenses/by/4.0/',
      'http://creativecommons.org/licenses/by-sa/3.0/',
    ]) {
      const permission = permissionFromLicenseUrl(url);
      expect(permission.state).toBe('verified_permitted');
      expect(permission.attribution).toContain('Attribution');
    }
  });

  it('marks ND/NC licenses as restricted instead of permitted', () => {
    for (const url of [
      'https://creativecommons.org/licenses/by-nc/4.0/',
      'https://creativecommons.org/licenses/by-nd/4.0/',
      'https://creativecommons.org/licenses/by-nc-sa/4.0/',
      'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    ]) {
      const permission = permissionFromLicenseUrl(url);
      expect(permission.state).toBe('verified_restricted');
      expect(permissionAllowsDownload(permission)).toBe(false);
    }
  });

  it('reports an explicit all-rights-reserved notice as not permitted', () => {
    expect(permissionFromLicenseUrl('https://example.test/all-rights-reserved').state).toBe(
      'not_permitted'
    );
    expect(permissionFromLicenseUrl('https://example.test/copyright-notice').state).toBe(
      'not_permitted'
    );
  });

  it('keeps an unrecognized license URL unknown, never permitted', () => {
    const permission = permissionFromLicenseUrl('https://example.test/weird-terms');
    expect(permission.state).toBe('unknown');
    expect(permission.license).toBe('https://example.test/weird-terms');
    expect(permissionAllowsDownload(permission)).toBe(false);
  });
});

describe('permissionFromTrackMetadata', () => {
  it('accepts an explicit artist-enabled Audius download', () => {
    const permission = permissionFromTrackMetadata(
      trackWith({ audiusDownloadable: true, audiusStreamable: true })
    );
    expect(permission.state).toBe('verified_permitted');
  });

  it('does not treat streaming availability as download permission', () => {
    const permission = permissionFromTrackMetadata(
      trackWith({ audiusStreamable: true, audiusDownloadable: false })
    );
    expect(permission.state).toBe('unknown');
    expect(permissionAllowsDownload(permission)).toBe(false);
  });

  it('lets a restrictive declared license override a downloadable flag', () => {
    const permission = permissionFromTrackMetadata(
      trackWith({
        audiusDownloadable: true,
        audiusLicense: 'https://creativecommons.org/licenses/by-nd/4.0/',
      })
    );
    expect(permission.state).toBe('verified_restricted');
  });

  it('accepts a declared permissive license', () => {
    const permission = permissionFromTrackMetadata(
      trackWith({ downloadLicense: 'https://creativecommons.org/licenses/by/4.0/' })
    );
    expect(permission.state).toBe('verified_permitted');
  });

  it('stays unknown for an arbitrary engine track with no license metadata', () => {
    const permission = permissionFromTrackMetadata(trackWith({}));
    expect(permission.state).toBe('unknown');
    expect(describePermission(permission)).toBe('download permission unknown');
  });
});

describe('strongestPermission', () => {
  it('reports the most restrictive state', () => {
    const permitted: DownloadPermission = { state: 'verified_permitted' };
    const unknown: DownloadPermission = { state: 'unknown' };
    const restricted: DownloadPermission = { state: 'verified_restricted' };
    const denied: DownloadPermission = { state: 'not_permitted' };
    expect(strongestPermission([permitted, unknown]).state).toBe('unknown');
    expect(strongestPermission([unknown, restricted]).state).toBe('verified_restricted');
    expect(strongestPermission([restricted, denied, permitted]).state).toBe('not_permitted');
  });
});

describe('DownloadPermissionError', () => {
  it('uses a permanent code for unknown and for denied permission', () => {
    const unknown = new DownloadPermissionError({ state: 'unknown', reason: 'no license' });
    expect(unknown.code).toBe('DOWNLOAD_PERMISSION_UNKNOWN');
    expect(unknown.message).toContain('Could not establish permission');

    const denied = new DownloadPermissionError({ state: 'not_permitted' });
    expect(denied.code).toBe('DOWNLOAD_NOT_PERMITTED');

    const restricted = new DownloadPermissionError({ state: 'verified_restricted' });
    expect(restricted.code).toBe('DOWNLOAD_NOT_PERMITTED');
  });
});
