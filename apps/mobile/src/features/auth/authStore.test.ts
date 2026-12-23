import { beforeEach, describe, expect, it } from 'vitest';
import { useAuthStore } from './authStore';
import { useProfileStore } from '../profile/profileStore';

beforeEach(() => {
  useProfileStore.getState().resetProfile();
  useAuthStore.setState({
    user: useAuthStore.getState().user,
    accessToken: null,
    refreshToken: null,
    status: 'signedIn',
  });
});

describe('authStore (local identity)', () => {
  it('boots straight into a signed-in local profile with no invented username', () => {
    const state = useAuthStore.getState();
    expect(state.status).toBe('signedIn');
    expect(state.user?.id).toBe('local');
    expect(state.user?.username).toBe('');
    expect(state.user?.role).toBe('user');
    expect(state.accessToken).toBeNull();
    expect(state.refreshToken).toBeNull();
  });

  it('projects the authoritative profile identity', () => {
    useProfileStore.getState().updateProfile({ username: 'fax_solo', displayName: 'FAX solo' });
    const state = useAuthStore.getState();
    expect(state.user.username).toBe('fax_solo');
    expect(state.user.displayName).toBe('FAX solo');
  });

  it('initialize is a no-op and leaves the local profile intact', async () => {
    await useAuthStore.getState().initialize();
    const state = useAuthStore.getState();
    expect(state.status).toBe('signedIn');
    expect(state.user?.id).toBe('local');
  });

  it('signOut keeps the local profile (no server session to clear)', async () => {
    useProfileStore.getState().updateProfile({ username: 'kept_name' });
    await useAuthStore.getState().signOut();
    const state = useAuthStore.getState();
    expect(state.status).toBe('signedIn');
    expect(state.user?.id).toBe('local');
    expect(state.user?.username).toBe('kept_name');
    expect(useProfileStore.getState().username).toBe('kept_name');
  });

  it('refresh always resolves null (no tokens to rotate)', async () => {
    expect(await useAuthStore.getState().refresh()).toBeNull();
  });
});
