/**
 * Demo-mode controls (presenter tools). Imported only by components under
 * `components/demo`, which are rendered only when `appConfig.demoMode` is true.
 */
export { resetDemoDatabase, subscribeDb } from './mock/db';
export { clearDemoSession } from './mock/session';
export { demoSettings, type DemoSettings } from './mock/demoSettings';
export { demoPersonas } from '@/data/demo/buildSeed';
export { demoErrorTokens } from '@/data/demo/households.seed';
