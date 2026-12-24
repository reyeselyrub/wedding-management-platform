import type { ReactNode } from 'react';
import { ErrorState, LoadingState } from '@/components/ui/States';
import type { AsyncState } from '@/hooks/useAsync';

/** Standard loading / error wrapper for dashboard pages. Shows stale data while refreshing. */
export function AsyncBoundary<T>({ state, reload, children, label }: { state: AsyncState<T>; reload: () => void; children: (data: T) => ReactNode; label?: string }) {
  if (state.data !== undefined) return <>{children(state.data)}</>;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />;
  return <LoadingState label={label ?? 'Loading…'} />;
}
