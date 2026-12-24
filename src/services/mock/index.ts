import type { Services } from '../contracts';
import { mockAuthService } from './mockAuthService';
import { mockDashboardService } from './mockDashboardService';
import { mockEmailService } from './mockEmailService';
import { mockGuestService } from './mockGuestService';
import { mockInvitationService } from './mockInvitationService';
import { mockMealService } from './mockMealService';
import { mockRsvpService } from './mockRsvpService';
import { mockSeatingService } from './mockSeatingService';
import { mockWeddingService } from './mockWeddingService';

/**
 * Demo-only service composition.
 * Resolved via Vite build-time alias `@/services/runtime` ONLY when building
 * or serving in explicit `demo` mode (`--mode demo`).
 */
export const services: Services = {
  weddingService: mockWeddingService,
  invitationService: mockInvitationService,
  rsvpService: mockRsvpService,
  guestService: mockGuestService,
  mealService: mockMealService,
  dashboardService: mockDashboardService,
  seatingService: mockSeatingService,
  emailService: mockEmailService,
  authService: mockAuthService,
};
