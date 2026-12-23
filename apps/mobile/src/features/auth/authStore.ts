import { create } from 'zustand';
import type { CanonicalUser } from '@sinc/shared';
import { useProfileStore } from '../profile/profileStore';

export type AuthStatus = 'loading' | 'signedIn' | 'signedOut';

/**
 * Local-only account fields. Sinc's local build has no backend session: the
 * app boots into a single, always-present on-device profile. The identity
 * fields (username, display name) are deliberately NOT duplicated here; they
 * are projected from `profileStore`, the single authoritative profile source.
 */
const LOCAL_ACCOUNT: Omit<CanonicalUser, 'username' | 'displayName'> = {
  id: 'local',
  email: 'local@sinc.local',
  role: 'user',
  status: 'active',
  createdAt: new Date(0).toISOString(),
  settings: {
    theme: 'dark',
    playbackQuality: 'high',
    downloadQuality: 'high',
    downloadOverWifiOnly: true,
    autoDownloadFavorites: false,
    autoplay: true,
    shuffleDefault: false,
    repeatDefault: 'off',
    notifications: { downloads: true, recommendations: true, account: true },
    biometricLock: false,
    analyticsEnabled: false,
  },
};

/** Current local identity, projected from the profile store. */
export function getLocalUser(): CanonicalUser {
  const profile = useProfileStore.getState();
  return {
    ...LOCAL_ACCOUNT,
    username: profile.username,
    displayName: profile.displayName || undefined,
  };
}

interface AuthState {
  user: CanonicalUser;
  accessToken: string | null;
  refreshToken: string | null;
  status: AuthStatus;
  initialize: () => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<string | null>;
}

export const useAuthStore = create<AuthState>(() => ({
  user: getLocalUser(),
  accessToken: null,
  refreshToken: null,
  status: 'signedIn',

  initialize: async () => {
    // Nothing to restore from a server: re-project the local profile so a
    // restored backup or a profile edit is reflected in the auth identity.
    useAuthStore.setState({ user: getLocalUser(), status: 'signedIn' });
  },

  signOut: async () => {
    // Nothing to sign out of. The local library belongs to the device, so a
    // sign-out must never reset or erase the profile.
  },

  refresh: async () => null,
}));

// Keep the projected auth identity in lockstep with the authoritative profile.
useProfileStore.subscribe((state, previous) => {
  if (state.username === previous.username && state.displayName === previous.displayName) {
    return;
  }
  const auth = useAuthStore.getState();
  if (auth.user.id !== 'local') return;
  useAuthStore.setState({
    user: {
      ...auth.user,
      username: state.username,
      displayName: state.displayName || undefined,
    },
  });
});
