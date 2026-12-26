/**
 * The player store for a page, followed only while that page can be seen.
 *
 * Tabs and the pages under the Player stay mounted. Starting a song changes
 * the player several times, and every one of them used to redraw all of those
 * hidden pages while the listener waited. A page catches up when it returns.
 */
import { useSyncExternalStore } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { usePlayerStore } from '../services/player/playerStore';

type PlayerSnapshot = ReturnType<typeof usePlayerStore.getState>;

const ignore = () => () => undefined;

export function useVisiblePlayer<T>(selector: (state: PlayerSnapshot) => T): T {
  const visible = useIsFocused();
  const read = () => selector(usePlayerStore.getState());
  return useSyncExternalStore(visible ? usePlayerStore.subscribe : ignore, read, read);
}
