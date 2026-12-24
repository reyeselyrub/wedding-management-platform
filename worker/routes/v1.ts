import { Hono } from 'hono';
import { requireAal2, requireAuthenticated, requirePermission } from '../auth/authorization';
import {
  createAcceptExistingInvitationHandler,
  createActivateAccountHandler,
  createInspectInvitationHandler,
  createPasswordRecoveryConfirmHandler,
  createPasswordRecoveryRequestHandler,
} from '../handlers/accountLifecycleHandlers';
import {
  createGetCsrfHandler,
  createGetSessionHandler,
  createLoginHandler,
  createLogoutHandler,
  type AuthHandlerDeps,
} from '../handlers/authHandlers';
import {
  createCancelEmailHandler,
  createDispatchDueEmailsHandler,
  createGetCommunicationConfigHandler,
  createLiftSuppressionHandler,
  createListEmailsHandler,
  createListEmailTemplatesHandler,
  createListSuppressionsHandler,
  createPreviewEmailHandler,
  createResendWebhookHandler,
  createRetryEmailHandler,
  createSendEmailHandler,
  createSendTestEmailHandler,
  createUpsertEmailTemplateHandler,
} from '../handlers/communicationsHandlers';
import {
  createArchiveGuestHandler,
  createCreateGuestsHandler,
  createCreateHouseholdHandler,
  createGetHouseholdHistoryHandler,
  createListGuestsHandler,
  createListHouseholdsHandler,
  createMoveGuestHouseholdHandler,
  createSetHouseholdPlusOneHandler,
  createUpdateGuestHandler,
  createUpdateHouseholdHandler,
} from '../handlers/guestHouseholdHandlers';
import { createReadinessHandler, handleLiveness } from '../handlers/healthHandlers';
import {
  createBulkCreateInvitationsHandler,
  createCreateInvitationHandler,
  createGetGuestSessionHandler,
  createGetInvitationHistoryHandler,
  createListInvitationsHandler,
  createLogoutGuestSessionHandler,
  createMarkGuestInvitationOpenedHandler,
  createRetrieveInvitationLinkHandler,
  createRevokeInvitationHandler,
  createRotateInvitationHandler,
  createSendInvitationHandler,
  createVerifyGuestInvitationHandler,
} from '../handlers/invitationHandlers';
import {
  createCreateMealOptionHandler,
  createDeleteMealOptionHandler,
  createGetMealSummaryHandler,
  createListMealOptionsHandler,
  createReorderMealOptionsHandler,
  createUpdateMealOptionHandler,
} from '../handlers/mealHandlers';
import {
  createAdminUpdateGuestResponseHandler,
  createGetGuestRsvpHandler,
  createListRsvpsHandler,
  createSubmitGuestRsvpHandler,
} from '../handlers/rsvpHandlers';
import {
  createCommitGuestImportHandler,
  createEnrichedDashboardOverviewHandler,
  createGenerateExportHandler,
  createGetExportCatalogHandler,
  createGetImportTemplateHandler,
  createListDashboardActivityHandler,
  createListGuestImportsHandler,
  createPreviewGuestImportHandler,
} from '../handlers/reportingHandlers';
import {
  createAssignGuestSeatHandler,
  createBulkAssignSeatingHandler,
  createCreateSeatingTableHandler,
  createDeleteSeatingTableHandler,
  createGetSeatingHistoryHandler,
  createGetSeatingPlanHandler,
  createGetSeatingSummaryHandler,
  createGetTableCateringHandler,
  createListSeatingAssignmentsHandler,
  createListSeatingTablesHandler,
  createUpdateSeatingTableHandler,
} from '../handlers/seatingHandlers';
import {
  createDeleteMessageHandler,
  createDeleteSongHandler,
  createGetApprovedPlaylistHandler,
  createGetMessagesSummaryHandler,
  createGetSongsSummaryHandler,
  createListMessagesHandler,
  createListSongsHandler,
  createModerateSongHandler,
  createUpdateMessageStateHandler,
} from '../handlers/guestContentHandlers';
import {
  createGetWeddingHandler,
  createGetWeddingSettingsHandler,
  createPatchWeddingSettingsHandler,
  createUpdateWeddingHandler,
} from '../handlers/weddingSettingsHandlers';
import {
  createDeleteMfaFactorHandler,
  createEnrollMfaHandler,
  createListMfaFactorsHandler,
  createMfaChallengeHandler,
  createMfaRecoveryRequestHandler,
  createVerifyMfaHandler,
  type MfaHandlerDeps,
} from '../handlers/mfaHandlers';
import { handleDashboardMe, handleNotImplemented } from '../handlers/protectedHandlers';
import { createPublicWeddingHandler } from '../handlers/publicWeddingHandlers';
import {
  createInviteTeamMemberHandler,
  createListTeamHandler,
  createRemoveTeamMemberHandler,
  createResendTeamInvitationHandler,
  createRevokeTeamInvitationHandler,
  createSelectActiveWeddingHandler,
  createUpdateTeamMemberRoleHandler,
} from '../handlers/teamHandlers';
import { allowMethods, jsonBodyGuardMiddleware } from '../middleware/requestValidation';
import type { PublicClientFactory } from '../services/healthService';
import type { LocalEmailDeliveryAdapter } from '../services/localMailpitSmtp';
import type { WorkerAppEnv } from '../types/context';

