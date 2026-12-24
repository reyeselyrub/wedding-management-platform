import type { Context } from 'hono';
import {
  buildClearPreLoginCsrfCookie,
  buildClearSessionCookie,
  buildSetSessionCookie,
  parseCookie,
  preLoginCsrfCookieName,
} from '../auth/cookies';
import { verifyPreLoginCsrfToken } from '../auth/csrfTokens';
import { requireAuthConfig } from '../config/env';
import { sha256Hex } from '../crypto/sessionCrypto';
import { Errors } from '../errors/apiError';
import { resolveRateLimitKey } from '../middleware/rateLimit';
import {
  acceptExistingInvitationRequestSchema,
  activateAccountRequestSchema,
  inspectInvitationRequestSchema,
  passwordRecoveryConfirmSchema,
  passwordRecoveryRequestSchema,
} from '../schemas/auth';
import { zodFieldErrors } from '../schemas/common';
import {
  acceptInvitationForExistingUser,
  activateInvitedAccount,
  confirmPasswordRecovery,
  inspectTeamInvitation,
  requestPasswordRecovery,
} from '../services/accountLifecycleService';
import type { WorkerAppEnv } from '../types/context';
import type { AuthHandlerDeps } from './authHandlers';
import { verifySessionBoundCsrf } from './mfaHandlers';

async function assertPreLoginCsrf(c: Context<WorkerAppEnv>): Promise<void> {
  const config = requireAuthConfig(c.get('config'));
  const preCsrfCookie = parseCookie(c.req.header('Cookie'), preLoginCsrfCookieName(config));
  const presentedCsrf = c.req.header('X-CSRF-Token');
  const ok = await verifyPreLoginCsrfToken(config.csrfSigningSecret, preCsrfCookie, presentedCsrf);
  if (!ok) {
    throw Errors.forbidden('Valid CSRF token is required.');
  }
}

function resolveTrustedOrigin(c: Context<WorkerAppEnv>, fallbackOrigins: readonly string[]): string {
  const originHeader = c.req.header('Origin')?.trim();
  if (originHeader && fallbackOrigins.includes(originHeader)) {
    return originHeader;
  }
  return fallbackOrigins[0] ?? 'http://127.0.0.1:5173';
}

/**
 * `POST /api/v1/auth/invitations/inspect`
 * Strictly read-only, non-consuming invitation preview (email-scanner safe).
 */
export function createInspectInvitationHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    c.header('Cache-Control', 'no-store');

    const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'invite-inspect');
    const rl = await deps.loginRateLimiter.check(ipKey, 30, 15 * 60_000);
    if (!rl.allowed) {
      throw Errors.rateLimited('Too many invitation checks. Please wait before trying again.');
    }

    const parsed = inspectInvitationRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid invitation link.', zodFieldErrors(parsed.error.issues));
    }

    const preview = await inspectTeamInvitation(config, parsed.data.inviteToken, {
      storeFactory: deps.storeFactory,
    });
    return c.json({ ...preview, requestId: c.get('requestId') }, 200);
  };
}

/**
 * `POST /api/v1/auth/activate`
 * Completes new-account activation: email verification via Supabase Auth `verifyOtp`,
 * self-chosen password creation, explicit invitation acceptance, and AAL1 BFF session
 * creation (forcing mandatory TOTP MFA enrollment before dashboard access).
 */
