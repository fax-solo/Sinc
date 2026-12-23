/**
 * Whether the app is currently in the foreground. Tickers and animation loops
 * use this to stop scheduling work while the app is not visible - Android may
 * keep the JS context alive in the background, but nothing there needs 60/120
 * frame updates.
 */
import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

/** At launch `currentState` can still be null/unknown: only a real background counts. */
function isActive(state: AppStateStatus | null | undefined): boolean {
  return state !== 'background' && state !== 'inactive';
}

export function useAppActive(): boolean {
  const [active, setActive] = useState(() => isActive(AppState.currentState));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setActive(isActive(state));
    });
    return () => subscription.remove();
  }, []);
  return active;
}
