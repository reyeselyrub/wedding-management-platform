import { useSyncExternalStore } from 'react';

/** Subscribe to one of the small module-level stores (clock, demo settings, mock db). */
export function useStore<T>(subscribe: (cb: () => void) => () => unknown, getSnapshot: () => T) {
  return useSyncExternalStore(
    (cb) => {
      const unsub = subscribe(cb);
      return () => void unsub();
    },
    getSnapshot,
    getSnapshot,
  );
}
