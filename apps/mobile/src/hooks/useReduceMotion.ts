/**
 * Reduced-motion support (M7.2). Respects the OS "reduce motion" setting so
 * looping/decorative animations are suppressed for vestibular-sensitive
 * users. Components that animate should call this and skip loops when true.
 *
 * Every springy button asks, so all of them share one OS subscription.
 */
import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useProfileStore } from '../features/profile/profileStore';

let reduced = false;
let subscription: { remove: () => void } | null = null;
const listeners = new Set<() => void>();

function publish(enabled: boolean) {
  if (reduced === enabled) return;
  reduced = enabled;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!subscription) {
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(publish)
      .catch(() => undefined);
    subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', publish);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    subscription?.remove();
    subscription = null;
  };
}

/** The phone's own setting. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => reduced,
    () => false
  );
}

/** True when either the phone or Sinc's Appearance screen asks for less motion. */
export function useCalmMotion(): boolean {
  const system = useReduceMotion();
  const profile = useProfileStore((state) => state.reduceMotion);
  return system || profile;
}
