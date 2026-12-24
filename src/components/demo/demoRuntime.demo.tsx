import { lazy, type ComponentType } from 'react';
import { DemoControls } from './DemoControls';
import { DemoLoginForm } from '@/dashboard/components/DemoLoginForm';

/**
 * Demo-mode runtime bindings.
 * Resolved via Vite build-time alias `@/demo/runtime` ONLY when `--mode demo`
 * is active. Never imported by production or development API builds.
 */
export const isDemoRuntime = true;
export { DemoControls };
export const DemoHubPage: ComponentType = lazy(() => import('@/pages/DemoHubPage'));
export const DemoLogin: ComponentType<{ onSignedIn: () => void }> | null = DemoLoginForm;
