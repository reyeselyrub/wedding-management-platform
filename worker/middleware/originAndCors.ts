import type { MiddlewareHandler } from 'hono';
import { Errors } from '../errors/apiError';
import type { WorkerAppEnv } from '../types/context';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Trusted-origin validation and strict CORS allowlist middleware.
 *
 * Security invariants:
 * - Never reflects untrusted `Origin` values and never emits `Access-Control-Allow-Origin: *`.
 * - Rejects requests carrying an untrusted `Origin` header with `403 FORBIDDEN`.
 * - Rejects cross-site mutating requests (`Sec-Fetch-Site: cross-site`) with `403 FORBIDDEN`.
 */
export function originAndCorsMiddleware(): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const config = c.get('config');
    const origin = c.req.header('Origin')?.trim() ?? '';
    const secFetchSite = c.req.header('Sec-Fetch-Site')?.trim().toLowerCase() ?? '';
    const method = c.req.method.toUpperCase();

    if (MUTATING_METHODS.has(method) && secFetchSite === 'cross-site') {
      throw Errors.forbidden('Cross-site state-changing requests are not permitted.');
    }

    if (origin) {
      const allowed = config !== null && config.trustedOrigins.includes(origin);
      if (!allowed) {
        throw Errors.forbidden('Request origin is not trusted.');
      }

      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin');

      if (method === 'OPTIONS') {
        c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        c.header('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token, X-Guest-CSRF-Token, Idempotency-Key');
        c.header('Access-Control-Max-Age', '600');
        c.header('Cache-Control', 'no-store');
        return c.body(null, 204);
      }
    } else if (method === 'OPTIONS') {
      // Preflight without a trusted Origin is denied.
      throw Errors.forbidden('Origin header is required for CORS preflight requests.');
    }

    await next();
  };
}
