import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '../ui/components/Overlays';
import { hasFailed, settledWithin } from '../utils/settledWithin';

/** A slow connection keeps loading quietly after this. */
const MAX_SPINNER_MS = 8_000;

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
    const work = reload();
    // A page that looks the same after a pull says nothing about why.
    void hasFailed(work).then((failed) => {
      if (failed && mounted.current) toast('Could not refresh. Check your connection.', 'error');
    });
    void settledWithin(work, MAX_SPINNER_MS).then(() => {
      running.current = false;
      if (mounted.current) setRefreshing(false);
    });
  }, [reload]);

  return { refreshing, onRefresh };
}
