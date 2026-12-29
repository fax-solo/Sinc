import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { sincNotifications } from '../services/notifications';

/** Whether the phone lets Sinc show notifications; looked up anew on every return. */
export function useNotificationsEnabled(): boolean {
  const [enabled, setEnabled] = useState(true);
  const look = useCallback(() => {
    void sincNotifications
      .enabled()
      .then(setEnabled)
      .catch(() => undefined);
  }, []);
  useFocusEffect(look);
  useEffect(() => {
    // Back from the phone's settings the page never lost its focus.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') look();
    });
    return () => subscription.remove();
  }, [look]);
  return enabled;
}
