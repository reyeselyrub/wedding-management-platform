import type { Context } from 'hono';
import {
  buildClearGuestSessionCookie,
  buildSetGuestSessionCookie,
  guestSessionCookieName,
  parseCookie,
} from '../auth/cookies';
import { Errors } from '../errors/apiError';
import { resolveRateLimitKey, type RateLimiter } from '../middleware/rateLimit';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  bulkCreateInvitationsSchema,
  createInvitationSchema,
  listInvitationsQuerySchema,
  revokeInvitationSchema,
  rotateInvitationSchema,
  verifyGuestInvitationSchema,
} from '../schemas/invitations';
import {
  bulkCreateInvitations,
  createInvitation,
  getInvitationHistory,
  listInvitations,
  markGuestInvitationOpened,
  retrieveStableInvitationLink,
  revokeGuestSession,
  revokeInvitation,
  rotateInvitation,
  sendInvitationDelivery,
  validateActiveGuestSession,
  verifyGuestInvitationAndIssueSession,
} from '../services/invitationService';
import { defaultLocalEmailAdapter, type LocalEmailDeliveryAdapter } from '../services/localMailpitSmtp';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

// =============================================================================
// 1. Administrative Invitation Handlers (AAL2 + RBAC + Session-Bound CSRF)
// =============================================================================

export function createListInvitationsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listInvitationsQuerySchema.safeParse({
      q: url.searchParams.get('q') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      includeInactive: url.searchParams.get('includeInactive') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid invitation filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const rows = await listInvitations(config, auth.principal, parsed.data);
    return c.json(rows, 200);
  };
}

export function createCreateInvitationHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = createInvitationSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please select an eligible household.', zodFieldErrors(parsed.error.issues));
    }

    const created = await createInvitation(config, auth.principal, parsed.data, c.get('logger'));
    return c.json({ invitation: created, requestId: c.get('requestId') }, 201);
  };
}

export function createBulkCreateInvitationsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = bulkCreateInvitationsSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the selected households.', zodFieldErrors(parsed.error.issues));
    }

    const summary = await bulkCreateInvitations(config, auth.principal, parsed.data, c.get('logger'));
    return c.json({ ...summary, requestId: c.get('requestId') }, 200);
  };
}

export function createRetrieveInvitationLinkHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) throw Errors.validation('Invalid invitation identifier.');

    const retrieved = await retrieveStableInvitationLink(config, auth.principal, idParsed.data, c.get('logger'));
    return c.json({ ...retrieved, requestId: c.get('requestId') }, 200);
  };
}

export function createRevokeInvitationHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) throw Errors.validation('Invalid invitation identifier.');

    const rawBody = c.get('parsedJsonBody') ?? {};
    const parsed = revokeInvitationSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw Errors.validation('Invalid revocation payload.', zodFieldErrors(parsed.error.issues));
    }

    const revoked = await revokeInvitation(config, auth.principal, idParsed.data, parsed.data, c.get('logger'));
    return c.json({ ...revoked, requestId: c.get('requestId') }, 200);
  };
}

export function createRotateInvitationHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) throw Errors.validation('Invalid invitation identifier.');

    const rawBody = c.get('parsedJsonBody') ?? {};
    const parsed = rotateInvitationSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw Errors.validation('Invalid rotation payload.', zodFieldErrors(parsed.error.issues));
    }

    const rotated = await rotateInvitation(config, auth.principal, idParsed.data, parsed.data, c.get('logger'));
    return c.json({ ...rotated, requestId: c.get('requestId') }, 200);
  };
}

export function createSendInvitationHandler(localEmailAdapter?: LocalEmailDeliveryAdapter) {
  const adapter = localEmailAdapter ?? defaultLocalEmailAdapter;
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) throw Errors.validation('Invalid invitation identifier.');

    const event = await sendInvitationDelivery(config, auth.principal, idParsed.data, adapter, c.get('logger'));
    return c.json(event, 200);
  };
}

export function createGetInvitationHistoryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) throw Errors.validation('Invalid invitation identifier.');

    const events = await getInvitationHistory(config, auth.principal, idParsed.data);
    return c.json(events, 200);
  };
}

// =============================================================================
// 2. Guest Invitation Verification & Isolated Guest Session Handlers
// =============================================================================

export function createVerifyGuestInvitationHandler(rateLimiter?: RateLimiter) {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    if (rateLimiter) {
      const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'guest-invite-verify');
      const rl = await rateLimiter.check(ipKey, 30, 15 * 60_000);
      if (!rl.allowed) {
        throw Errors.rateLimited('Too many invitation verification attempts. Please wait before trying again.');
      }
    }

    const parsed = verifyGuestInvitationSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      // Uniform controlled response without leaking token-format validation details.
      throw Errors.notFound('We couldn’t find this invitation.');
    }

    const { result, opaqueGuestSessionId, guestCsrfToken, cookieMaxAgeSeconds } =
      await verifyGuestInvitationAndIssueSession(config, parsed.data.token, c.get('logger'));

    c.header('Set-Cookie', buildSetGuestSessionCookie(config, opaqueGuestSessionId, cookieMaxAgeSeconds), {
      append: true,
    });

    return c.json(
      {
        invitation: result.invitationContext,
        wedding: result.wedding,
        guestCsrfToken,
        sessionExpiresAt: result.sessionExpiresAt,
        requestId: c.get('requestId'),
      },
      200,
    );
  };
}

export function createGetGuestSessionHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const rawGuestSessionId = parseCookie(c.req.header('Cookie'), guestSessionCookieName(config));
    if (!rawGuestSessionId) {
      return c.json({ active: false, requestId: c.get('requestId') }, 200);
    }

    try {
      const validated = await validateActiveGuestSession(config, rawGuestSessionId);
      if (!validated) {
        c.header('Set-Cookie', buildClearGuestSessionCookie(config), { append: true });
        return c.json({ active: false, requestId: c.get('requestId') }, 200);
      }

      return c.json(
        {
          active: true,
          invitation: validated.invitationContext,
          wedding: validated.wedding,
          ...(validated.guestCsrfToken ? { guestCsrfToken: validated.guestCsrfToken } : {}),
          sessionExpiresAt: validated.sessionExpiresAt,
          requestId: c.get('requestId'),
        },
        200,
      );
    } catch (err) {
      c.header('Set-Cookie', buildClearGuestSessionCookie(config), { append: true });
      throw err;
    }
  };
}

export function createMarkGuestInvitationOpenedHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const rawGuestSessionId = parseCookie(c.req.header('Cookie'), guestSessionCookieName(config));
    const csrfHeader = c.req.header('X-Guest-CSRF-Token');
    const result = await markGuestInvitationOpened(config, rawGuestSessionId, csrfHeader);
    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createLogoutGuestSessionHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const rawGuestSessionId = parseCookie(c.req.header('Cookie'), guestSessionCookieName(config));
    await revokeGuestSession(config, rawGuestSessionId);
    c.header('Set-Cookie', buildClearGuestSessionCookie(config), { append: true });
    return c.json({ signedOut: true, requestId: c.get('requestId') }, 200);
  };
}
