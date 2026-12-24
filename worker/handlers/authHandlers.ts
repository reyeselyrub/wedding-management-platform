import type { Context } from 'hono';
import {
  buildClearPreLoginCsrfCookie,
  buildClearSessionCookie,
  buildSetPreLoginCsrfCookie,
  buildSetSessionCookie,
  parseCookie,
  preLoginCsrfCookieName,
  sessionCookieName,
} from '../auth/cookies';
import { issuePreLoginCsrfToken, verifyPreLoginCsrfToken } from '../auth/csrfTokens';
import { requireAuthConfig } from '../config/env';
import { sha256Hex } from '../crypto/sessionCrypto';
import { Errors } from '../errors/apiError';
import { constantTimeEqual } from '../middleware/csrf';
import { resolveRateLimitKey, type RateLimiter } from '../middleware/rateLimit';
import { loginRequestSchema } from '../schemas/auth';
import { zodFieldErrors } from '../schemas/common';
import {
  loginWithPassword,
  logoutBffSession,
  resolveAuthenticatedSession,
  type BffSessionStoreFactory,
  type SupabaseAuthAdapter,
} from '../services/authService';
import type { WorkerAppEnv } from '../types/context';

export interface AuthHandlerDeps {
  loginRateLimiter: RateLimiter;
  storeFactory?: BffSessionStoreFactory;
  authAdapter?: SupabaseAuthAdapter;
}

/**
 * `GET /api/v1/auth/csrf`
 * - If authenticated: returns the session-bound synchronizer CSRF token.
 * - If anonymous: issues a signed pre-login HttpOnly `SameSite=Strict` cookie + matching token.
 */
export function createGetCsrfHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const requestId = c.get('requestId');
    c.header('Cache-Control', 'no-store');

    const rawSessionCookie = parseCookie(c.req.header('Cookie'), sessionCookieName(config));
    if (rawSessionCookie) {
      const resolved = await resolveAuthenticatedSession(config, rawSessionCookie, requestId, c.get('logger'), {
        touch: false,
        storeFactory: deps.storeFactory,
        authAdapter: deps.authAdapter,
      });
      if (resolved.csrfToken) {
        return c.json({ csrfToken: resolved.csrfToken, requestId }, 200);
      }
      if (resolved.shouldClearCookie) {
        c.header('Set-Cookie', buildClearSessionCookie(config), { append: true });
      }
    }

    const preLogin = await issuePreLoginCsrfToken(config.csrfSigningSecret);
    c.header('Set-Cookie', buildSetPreLoginCsrfCookie(config, preLogin.cookieValue), { append: true });
    return c.json({ csrfToken: preLogin.token, requestId }, 200);
  };
}

/**
 * `POST /api/v1/auth/login`
 * Enforces Origin/Sec-Fetch-Site, pre-login CSRF token, IP + email sliding-window
 * abuse protection (never permanent lockout), Supabase Auth verification, opaque
 * session creation (anti-fixation), AES-256-GCM token encryption, and HttpOnly cookie.
 */