export interface V1RouterOptions {
  publicClientFactory?: PublicClientFactory;
  authDeps: MfaHandlerDeps;
  localEmailAdapter?: LocalEmailDeliveryAdapter;
}

/**
 * Versioned `/api/v1` route definitions (Phase 2C + 3A + 3B).
 *
 * Every route declares explicit HTTP method restrictions (`405 Method Not Allowed`),
 * fail-closed authentication, mandatory AAL2 MFA on protected wedding-management
 * routes, and explicit role permission enforcement.
 */
export function createV1Router(options: V1RouterOptions): Hono<WorkerAppEnv> {
  const v1 = new Hono<WorkerAppEnv>();
  const readinessHandler = createReadinessHandler(options.publicClientFactory);
  const publicWeddingHandler = createPublicWeddingHandler(options.publicClientFactory);

  const authDeps: AuthHandlerDeps = options.authDeps;
  const teamDeps = {
    storeFactory: options.authDeps.storeFactory,
    localEmailAdapter: options.localEmailAdapter,
  };

  // A. Liveness (minimal status, no DB/secret exposure)
  v1.all('/health/live', allowMethods(['GET', 'HEAD']), handleLiveness);

  // B. Readiness (validated config + real local Supabase connectivity check)
  v1.all('/health/ready', allowMethods(['GET', 'HEAD']), readinessHandler);

  // C. Restricted public wedding content projection (Phase 2B `get_public_wedding_site`)
  v1.all('/public/weddings/:slug', allowMethods(['GET', 'HEAD']), publicWeddingHandler);

  // D. Phase 3A Real Authentication & Server-Side Session Endpoints
  v1.all('/auth/csrf', allowMethods(['GET', 'HEAD']), createGetCsrfHandler(authDeps));
  v1.all('/auth/login', allowMethods(['POST']), jsonBodyGuardMiddleware(), createLoginHandler(authDeps));
  v1.all('/auth/session', allowMethods(['GET', 'HEAD']), createGetSessionHandler(authDeps));
  v1.all('/auth/logout', allowMethods(['POST']), createLogoutHandler(authDeps));

  // Backward-compatible aliases
  v1.all('/session', allowMethods(['GET', 'HEAD']), createGetSessionHandler(authDeps));
  v1.all('/auth/sign-out', allowMethods(['POST']), createLogoutHandler(authDeps));
  v1.all(
    '/auth/sign-in',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    handleNotImplemented('Legacy sign-in route (use /api/v1/auth/login)'),
  );

  // E. Phase 3B Mandatory TOTP MFA Endpoints (explicitly permitted for AAL1 & AAL2 sessions)
  v1.all('/auth/mfa/factors', allowMethods(['GET', 'HEAD']), requireAuthenticated(), createListMfaFactorsHandler(options.authDeps));
  v1.all(
    '/auth/mfa/enroll',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    createEnrollMfaHandler(options.authDeps),
  );
  v1.all(
    '/auth/mfa/challenge',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    createMfaChallengeHandler(options.authDeps),
  );
  v1.all(
    '/auth/mfa/verify',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    createVerifyMfaHandler(options.authDeps),
  );
  v1.all(
    '/auth/mfa/factors/:factorId',
    allowMethods(['DELETE']),
    requireAuthenticated(),
    createDeleteMfaFactorHandler(options.authDeps),
  );
  v1.all(
    '/auth/mfa/recovery/request',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    createMfaRecoveryRequestHandler(options.authDeps),
  );

  // F. Phase 3B Account Activation, Invitation Acceptance & Password Recovery
  v1.all(
    '/auth/invitations/inspect',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    createInspectInvitationHandler(authDeps),
  );
  v1.all(
    '/auth/activate',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    createActivateAccountHandler(authDeps),
  );
  v1.all(
    '/auth/invitations/accept',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    createAcceptExistingInvitationHandler(authDeps),
  );
  v1.all(
    '/auth/recovery/request',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    createPasswordRecoveryRequestHandler(authDeps),
  );
  v1.all(
    '/auth/recovery/confirm',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    createPasswordRecoveryConfirmHandler(authDeps),
  );
  v1.all(
    '/auth/active-wedding',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    createSelectActiveWeddingHandler(teamDeps),
  );

  // Catch-all for any unknown `/auth/*` route
  v1.all(
    '/auth/*',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    handleNotImplemented('Unsupported authentication endpoint'),
  );

  // G. Representative protected endpoint (requires valid session, mandatory AAL2 MFA & active membership)
  v1.all('/dashboard/me', allowMethods(['GET', 'HEAD']), requireAuthenticated(), requireAal2(), handleDashboardMe);

  // H. Phase 3B Wedding-Scoped Team & Role Management Endpoints (AAL2 + live RLS + RBAC)
  v1.all('/team', allowMethods(['GET', 'HEAD']), requireAuthenticated(), requireAal2(), createListTeamHandler());
  v1.all(
    '/team/invitations',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('users.manage'),
    createInviteTeamMemberHandler(teamDeps),
  );
  v1.all(
    '/team/invitations/:invitationId/resend',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('users.manage'),
    createResendTeamInvitationHandler(teamDeps),
  );
  v1.all(
    '/team/invitations/:invitationId/revoke',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('users.manage'),
    createRevokeTeamInvitationHandler(teamDeps),
  );
  v1.all(
    '/team/members/:userId/role',
    allowMethods(['PATCH']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('users.manage'),
    createUpdateTeamMemberRoleHandler(teamDeps),
  );
  v1.all(
    '/team/members/:userId',
    allowMethods(['DELETE']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('users.manage'),
    createRemoveTeamMemberHandler(teamDeps),
  );

  // I. Phase 4A Real Wedding Settings, Guest Management & Household Endpoints (AAL2 + Live RLS + RBAC)
  v1.on(['GET', 'HEAD'], '/wedding', createGetWeddingHandler());
  v1.put(
    '/wedding',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('website.edit'),
    createUpdateWeddingHandler(),
  );
  v1.all('/wedding', allowMethods(['GET', 'HEAD', 'PUT']), handleNotImplemented('Wedding endpoint'));

  v1.on(
    ['GET', 'HEAD'],
    '/wedding/settings',
    requireAuthenticated(),
    requireAal2(),
    createGetWeddingSettingsHandler(),
  );
  v1.patch(
    '/wedding/settings',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('website.edit'),
    createPatchWeddingSettingsHandler(),
  );
  v1.all('/wedding/settings', allowMethods(['GET', 'HEAD', 'PATCH']), handleNotImplemented('Wedding settings endpoint'));

  // Guests (AAL2 read for all roles; mutations require `guests.manage` + CSRF)
  v1.on(['GET', 'HEAD'], '/guests', requireAuthenticated(), requireAal2(), createListGuestsHandler());
  v1.post(
    '/guests',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createCreateGuestsHandler(),
  );
  v1.all('/guests', allowMethods(['GET', 'HEAD', 'POST']), handleNotImplemented('Guests endpoint'));

  // Phase 6D Real Guest Import Routes (AAL2 + `guests.manage` + CSRF on mutations)
  v1.all(
    '/guests/import/template',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createGetImportTemplateHandler(),
  );
  v1.all(
    '/guests/import/preview',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createPreviewGuestImportHandler(),
  );
  v1.all(
    '/guests/import/commit',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createCommitGuestImportHandler(),
  );
  v1.all(
    '/guests/import',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createCommitGuestImportHandler(),
  );
  v1.all(
    '/guests/imports',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createListGuestImportsHandler(),
  );
  v1.all(
    '/guests/:guestId/archive',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createArchiveGuestHandler(true),
  );
  v1.all(
    '/guests/:guestId/restore',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createArchiveGuestHandler(false),
  );
  v1.all(
    '/guests/:guestId/household',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createMoveGuestHouseholdHandler(),
  );
  v1.all(
    '/guests/:guestId/response',
    allowMethods(['PATCH']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('rsvps.manage'),
    createAdminUpdateGuestResponseHandler(),
  );
  v1.all(
    '/guests/:guestId',
    allowMethods(['PATCH']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createUpdateGuestHandler(),
  );

  // Households (AAL2 read for all roles; mutations require `guests.manage` + CSRF)
  v1.on(['GET', 'HEAD'], '/households', requireAuthenticated(), requireAal2(), createListHouseholdsHandler());
  v1.post(
    '/households',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createCreateHouseholdHandler(),
  );
  v1.all('/households', allowMethods(['GET', 'HEAD', 'POST']), handleNotImplemented('Households endpoint'));

  v1.all(
    '/households/:householdId/plus-one',
    allowMethods(['PUT']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createSetHouseholdPlusOneHandler(),
  );
  v1.all(
    '/households/:householdId/history',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetHouseholdHistoryHandler(),
  );
  v1.all(
    '/households/:householdId',
    allowMethods(['PATCH']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createUpdateHouseholdHandler(),
  );

  // I2. Phase 4B Administrative Invitation Management Endpoints (AAL2 + RBAC + CSRF)
  v1.on(['GET', 'HEAD'], '/invitations', requireAuthenticated(), requireAal2(), createListInvitationsHandler());
  v1.post(
    '/invitations',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createCreateInvitationHandler(),
  );
  v1.all('/invitations', allowMethods(['GET', 'HEAD', 'POST']), handleNotImplemented('Dashboard invitations'));

  v1.all(
    '/invitations/bulk',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createBulkCreateInvitationsHandler(),
  );
  v1.all(
    '/invitations/:invitationId/link',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    createRetrieveInvitationLinkHandler(),
  );
  v1.all(
    '/invitations/:invitationId/revoke',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createRevokeInvitationHandler(),
  );
  v1.all(
    '/invitations/:invitationId/rotate',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createRotateInvitationHandler(),
  );
  v1.all(
    '/invitations/:invitationId/resend',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createSendInvitationHandler(options.localEmailAdapter),
  );
  v1.all(
    '/invitations/:invitationId/history',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetInvitationHistoryHandler(),
  );

  // I3. Phase 4B Isolated Guest Invitation Verification & Guest Session Endpoints
  //     (Completely separate from administrative BFF sessions; tokens sent via POST JSON body only.)
  v1.all(
    '/guest/invitations/verify',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    createVerifyGuestInvitationHandler(options.authDeps.loginRateLimiter),
  );
  v1.all(
    '/guest/session',
    allowMethods(['GET', 'HEAD']),
    createGetGuestSessionHandler(),
  );
  v1.all(
    '/guest/invitations/opened',
    allowMethods(['POST']),
    createMarkGuestInvitationOpenedHandler(),
  );
  v1.all(
    '/guest/session/logout',
    allowMethods(['POST']),
    createLogoutGuestSessionHandler(),
  );

  // I4. Phase 5 Real Guest RSVP Retrieval & Transactional Submission
  //     (Isolated guest session + Guest CSRF + Idempotency + Optimistic Concurrency)
  v1.on(['GET', 'HEAD'], '/guest/rsvp', createGetGuestRsvpHandler());
  v1.put(
    '/guest/rsvp',
    jsonBodyGuardMiddleware(),
    createSubmitGuestRsvpHandler(options.localEmailAdapter, options.authDeps.loginRateLimiter),
  );
  v1.all('/guest/rsvp', allowMethods(['GET', 'HEAD', 'PUT']), handleNotImplemented('Guest RSVP endpoint'));

  // I5. Phase 5 Real Administrative RSVP Tracking & Dashboard Overview (AAL2 + Live RLS)
  v1.all(
    '/rsvps',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createListRsvpsHandler(),
  );
  v1.all(
    '/dashboard/overview',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createEnrichedDashboardOverviewHandler(),
  );
  v1.all(
    '/dashboard/activity',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createListDashboardActivityHandler(),
  );

  // I6. Phase 6A Real Meal Management, Menu Configuration & Catering Summary (AAL2 + Live RLS + RBAC)
  v1.on(['GET', 'HEAD'], '/meal-options', requireAuthenticated(), requireAal2(), createListMealOptionsHandler());
  v1.post(
    '/meal-options',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('website.edit'),
    createCreateMealOptionHandler(),
  );
  v1.all('/meal-options', allowMethods(['GET', 'HEAD', 'POST']), handleNotImplemented('Meal options endpoint'));

  v1.all(
    '/meal-options/order',
    allowMethods(['PUT']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('website.edit'),
    createReorderMealOptionsHandler(),
  );
  v1.patch(
    '/meal-options/:mealOptionId',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('website.edit'),
    createUpdateMealOptionHandler(),
  );
  v1.delete(
    '/meal-options/:mealOptionId',
    requireAuthenticated(),
    requireAal2(),
    requirePermission('website.edit'),
    createDeleteMealOptionHandler(),
  );
  v1.all(
    '/meal-options/:mealOptionId',
    allowMethods(['PATCH', 'DELETE']),
    handleNotImplemented('Meal option endpoint'),
  );
  v1.all(
    '/meals/summary',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetMealSummaryHandler(),
  );

  // I7. Phase 6B Real Interactive Seating Management, Capacity Enforcement & Table Catering (AAL2 + Live RLS + RBAC)
  v1.on(['GET', 'HEAD'], '/tables', requireAuthenticated(), requireAal2(), createListSeatingTablesHandler());
  v1.post(
    '/tables',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('seating.manage'),
    createCreateSeatingTableHandler(),
  );
  v1.all('/tables', allowMethods(['GET', 'HEAD', 'POST']), handleNotImplemented('Seating tables endpoint'));

  v1.all(
    '/tables/:tableId/catering',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetTableCateringHandler(),
  );
  v1.patch(
    '/tables/:tableId',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('seating.manage'),
    createUpdateSeatingTableHandler(),
  );
  v1.delete(
    '/tables/:tableId',
    requireAuthenticated(),
    requireAal2(),
    requirePermission('seating.manage'),
    createDeleteSeatingTableHandler(),
  );
  v1.all(
    '/tables/:tableId',
    allowMethods(['PATCH', 'DELETE']),
    handleNotImplemented('Seating table endpoint'),
  );

  v1.all(
    '/seats',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createListSeatingAssignmentsHandler(),
  );
  v1.all(
    '/seats/bulk',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('seating.manage'),
    createBulkAssignSeatingHandler(),
  );
  v1.all(
    '/seats/:guestId',
    allowMethods(['PUT']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('seating.manage'),
    createAssignGuestSeatHandler(),
  );
  v1.all(
    '/seating/plan',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetSeatingPlanHandler(),
  );
  v1.all(
    '/seating/summary',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetSeatingSummaryHandler(),
  );
  v1.all(
    '/seating/history',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetSeatingHistoryHandler(),
  );

  // I8. Phase 6C Real Song Request Management & Private Guest Messages (AAL2 + Live RLS + RBAC)
  v1.all('/songs', allowMethods(['GET', 'HEAD']), requireAuthenticated(), requireAal2(), createListSongsHandler());
  v1.all(
    '/songs/summary',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetSongsSummaryHandler(),
  );
  v1.all(
    '/songs/playlist',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetApprovedPlaylistHandler(),
  );
  v1.patch(
    '/songs/:songId',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('rsvps.manage'),
    createModerateSongHandler(),
  );
  v1.delete(
    '/songs/:songId',
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createDeleteSongHandler(),
  );
  v1.all('/songs/:songId', allowMethods(['PATCH', 'DELETE']), handleNotImplemented('Song request endpoint'));

  // Private guest messages: strictly restricted to AAL2 roles holding `guests.manage` (owner, partner, planner)
  v1.all(
    '/messages',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createListMessagesHandler(),
  );
  v1.all(
    '/messages/summary',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createGetMessagesSummaryHandler(),
  );
  v1.patch(
    '/messages/:messageId',
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createUpdateMessageStateHandler(),
  );
  v1.delete(
    '/messages/:messageId',
    requireAuthenticated(),
    requireAal2(),
    requirePermission('guests.manage'),
    createDeleteMessageHandler(),
  );
  v1.all('/messages/:messageId', allowMethods(['PATCH', 'DELETE']), handleNotImplemented('Guest message endpoint'));

  // I9. Phase 6D Secure Purpose-Specific Data Exports (AAL2 + `data.export` + source-module RBAC)
  v1.all(
    '/exports/catalog',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('data.export'),
    createGetExportCatalogHandler(),
  );
  v1.all(
    '/exports/:reportKey',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('data.export'),
    createGenerateExportHandler(),
  );

  // I10. Phase 7A Transactional Email Infrastructure, Templates, Scheduling & Delivery Tracking
  v1.all(
    '/emails/config',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createGetCommunicationConfigHandler(),
  );
  v1.all(
    '/emails',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createListEmailsHandler(),
  );
  v1.all(
    '/emails/preview',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createPreviewEmailHandler(),
  );
  v1.all(
    '/emails/send',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createSendEmailHandler(),
  );
  v1.all(
    '/emails/test',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createSendTestEmailHandler(),
  );
  v1.all(
    '/emails/templates',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    createListEmailTemplatesHandler(),
  );
  v1.all(
    '/emails/templates/:kind',
    allowMethods(['PUT']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createUpsertEmailTemplateHandler(),
  );
  v1.all(
    '/emails/dispatch',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createDispatchDueEmailsHandler(),
  );
  v1.all(
    '/emails/suppressions',
    allowMethods(['GET', 'HEAD']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createListSuppressionsHandler(),
  );
  v1.all(
    '/emails/suppressions/lift',
    allowMethods(['POST']),
    jsonBodyGuardMiddleware(),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createLiftSuppressionHandler(),
  );
  v1.all(
    '/emails/:targetId/cancel',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createCancelEmailHandler(),
  );
  v1.all(
    '/emails/:deliveryId/retry',
    allowMethods(['POST']),
    requireAuthenticated(),
    requireAal2(),
    requirePermission('communications.send'),
    createRetryEmailHandler(),
  );

  // I11. Phase 7A Signed Resend Webhook Receiver (Svix HMAC-SHA256 over raw body; no browser session/CSRF)
  v1.all('/webhooks/resend', allowMethods(['POST']), createResendWebhookHandler());

  // J. Legacy token-in-URL GET (explicit controlled 501) & fallback protected prefixes
  v1.all('/invitations/:token/rsvp', allowMethods(['PUT']), jsonBodyGuardMiddleware(), handleNotImplemented('Legacy token-in-URL guest RSVP submission (use /api/v1/guest/rsvp)'));
  v1.all('/invitations/:token/opened', allowMethods(['POST']), handleNotImplemented('Legacy token-in-URL open tracking'));
  v1.all('/invitations/:token', allowMethods(['GET', 'HEAD']), handleNotImplemented('Legacy token-in-URL invitation lookup'));

  const protectedPrefixes = [
    '/dashboard/*',
    '/rsvps/*',
    '/team/*',
  ] as const;

  for (const path of protectedPrefixes) {
    v1.all(
      path,
      allowMethods(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']),
      jsonBodyGuardMiddleware(),
      requireAuthenticated(),
      requireAal2(),
      handleNotImplemented('Protected wedding management endpoint'),
    );
  }

  return v1;
}
