/**
 * Explicit download-permission model.
 *
 * A provider being publicly readable, a stream URL existing, or a missing
 * license field is NOT download authorization. Every source must carry an
 * explicit permission state, and only `verified_permitted` may enter the
 * download pipeline.
 *
 * The state is evaluated from real license metadata when a provider exposes
 * it. Unknown stays unknown (never optimistically permitted), and restrictive
 * licenses are reported as such instead of being silently accepted.
 */

export type DownloadPermissionState =
  'verified_permitted' | 'verified_restricted' | 'unknown' | 'not_permitted';

export interface DownloadPermission {
  state: DownloadPermissionState;
  /** Why this state was reached (license URL, absent metadata, restriction). */
  reason?: string;
  /** License identifier/URL when one was actually declared. */
  license?: string;
  /** Attribution obligation that must be honored when permission is granted. */
  attribution?: string;
}

export const UNKNOWN_PERMISSION: DownloadPermission = Object.freeze({
  state: 'unknown',
  reason: 'no license metadata',
});

/** The single gate: nothing else may be treated as permission. */
export function permissionAllowsDownload(
  permission: DownloadPermission | null | undefined
): boolean {
  return permission?.state === 'verified_permitted';
}

function attributionFor(license: string): string {
  return `Attribution required by ${license}`;
}

/**
 * Maps a declared license URL to a permission state.
 *
 * - public-domain dedications and CC BY / BY-SA permit the download;
 * - CC NC / ND variants restrict reuse and are NOT treated as permitted;
 * - an all-rights-reserved/copyright notice is an explicit denial;
 * - anything else (including no URL) is unknown.
 */
export function permissionFromLicenseUrl(
  url: string | null | undefined,
  opts?: { provider?: string }
): DownloadPermission {
  const raw = (url ?? '').trim();
  const provider = opts?.provider?.trim();
  if (!raw) {
    return {
      state: 'unknown',
      reason: provider
        ? `${provider} did not declare a license for this recording`
        : 'no license metadata',
    };
  }
  const lower = raw.toLowerCase();

  if (/creativecommons\.org\/(publicdomain|zero|mark)/.test(lower)) {
    return {
      state: 'verified_permitted',
      reason: 'public-domain dedication',
      license: raw,
    };
  }
  if (
    /creativecommons\.org\/licenses\/by(\/|$)/.test(lower) ||
    /creativecommons\.org\/licenses\/by-sa(\/|$)/.test(lower)
  ) {
    return {
      state: 'verified_permitted',
      reason: 'Creative Commons license permits this download',
      license: raw,
      attribution: attributionFor(raw),
    };
  }
  if (/creativecommons\.org\/licenses\/(by-nc|by-nd|by-nc-sa|by-nc-nd)(\/|$)/.test(lower)) {
    return {
      state: 'verified_restricted',
      reason: 'license restricts commercial use or derivative works',
      license: raw,
      attribution: attributionFor(raw),
    };
  }
  if (/all.?rights.?reserved|copyright|dmca/.test(lower)) {
    return {
      state: 'not_permitted',
      reason: 'rights are reserved by the copyright owner',
      license: raw,
    };
  }
  return {
    state: 'unknown',
    reason: `unrecognized license ${raw}`,
    license: raw,
  };
}

/**
 * Permission carried by a canonical track's provider metadata.
 *
 * Audius exposes an explicit artist-controlled download flag; a declared
 * license is still authoritative when it is restrictive. Other providers must
 * expose a license through `downloadLicense` (e.g. a CC URL) to be permitted.
 * An absent declaration is unknown, never granted.
 */
export function permissionFromTrackMetadata(track: {
  providerMetadata?: Record<string, unknown>;
}): DownloadPermission {
  const meta = track.providerMetadata ?? {};
  const declaredLicense = [meta.downloadLicense, meta.audiusLicense].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0
  );
  const audiusDownloadable = meta.audiusDownloadable === true;
  if (declaredLicense) {
    const fromLicense = permissionFromLicenseUrl(declaredLicense, {
      provider: typeof meta.audiusLicense === 'string' ? 'Audius' : undefined,
    });
    if (fromLicense.state === 'unknown' && audiusDownloadable) {
      return {
        state: 'verified_permitted',
        reason: 'artist enabled downloads on Audius',
        license: declaredLicense,
      };
    }
    return fromLicense;
  }
  if (audiusDownloadable) {
    return { state: 'verified_permitted', reason: 'artist enabled downloads on Audius' };
  }
  return {
    state: 'unknown',
    reason: 'the provider does not declare download permission for this recording',
  };
}

/** Orders states from most to least favorable for reporting a combined miss. */
function severity(state: DownloadPermissionState): number {
  switch (state) {
    case 'verified_permitted':
      return 0;
    case 'unknown':
      return 1;
    case 'verified_restricted':
      return 2;
    case 'not_permitted':
      return 3;
  }
}

/** The most informative (most restrictive) state among several sources. */
export function strongestPermission(
  permissions: readonly DownloadPermission[]
): DownloadPermission {
  let best: DownloadPermission = UNKNOWN_PERMISSION;
  for (const permission of permissions) {
    if (severity(permission.state) >= severity(best.state)) best = permission;
  }
  return best;
}

/**
 * A source exists but its download rights are not established. Permanent:
 * retrying the same recording cannot change the license answer.
 */
export class DownloadPermissionError extends Error {
  readonly code: 'DOWNLOAD_PERMISSION_UNKNOWN' | 'DOWNLOAD_NOT_PERMITTED';
  readonly permission: DownloadPermission;

  constructor(permission: DownloadPermission) {
    const permitted = permission.state === 'verified_permitted';
    const detail = permission.reason ?? permission.license ?? 'no download permission';
    super(
      permitted
        ? detail
        : permission.state === 'not_permitted' || permission.state === 'verified_restricted'
          ? `Downloading this recording is not permitted (${detail}).`
          : `Could not establish permission to download this recording (${detail}).`
    );
    this.name = 'DownloadPermissionError';
    this.permission = permission;
    this.code =
      permission.state === 'not_permitted' || permission.state === 'verified_restricted'
        ? 'DOWNLOAD_NOT_PERMITTED'
        : 'DOWNLOAD_PERMISSION_UNKNOWN';
  }
}

/** Short, user-safe label for a permission state. */
export function describePermission(permission: DownloadPermission | null | undefined): string {
  switch (permission?.state) {
    case 'verified_permitted':
      return 'download permitted';
    case 'verified_restricted':
      return 'download restricted by license';
    case 'not_permitted':
      return 'download not permitted';
    default:
      return 'download permission unknown';
  }
}
