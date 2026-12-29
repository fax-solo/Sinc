/** What Sinc may tell the user, in the app and on the phone. */
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { toast } from '../components/Overlays';
import { SettingsGroup, SettingsPage, SettingsRow, ToggleRow } from '../components/Settings';
import { useNotificationsEnabled } from '../../hooks/useNotificationsEnabled';
import { usePreferencesStore } from '../../features/preferences/preferencesStore';
import {
  selectUnreadCount,
  useNotificationStore,
} from '../../features/notifications/notificationStore';
import { sincNotifications } from '../../services/notifications';
import type { RootStackParamList } from '../../app/navigation/types';

export function NotificationSettingsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const enabled = useNotificationsEnabled();
  const wanted = usePreferencesStore((state) => state.notifications);
  const setWanted = usePreferencesStore((state) => state.setNotificationPreference);
  const unread = useNotificationStore(selectUnreadCount);

  return (
    <SettingsPage title="Notifications" onBack={() => navigation.goBack()}>
      {enabled ? null : (
        <SettingsGroup note="Until then you only see news inside Sinc.">
          <SettingsRow
            icon="notifications-off-outline"
            title="Turn on notifications"
            detail="Your phone is blocking them for Sinc"
            tone="accent"
            onPress={() => {
              void sincNotifications
                .openSettings()
                .catch(() => toast('Could not open the phone settings', 'error'));
            }}
          />
        </SettingsGroup>
      )}

      <SettingsGroup
        title="Tell me about"
        order={1}
        note="While songs download, Android always shows one card."
      >
        <ToggleRow
          icon="cloud-download-outline"
          title="New versions"
          detail="Checked once a day, also when Sinc is closed"
          value={wanted.updates}
          onChange={(on) => setWanted('updates', on)}
        />
        <ToggleRow
          icon="download-outline"
          title="Downloads"
          detail="When your songs are done, or could not be downloaded"
          value={wanted.downloads}
          onChange={(on) => setWanted('downloads', on)}
        />
        <ToggleRow
          icon="musical-notes-outline"
          title="Imported playlists"
          detail="When a Spotify playlist is saved to your library"
          value={wanted.imports}
          onChange={(on) => setWanted('imports', on)}
        />
      </SettingsGroup>

      <SettingsGroup order={2}>
        <SettingsRow
          icon="time-outline"
          title="Recent notifications"
          value={unread > 0 ? `${unread} new` : undefined}
          onPress={() => navigation.navigate('Notifications')}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}
