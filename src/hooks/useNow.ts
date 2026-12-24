import { useEffect, useState } from 'react';
import { clock } from '@/utils/clock';

/** Current time from the app clock (respects demo time-travel), re-rendering every `intervalMs`. */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    const tick = () => setNow(clock.now());
    const id = window.setInterval(tick, intervalMs);
    const unsubscribe = clock.subscribe(tick);
    return () => {
      window.clearInterval(id);
      unsubscribe();
    };
  }, [intervalMs]);
  return now;
}
