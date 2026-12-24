import { lazy, type ComponentType } from 'react';

/**
 * Production / Development API runtime bindings.
 * Resolved via Vite build-time alias `@/demo/runtime` for all non-demo builds.
 * Deliberately imports ZERO demo modules, mock services, or fictional seed data.
 */
export const isDemoRuntime = false;

export function DemoControls() {
  return null;
}

export const DemoHubPage: ComponentType = lazy(() => import('@/pages/NotFoundPage'));
export const DemoLogin: ComponentType<{ onSignedIn: () => void }> | null = null;