export function createLoginHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const requestId = c.get('requestId');
    const logger = c.get('logger');
    c.header('Cache-Control', 'no-store');

    // 1. Validate pre-login CSRF token (protects login against cross-site login CSRF).
    const preCsrfCookie = parseCookie(c.req.header('Cookie'), preLoginCsrfCookieName(config));
    const presentedCsrf = c.req.header('X-CSRF-Token');
    const csrfOk = await verifyPreLoginCsrfToken(config.csrfSigningSecret, preCsrfCookie, presentedCsrf);
    if (!csrfOk) {
      throw Errors.forbidden('Valid CSRF token is required.');
    }

    // 2. Validate request body schema.
    const parsed = loginRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please enter a valid email address and password.', zodFieldErrors(parsed.error.issues));
    }

    const normalizedEmail = parsed.data.email.toLowerCase();

    // 3. Apply login-specific sliding-window rate limits (client bucket + hashed email bucket).
    // Note: LocalMemoryRateLimiter is process-local only; production requires edge/distributed limits.
    const ipKey = resolveRateLimitKey(c.req.raw, config.appEnv === 'production', 'auth-login-ip');
    const emailHash = await sha256Hex(normalizedEmail);
    const emailKey = `auth-login-acct:${emailHash.slice(0, 16)}`;

    const [ipDecision, acctDecision] = await Promise.all([
      deps.loginRateLimiter.check(ipKey, config.loginRateLimitMaxAttempts, config.loginRateLimitWindowMs),
      deps.loginRateLimiter.check(emailKey, config.loginRateLimitMaxAttempts, config.loginRateLimitWindowMs),
    ]);

    if (!ipDecision.allowed || !acctDecision.allowed) {
      logger.warn('auth.login_rate_limited');
      throw Errors.rateLimited('Too many sign-in attempts. Please wait before trying again.');
    }

    // 4. Perform real Supabase Auth sign-in + encrypted BFF session creation.
    const result = await loginWithPassword(
      config,
      normalizedEmail,
      parsed.data.password,
      requestId,
      logger,
      { storeFactory: deps.storeFactory, authAdapter: deps.authAdapter },
    );

    // 5. Issue fresh opaque HttpOnly session cookie & clear one-time pre-login CSRF cookie.
    c.header('Set-Cookie', buildSetSessionCookie(config, result.opaqueSessionId), { append: true });
    c.header('Set-Cookie', buildClearPreLoginCsrfCookie(config), { append: true });

    return c.json(result.view, 200);
  };
}

/**
 * `GET /api/v1/auth/session` (and legacy alias `GET /api/v1/session`)
 * Returns minimal verified session state (`mfa_required` for AAL1, `authenticated` for AAL2),
 * or clears invalid/expired cookies and fails closed with `401 UNAUTHENTICATED`.
 */
export function createGetSessionHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const requestId = c.get('requestId');
    c.header('Cache-Control', 'no-store');

    const rawSessionCookie = parseCookie(c.req.header('Cookie'), sessionCookieName(config));
    const resolved = await resolveAuthenticatedSession(config, rawSessionCookie, requestId, c.get('logger'), {
      touch: true,
      storeFactory: deps.storeFactory,
      authAdapter: deps.authAdapter,
    });

    if (resolved.shouldClearCookie) {
      c.header('Set-Cookie', buildClearSessionCookie(config), { append: true });
    }

    if (!resolved.view) {
      throw Errors.unauthenticated('Authentication is required.');
    }

    return c.json(resolved.view, 200);
  };
}

/**
 * `POST /api/v1/auth/logout` (and alias `POST /api/v1/auth/sign-out`)
 * Validates session-bound CSRF token, revokes BFF session immediately, clears
 * browser session cookie, and performs best-effort upstream Supabase revocation.
 */
export function createLogoutHandler(deps: AuthHandlerDeps) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const requestId = c.get('requestId');
    const logger = c.get('logger');
    c.header('Cache-Control', 'no-store');

    const rawSessionCookie = parseCookie(c.req.header('Cookie'), sessionCookieName(config));
    const resolved = await resolveAuthenticatedSession(config, rawSessionCookie, requestId, logger, {
      touch: false,
      storeFactory: deps.storeFactory,
      authAdapter: deps.authAdapter,
    });

    if (!resolved.view || !resolved.csrfTokenHashHex) {
      if (resolved.shouldClearCookie) {
        c.header('Set-Cookie', buildClearSessionCookie(config), { append: true });
      }
      throw Errors.unauthenticated('Authentication is required to sign out.');
    }

    // Verify session-bound synchronizer CSRF token (rejects missing, forged, or cross-session tokens).
    const presentedCsrf = c.req.header('X-CSRF-Token')?.trim() ?? '';
    if (!presentedCsrf) {
      throw Errors.forbidden('Valid CSRF token is required.');
    }
    const presentedHashHex = await sha256Hex(presentedCsrf);
    if (!constantTimeEqual(presentedHashHex, resolved.csrfTokenHashHex)) {
      throw Errors.forbidden('Invalid CSRF token.');
    }

    await logoutBffSession(config, rawSessionCookie, logger, {
      storeFactory: deps.storeFactory,
      authAdapter: deps.authAdapter,
    });

    c.header('Set-Cookie', buildClearSessionCookie(config), { append: true });
    return c.json({ status: 'signed_out', requestId }, 200);
  };
}
