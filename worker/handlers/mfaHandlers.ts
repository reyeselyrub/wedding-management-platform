import type { Context } from 'hono';
import { buildSetSessionCookie } from '../auth/cookies';
import { requireAuthConfig } from '../config/env';
import { sha256Hex } from '../crypto/sessionCrypto';
import { Errors } from '../errors/apiError';
import { constantTimeEqual } from '../middleware/csrf';
import { resolveRateLimitKey } from '../middleware/rateLimit';
import {
  mfaChallengeRequestSchema,
  mfaEnrollRequestSchema,
  mfaRecoveryRequestSchema,
  mfaVerifyRequestSchema,
} from '../schemas/auth';
import { uuidParamSchema, zodFieldErrors } from '../schemas/common';
import {
  cancelOrRemoveMfaFactor,
  createMfaChallenge,
  getMfaStatus,
  requestMfaRecovery,
  startTotpEnrollment,
  verifyMfaAndElevateSession,
  type SupabaseMfaAdapter,
} from '../services/mfaService';
import type { WorkerAppEnv } from '../types/context';
import type { AuthHandlerDeps } from './authHandlers';

export interface MfaHandlerDeps extends AuthHandlerDeps {
  mfaAdapter?: SupabaseMfaAdapter;
}

export async function verifySessionBoundCsrf(c: Context<WorkerAppEnv>): Promise<void> {
  const auth = c.get('auth');
  if (auth.kind !== 'authenticated') {
    throw Errors.unauthenticated();
  }
  const presented = c.req.header('X-CSRF-Token')?.trim() ?? '';
  if (!presented) {
    throw Errors.forbidden('Valid CSRF token is required.');
  }
  const presentedHash = await sha256Hex(presented);
  if (!constantTimeEqual(presentedHash, auth.principal.csrfTokenHashHex)) {
    throw Errors.forbidden('Invalid CSRF token.');
  }
}

export function createListMfaFactorsHandler(deps: MfaHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();

    c.header('Cache-Control', 'no-store');
    const status = await getMfaStatus(config, auth.principal, { mfaAdapter: deps.mfaAdapter });
    return c.json({ ...status, requestId: c.get('requestId') }, 200);
  };
}

export function createEnrollMfaHandler(deps: MfaHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');

    const rlKey = `mfa-enroll:${auth.principal.userId}`;
    const rl = await deps.loginRateLimiter.check(rlKey, 10, 15 * 60_000);
    if (!rl.allowed) {
      throw Errors.rateLimited('Too many authenticator setup attempts. Please wait before trying again.');
    }

    const rawBody = c.get('parsedJsonBody') ?? {};
    const parsed = mfaEnrollRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw Errors.validation('Invalid authenticator enrollment request.', zodFieldErrors(parsed.error.issues));
    }

    const enrolled = await startTotpEnrollment(
      config,
      auth.principal,
      parsed.data.friendlyName,
      c.get('logger'),
      { mfaAdapter: deps.mfaAdapter },
    );

    return c.json({ ...enrolled, requestId: c.get('requestId') }, 200);
  };
}

export function createMfaChallengeHandler(deps: MfaHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const rlKey = `mfa-challenge:${auth.principal.userId}`;
    const rl = await deps.loginRateLimiter.check(rlKey, 20, 15 * 60_000);
    if (!rl.allowed) {
      throw Errors.rateLimited('Too many verification challenge requests. Please wait before trying again.');
    }

    const parsed = mfaChallengeRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('A valid authenticator factor is required.', zodFieldErrors(parsed.error.issues));
    }

    const challenge = await createMfaChallenge(config, auth.principal, parsed.data.factorId, {
      mfaAdapter: deps.mfaAdapter,
    });
    return c.json({ ...challenge, requestId: c.get('requestId') }, 200);
  };
}

export function createVerifyMfaHandler(deps: MfaHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'mfa-verify-ip');
    const userKey = `mfa-verify-user:${auth.principal.userId}`;
    const [ipRl, userRl] = await Promise.all([
      deps.loginRateLimiter.check(ipKey, 15, 15 * 60_000),
      deps.loginRateLimiter.check(userKey, 10, 15 * 60_000),
    ]);
    if (!ipRl.allowed || !userRl.allowed) {
      throw Errors.rateLimited('Too many authenticator verification attempts. Please wait before trying again.');
    }

    const parsed = mfaVerifyRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Enter a valid 6-digit verification code.', zodFieldErrors(parsed.error.issues));
    }

    const elevated = await verifyMfaAndElevateSession(
      config,
      auth.principal,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
      {
        storeFactory: deps.storeFactory,
        authAdapter: deps.authAdapter,
        mfaAdapter: deps.mfaAdapter,
      },
    );

    // Issue the rotated opaque AAL2 HttpOnly session cookie (invalidating the prior AAL1 session ID).
    c.header('Set-Cookie', buildSetSessionCookie(config, elevated.newOpaqueSessionId), { append: true });
    return c.json(elevated.view, 200);
  };
}

export function createDeleteMfaFactorHandler(deps: MfaHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const factorParsed = uuidParamSchema.safeParse(c.req.param('factorId'));
    if (!factorParsed.success) {
      throw Errors.validation('Invalid authenticator factor identifier.');
    }

    await cancelOrRemoveMfaFactor(
      config,
      auth.principal,
      factorParsed.data,
      c.get('requestId'),
      c.get('logger'),
      {
        storeFactory: deps.storeFactory,
        mfaAdapter: deps.mfaAdapter,
      },
    );

    return c.json({ status: 'removed', factorId: factorParsed.data, requestId: c.get('requestId') }, 200);
  };
}

export function createMfaRecoveryRequestHandler(deps: MfaHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const rl = await deps.loginRateLimiter.check(`mfa-recovery:${auth.principal.userId}`, 5, 60 * 60_000);
    if (!rl.allowed) {
      throw Errors.rateLimited('Too many recovery requests. Please wait before submitting another request.');
    }

    const parsed = mfaRecoveryRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please provide a brief reason for your recovery request.', zodFieldErrors(parsed.error.issues));
    }

    const result = await requestMfaRecovery(
      config,
      auth.principal,
      parsed.data.reason,
      c.get('requestId'),
      c.get('logger'),
      { storeFactory: deps.storeFactory },
    );

    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}
