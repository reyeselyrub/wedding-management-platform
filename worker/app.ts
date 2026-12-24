import { Hono } from 'hono';
import { buildClearSessionCookie, parseCookie, sessionCookieName } from './auth/cookies';
import type { SessionResolver } from './auth/types';
import { resolveWorkerConfig, WorkerConfigError, type AuthReadyWorkerConfig, type WorkerConfig } from './config/env';
import { ApiError, Errors, serializeApiError } from './errors/apiError';
import { createLogger, type LogSink } from './logging/logger';
import { originAndCorsMiddleware } from './middleware/originAndCors';
import { LocalMemoryRateLimiter, rateLimitMiddleware, type RateLimiter } from './middleware/rateLimit';
import { requestIdMiddleware } from './middleware/requestId';
import { applySecurityHeaders, securityHeadersMiddleware } from './middleware/securityHeaders';
import { createV1Router } from './routes/v1';
import {
  resolveAuthenticatedSession,
  type BffSessionStoreFactory,
  type SupabaseAuthAdapter,
} from './services/authService';
import type { PublicClientFactory } from './services/healthService';
import type { SupabaseMfaAdapter } from './services/mfaService';
import type { LocalEmailDeliveryAdapter } from './services/localMailpitSmtp';
import type { WorkerAppEnv } from './types/context';

export interface CreateAppOptions {
  sessionResolver?: SessionResolver;
  rateLimiter?: RateLimiter;
  loginRateLimiter?: RateLimiter;
  publicClientFactory?: PublicClientFactory;
  sessionStoreFactory?: BffSessionStoreFactory;
  authAdapter?: SupabaseAuthAdapter;
  mfaAdapter?: SupabaseMfaAdapter;
  localEmailAdapter?: LocalEmailDeliveryAdapter;
  logSink?: LogSink;
}

const SELF_HANDLED_AUTH_PATHS = new Set([
  '/api/v1/auth/csrf',
  '/api/v1/auth/login',
  '/api/v1/auth/session',
  '/api/v1/auth/logout',
  '/api/v1/auth/sign-out',
  '/api/v1/session',
  '/api/v1/auth/invitations/inspect',
  '/api/v1/auth/activate',
  '/api/v1/auth/recovery/request',
  '/api/v1/auth/recovery/confirm',
  '/api/v1/webhooks/resend',
]);

/**
 * Creates the Cloudflare Worker Hono application with the complete security
 * middleware pipeline, real Phase 3A server-managed session resolution,
 * versioned `/api/v1` routes, and centralized error handling.
 */
export function createApp(options: CreateAppOptions = {}): Hono<WorkerAppEnv> {
  const app = new Hono<WorkerAppEnv>();
  const rateLimiter = options.rateLimiter ?? new LocalMemoryRateLimiter();
  const loginRateLimiter = options.loginRateLimiter ?? new LocalMemoryRateLimiter();

  // 1. Request correlation ID
  app.use('*', requestIdMiddleware());

  // 2. Security headers & default `Cache-Control: no-store`
  app.use('*', securityHeadersMiddleware());

  // 3. Server-side configuration validation & redacted structured logger
  app.use('*', async (c, next) => {
    const requestId = c.get('requestId');
    let config: WorkerConfig | null = null;
    let configErrorIssues: readonly string[] | null = null;

    try {
      config = resolveWorkerConfig(c.env);
    } catch (err) {
      if (err instanceof WorkerConfigError) {
        configErrorIssues = err.issues;
      } else {
        configErrorIssues = ['Unexpected configuration validation failure.'];
      }
    }

    const logger = createLogger(config?.logLevel ?? 'info', requestId, options.logSink);
    c.set('config', config);
    c.set('configErrorIssues', configErrorIssues);
    c.set('logger', logger);

    // Liveness stays available even if DB config is missing; readiness handles its own controlled 503.
    const path = new URL(c.req.url).pathname;
    if (!config && path !== '/api/v1/health/live' && path !== '/api/v1/health/ready') {
      logger.error('request.config_invalid', { issueCount: configErrorIssues?.length ?? 0 });
      throw Errors.notConfigured('Server configuration is incomplete.');
    }

    await next();
  });

  // 4. Trusted-origin validation & strict CORS allowlist
  app.use('*', originAndCorsMiddleware());

  // 5. Rate-limiting interface (local single-isolate limiter in dev; edge/DO in prod)
  app.use('/api/v1/*', rateLimitMiddleware(rateLimiter, 'api-v1'));

  // 6. Server-managed opaque cookie session resolution (fail-closed; ignores forged headers)
  app.use('/api/v1/*', async (c, next) => {
    if (options.sessionResolver) {
      c.set('auth', await options.sessionResolver.resolve(c.req.raw));
      await next();
      return;
    }

    const path = new URL(c.req.url).pathname;
    const config = c.get('config');

    if (
      SELF_HANDLED_AUTH_PATHS.has(path) ||
      !config ||
      !config.sessionKeyRing ||
      !config.csrfSigningSecret ||
      !config.bffSessionDbKey
    ) {
      c.set('auth', { kind: 'anonymous' });
      await next();
      return;
    }

    const rawCookie = parseCookie(c.req.header('Cookie'), sessionCookieName(config));
    if (!rawCookie) {
      c.set('auth', { kind: 'anonymous' });
      await next();
      return;
    }

    const resolved = await resolveAuthenticatedSession(
      config as AuthReadyWorkerConfig,
      rawCookie,
      c.get('requestId'),
      c.get('logger'),
      {
        touch: true,
        storeFactory: options.sessionStoreFactory,
        authAdapter: options.authAdapter,
      },
    );

    if (resolved.shouldClearCookie) {
      c.header('Set-Cookie', buildClearSessionCookie(config), { append: true });
    }
    c.set('auth', resolved.authContext);
    await next();
  });

  // Versioned API routes
  app.route(
    '/api/v1',
    createV1Router({
      publicClientFactory: options.publicClientFactory,
      authDeps: {
        loginRateLimiter,
        storeFactory: options.sessionStoreFactory,
        authAdapter: options.authAdapter,
        mfaAdapter: options.mfaAdapter,
      },
      localEmailAdapter: options.localEmailAdapter,
    }),
  );

  // Controlled 404 for unknown routes
  app.notFound((c) => {
    const requestId = c.get('requestId') ?? crypto.randomUUID();
    c.set('requestId', requestId);
    c.header('Cache-Control', 'no-store');
    applySecurityHeaders(c);
    return c.json(serializeApiError(Errors.notFound('API route not found.'), requestId), 404);
  });

  // Centralized exception handler (zero stack traces, zero SQL/env leaks)
  app.onError((err, c) => {
    const requestId = c.get('requestId') ?? crypto.randomUUID();
    c.set('requestId', requestId);
    const logger = c.get('logger') ?? createLogger('error', requestId, options.logSink);

    c.header('Cache-Control', 'no-store');
    applySecurityHeaders(c);

    if (err instanceof ApiError) {
      if (err.status >= 500) {
        logger.error('request.api_error', { status: err.status, code: err.code });
      } else {
        logger.warn('request.client_error', { status: err.status, code: err.code });
      }
      return c.json(serializeApiError(err, requestId), err.status as 400);
    }

    logger.error('request.unhandled_exception', { error: err });
    return c.json(serializeApiError(Errors.internal(), requestId), 500);
  });

  return app;
}
