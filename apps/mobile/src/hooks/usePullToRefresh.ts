import { useCallback, useEffect, useRef, useState } from 'react';
import { settledWithin } from '../utils/settledWithin';

/** A slow connection keeps loading quietly after this. */
const MAX_SPINNER_MS = 12_000;

/**
 * The spinner belongs to the listener's own pull. Pages also reload by
 * themselves, right after the app opens for one, and that must stay invisible.
 */
export function usePullToRefresh(reload: () => Promise<unknown>): {
  refreshing: boolean;
  onRefresh: () => void;
} {
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  const running = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const onRefresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    void settledWithin(reload(), MAX_SPINNER_MS).then(() => {
      running.current = false;
      if (mounted.current) setRefreshing(false);
    });
  }, [reload]);

  return { refreshing, onRefresh };
}
