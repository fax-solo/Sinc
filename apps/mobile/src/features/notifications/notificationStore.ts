import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export type NotificationKind = 'update' | 'download' | 'import' | 'system';

export type NotificationAction =
  | { type: 'updates' }
  | { type: 'downloads' }
  | { type: 'playlist'; playlistId: string }
  | { type: 'player' }
  | { type: 'library' };

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  createdAt: number;
  read: boolean;
  action?: NotificationAction;
}

interface NotificationState {
  notifications: AppNotification[];
  /** The release that got its entry, so that deleting it is final. */
  updateShown: string | null;
  /** News about something already listed replaces it, on top and unread. */
  add: (notification: Omit<AppNotification, 'createdAt' | 'read'> & { createdAt?: number }) => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  remove: (id: string) => void;
  clear: () => void;
}

const MAX_NOTIFICATIONS = 50;

export const useNotificationStore = create<NotificationState>()(
  persist(
    (set, get) => ({
      notifications: [],
      updateShown: null,

      add: (input) => {
        const notification: AppNotification = {
          ...input,
          createdAt: input.createdAt ?? Date.now(),
          read: false,
        };
        set({
          notifications: [
            notification,
            ...get().notifications.filter((item) => item.id !== input.id),
          ].slice(0, MAX_NOTIFICATIONS),
        });
      },

      markRead: (id) =>
        set({
          notifications: get().notifications.map((item) =>
            item.id === id ? { ...item, read: true } : item
          ),
        }),

      markAllRead: () =>
        set({
          notifications: get().notifications.map((item) =>
            item.read ? item : { ...item, read: true }
          ),
        }),

      remove: (id) => set({ notifications: get().notifications.filter((item) => item.id !== id) }),

      clear: () => set({ notifications: [] }),
    }),
    {
      name: STORAGE_KEYS.NOTIFICATIONS,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      version: 1,
      partialize: ({ notifications, updateShown }) => ({ notifications, updateShown }),
    }
  )
);

export function selectUnreadCount(state: NotificationState): number {
  return state.notifications.reduce((count, item) => (item.read ? count : count + 1), 0);
}
