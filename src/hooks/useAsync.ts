import { useCallback, useEffect, useRef, useState } from 'react';

export type AsyncState<T> =
  | { status: 'loading'; data?: T; error?: undefined }
  | { status: 'success'; data: T; error?: undefined }
  | { status: 'error'; data?: T; error: unknown };

/**
 * Load data from a service with explicit loading / success / error states.
 * `reload()` keeps showing the previous data while refreshing.
 */
export function useAsync<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<AsyncState<T>>({ status: 'loading' });
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const requestId = useRef(0);

  const run = useCallback(async () => {
    const id = ++requestId.current;
    setState((s) => ({ status: 'loading', data: s.data }));
    try {
      const data = await loaderRef.current();
      if (id === requestId.current) setState({ status: 'success', data });
    } catch (error) {
      if (id === requestId.current) setState((s) => ({ status: 'error', error, data: s.data }));
    }
  }, []);

  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ...state, reload: run, setData: (data: T) => setState({ status: 'success', data }) };
}
