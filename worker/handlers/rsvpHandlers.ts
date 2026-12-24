import type { Context } from 'hono';
import {
  buildClearGuestSessionCookie,
  guestSessionCookieName,
  parseCookie,
} from '../auth/cookies';
import { Errors } from '../errors/apiError';
import { resolveRateLimitKey, type RateLimiter } from '../middleware/rateLimit';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  adminUpdateGuestResponseSchema,
  guestSubmitRsvpSchema,
  idempotencyKeyHeaderSchema,
  listRsvpsQuerySchema,
} from '../schemas/rsvp';
import { defaultLocalEmailAdapter, type LocalEmailDeliveryAdapter } from '../services/localMailpitSmtp';
import {
  adminUpdateGuestResponse,
  getDashboardOverview,
  getGuestRsvpState,
  listAdminRsvps,
  submitGuestRsvp,
} from '../services/rsvpService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

// =============================================================================
// 1. Guest RSVP Endpoints (Isolated Guest Session + Guest CSRF)
// =============================================================================

export function createGetGuestRsvpHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const rawGuestSessionId = parseCookie(c.req.header('Cookie'), guestSessionCookieName(config));
    try {
      const validated = await getGuestRsvpState(config, rawGuestSessionId);
      return c.json(
        {
          invitation: validated.invitationContext,
          wedding: validated.wedding,
          ...(validated.guestCsrfToken ? { guestCsrfToken: validated.guestCsrfToken } : {}),
          sessionExpiresAt: validated.sessionExpiresAt,
          requestId: c.get('requestId'),
        },
        200,
      );
    } catch (err) {
      if (rawGuestSessionId) {
        c.header('Set-Cookie', buildClearGuestSessionCookie(config), { append: true });
      }
      throw err;
    }
  };
}

export function createSubmitGuestRsvpHandler(
  localEmailAdapter?: LocalEmailDeliveryAdapter,
  rateLimiter?: RateLimiter,
) {
  const adapter = localEmailAdapter ?? defaultLocalEmailAdapter;
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    if (rateLimiter) {
      const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'guest-rsvp-submit');
      const rl = await rateLimiter.check(ipKey, 30, 15 * 60_000);
      if (!rl.allowed) {
        throw Errors.rateLimited('Too many RSVP submissions in a short period. Please wait before trying again.');
      }
    }

    const rawGuestSessionId = parseCookie(c.req.header('Cookie'), guestSessionCookieName(config));
    const csrfHeader = c.req.header('X-Guest-CSRF-Token');

    const rawIdemHeader = c.req.header('Idempotency-Key');
    let validatedIdemKey: string | undefined;
    if (rawIdemHeader !== undefined && rawIdemHeader.trim() !== '') {
      const parsedIdem = idempotencyKeyHeaderSchema.safeParse(rawIdemHeader);
      if (!parsedIdem.success) {
        throw Errors.validation('Invalid Idempotency-Key header.');
      }
      validatedIdemKey = parsedIdem.data;
    }

    const parsed = guestSubmitRsvpSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Some details need another look.', zodFieldErrors(parsed.error.issues));
    }

    const result = await submitGuestRsvp(
      config,
      rawGuestSessionId,
      csrfHeader,
      parsed.data,
      validatedIdemKey,
      c.get('requestId'),
      adapter,
      c.get('logger'),
    );

    return c.json(
      {
        ...result.rsvp,
        invitation: result.invitation,
        idempotentReplay: result.idempotentReplay,
        isEdit: result.isEdit,
        confirmationEmail: result.confirmationEmail,
        requestId: c.get('requestId'),
      },
      200,
    );
  };
}

// =============================================================================
// 2. Administrative RSVP Tracking, Override & Overview Endpoints (AAL2 + RBAC)
// =============================================================================

export function createListRsvpsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listRsvpsQuerySchema.safeParse({
      q: url.searchParams.get('q') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      householdId: url.searchParams.get('householdId') ?? undefined,
      eventId: url.searchParams.get('eventId') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid RSVP filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const rsvps = await listAdminRsvps(config, auth.principal, parsed.data);
    return c.json(rsvps, 200);
  };
}

export function createAdminUpdateGuestResponseHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('guestId'));
    if (!idParsed.success) {
      throw Errors.validation('Invalid guest identifier.');
    }

    const parsed = adminUpdateGuestResponseSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the RSVP fields.', zodFieldErrors(parsed.error.issues));
    }

    const row = await adminUpdateGuestResponse(
      config,
      auth.principal,
      idParsed.data,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );

    return c.json(row, 200);
  };
}

export function createDashboardOverviewHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const overview = await getDashboardOverview(config, auth.principal);
    return c.json(overview, 200);
  };
}