export function createActivateAccountHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    c.header('Cache-Control', 'no-store');
    await assertPreLoginCsrf(c);

    const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'auth-activate');
    const rl = await deps.loginRateLimiter.check(ipKey, 10, 15 * 60_000);
    if (!rl.allowed) {
      throw Errors.rateLimited('Too many activation attempts. Please wait before trying again.');
    }

    const parsed = activateAccountRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please complete all required account activation fields.', zodFieldErrors(parsed.error.issues));
    }

    const result = await activateInvitedAccount(
      config,
      {
        inviteToken: parsed.data.inviteToken,
        tokenHash: parsed.data.tokenHash,
        fullName: parsed.data.fullName,
        password: parsed.data.password,
      },
      c.get('requestId'),
      c.get('logger'),
      {
        storeFactory: deps.storeFactory,
        authAdapter: deps.authAdapter,
      },
    );

    c.header('Set-Cookie', buildSetSessionCookie(config, result.opaqueSessionId), { append: true });
    c.header('Set-Cookie', buildClearPreLoginCsrfCookie(config), { append: true });
    return c.json(result.view, 200);
  };
}

/**
 * `POST /api/v1/auth/invitations/accept`
 * Accepts a team invitation for an EXISTING authenticated AAL2 user whose verified
 * email strictly matches the invitation recipient.
 */
export function createAcceptExistingInvitationHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const parsed = acceptExistingInvitationRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid invitation acceptance request.', zodFieldErrors(parsed.error.issues));
    }

    const result = await acceptInvitationForExistingUser(
      config,
      auth.principal,
      parsed.data.inviteToken,
      c.get('requestId'),
      c.get('logger'),
      { storeFactory: deps.storeFactory },
    );

    return c.json(result, 200);
  };
}

/**
 * `POST /api/v1/auth/recovery/request`
 * Sends a real Supabase Auth password recovery email (generic non-enumerating 200 response).
 */
export function createPasswordRecoveryRequestHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    c.header('Cache-Control', 'no-store');
    await assertPreLoginCsrf(c);

    const parsed = passwordRecoveryRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Enter a valid email address.', zodFieldErrors(parsed.error.issues));
    }

    const normalizedEmail = parsed.data.email.toLowerCase();
    const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'pw-recovery-ip');
    const acctHash = await sha256Hex(normalizedEmail);
    const [ipRl, acctRl] = await Promise.all([
      deps.loginRateLimiter.check(ipKey, 8, 15 * 60_000),
      deps.loginRateLimiter.check(`pw-recovery-acct:${acctHash.slice(0, 16)}`, 5, 15 * 60_000),
    ]);
    if (!ipRl.allowed || !acctRl.allowed) {
      throw Errors.rateLimited('Too many recovery requests. Please wait before trying again.');
    }

    const trustedOrigin = resolveTrustedOrigin(c, config.trustedOrigins);
    const result = await requestPasswordRecovery(
      config,
      normalizedEmail,
      trustedOrigin,
      c.get('requestId'),
      c.get('logger'),
      {
        storeFactory: deps.storeFactory,
        authAdapter: deps.authAdapter,
      },
    );

    c.header('Set-Cookie', buildClearPreLoginCsrfCookie(config), { append: true });
    return c.json(result, 200);
  };
}

/**
 * `POST /api/v1/auth/recovery/confirm`
 * Verifies one-time recovery token server-side, updates password, revokes ALL BFF and
 * upstream sessions, clears any browser session cookie, and NEVER bypasses MFA.
 */
export function createPasswordRecoveryConfirmHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    c.header('Cache-Control', 'no-store');
    await assertPreLoginCsrf(c);

    const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'pw-recovery-confirm');
    const rl = await deps.loginRateLimiter.check(ipKey, 10, 15 * 60_000);
    if (!rl.allowed) {
      throw Errors.rateLimited('Too many recovery attempts. Please wait before trying again.');
    }

    const parsed = passwordRecoveryConfirmSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please enter a valid new password.', zodFieldErrors(parsed.error.issues));
    }

    const result = await confirmPasswordRecovery(
      config,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
      {
        storeFactory: deps.storeFactory,
        authAdapter: deps.authAdapter,
      },
    );

    c.header('Set-Cookie', buildClearSessionCookie(config), { append: true });
    c.header('Set-Cookie', buildClearPreLoginCsrfCookie(config), { append: true });
    return c.json(result, 200);
  };
}
