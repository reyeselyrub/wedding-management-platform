/**
 * SERVICE REGISTRY — the only place that exposes the active service layer.
 *
 * UI code imports services from here and never from `./mock` or `./api` directly.
 * `@/services/runtime` is resolved at build time by `vite.config.ts`:
 *   - `--mode demo`        → `./mock/index.ts` (in-browser portfolio demo)
 *   - `development` / prod → `./api/index.ts`  (HTTP API, zero mock imports)
 */
import { services } from '@/services/runtime';

export const {
  weddingService,
  invitationService,
  rsvpService,
  guestService,
  mealService,
  dashboardService,
  seatingService,
  emailService,
  authService,
} = services;

export type * from './contracts';
export { ServiceError, isServiceError, errorMessage } from './errors';
