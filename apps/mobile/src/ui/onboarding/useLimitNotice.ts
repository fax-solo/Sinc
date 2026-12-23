import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Transient inline message for "selection limit reached" feedback. One timer,
 * cleared on unmount, so a card tap can never leak a timeout.
 */
export function useLimitNotice(durationMs = 1800): {
  notice: string | null;
  flash: (message: string) => void;
} {
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback(
    (message: string) => {
      setNotice(message);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setNotice(null), durationMs);
    },
    [durationMs]
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  return { notice, flash };
}
