import { useState, type ComponentProps } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { PageHeader, Screen } from '../components/Screen';
import { Text } from '../components/Text';
import { GlassButton } from '../components/Buttons';
import { Springy } from '../components/Motion';
import { ConfirmDialog, toast } from '../components/Overlays';
import { EmptyState } from '../components/State';
import { colors, spacing } from '../theme';
import {
  useNotificationStore,
  selectUnreadCount,
  type AppNotification,
} from '../../features/notifications/notificationStore';
import { useLibraryStore } from '../../services/library/libraryStore';
import type { RootStackParamList } from '../../app/navigation/types';

const iconFor = (kind: AppNotification['kind']): ComponentProps<typeof Ionicons>['name'] =>
  kind === 'update'
    ? 'cloud-download-outline'
    : kind === 'download'
      ? 'download-outline'
      : kind === 'import'
        ? 'musical-notes-outline'
        : 'notifications-outline';

function relativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function NotificationsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const notifications = useNotificationStore((state) => state.notifications);
  const unread = useNotificationStore(selectUnreadCount);
  const markRead = useNotificationStore((state) => state.markRead);
  const markAllRead = useNotificationStore((state) => state.markAllRead);
  const remove = useNotificationStore((state) => state.remove);
  const clear = useNotificationStore((state) => state.clear);
  const playlists = useLibraryStore((state) => state.playlists);
  const [clearOpen, setClearOpen] = useState(false);

  const open = (notification: AppNotification) => {
    markRead(notification.id);
    const action = notification.action;
    if (!action) return;
    if (action.type === 'updates') navigation.navigate('About');
    else if (action.type === 'downloads') navigation.navigate('Downloads');
    else if (action.type === 'player') navigation.navigate('Player');
    else if (action.type === 'library') navigation.navigate('Main', { screen: 'Library' });
    else if (action.type === 'playlist') {
      if (playlists.some((playlist) => playlist.id === action.playlistId)) {
        navigation.navigate('LocalPlaylist', { id: action.playlistId });
      } else {
        toast('That playlist no longer exists', 'default');
      }
    }
  };

  return (
    <Screen padded={false} light>
      <FlatList
        data={notifications}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingBottom: spacing.xxl + insets.bottom,
        }}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <View>
            <PageHeader
              title="Notifications"
              subtitle={unread > 0 ? `${unread} unread` : 'You’re all caught up'}
              onBack={() => navigation.goBack()}
              right={
                <>
                  {unread > 0 ? (
                    <GlassButton
                      icon="checkmark-done"
                      label="Mark all as read"
                      onPress={markAllRead}
                    />
                  ) : null}
                  {notifications.length > 0 ? (
                    <GlassButton
                      icon="trash-outline"
                      label="Clear notifications"
                      onPress={() => setClearOpen(true)}
                    />
                  ) : null}
                  <GlassButton
                    icon="options-outline"
                    label="Notification settings"
                    onPress={() => navigation.navigate('NotificationSettings')}
                  />
                </>
              }
            />
          </View>
        }
        ListEmptyComponent={
          <EmptyState
            icon="notifications-off-outline"
            title="No notifications"
            message="Download results, new releases and imports will show up here."
            actionLabel="Back to Home"
            onAction={() => navigation.navigate('Main', { screen: 'Home' })}
          />
        }
        renderItem={({ item }) => (
          <Springy
            onPress={() => open(item)}
            label={`${item.title}. ${item.body}${item.read ? '' : '. Unread'}`}
            give={0.98}
            outerStyle={{ marginBottom: spacing.xs }}
            style={{
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: spacing.sm,
              padding: spacing.md,
              borderRadius: 22,
              backgroundColor: item.read ? colors.glass : colors.accentSoft,
            }}
          >
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: item.read ? colors.glassStrong : 'rgba(30,215,96,0.22)',
              }}
            >
              <Ionicons
                name={iconFor(item.kind)}
                size={19}
                color={item.read ? colors.textSecondary : colors.accent}
              />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                <Text variant="bodyStrong" numberOfLines={1} style={{ flex: 1 }}>
                  {item.title}
                </Text>
                {!item.read ? (
                  <View
                    style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }}
                  />
                ) : null}
              </View>
              <Text variant="small" style={{ lineHeight: 18 }}>
                {item.body}
              </Text>
              <Text variant="caption" style={{ marginTop: 1 }}>
                {relativeTime(item.createdAt)}
              </Text>
            </View>
            <Pressable
              onPress={(event) => {
                event.stopPropagation();
                remove(item.id);
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Remove notification: ${item.title}`}
              style={({ pressed }) => ({
                width: 28,
                height: 32,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.5 : 1,
              })}
            >
              <Ionicons name="close" size={17} color={colors.textMuted} />
            </Pressable>
          </Springy>
        )}
      />

      <ConfirmDialog
        visible={clearOpen}
        title="Clear all notifications?"
        message="This removes the notification history from this device. Download and library items are not affected."
        confirmLabel="Clear all"
        destructive
        onCancel={() => setClearOpen(false)}
        onConfirm={() => {
          clear();
          setClearOpen(false);
        }}
      />
    </Screen>
  );
}
