import type { MiddlewareHandler } from 'hono';
import { Errors } from '../errors/apiError';
import type { WorkerAppEnv } from '../types/context';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Constant-time UTF-8 string comparison for CSRF token validation.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i += 1) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

export type CsrfTokenVerifier = (presentedToken: string, request: Request) => Promise<boolean>;

/**
 * Reusable CSRF protection middleware for state-changing requests.
 *
 * Enforces:
 * 1. Rejects `Sec-Fetch-Site: cross-site`.
 * 2. Requires `X-CSRF-Token` header on state-changing requests.
 * 3. Delegates token validation to a session-bound verifier (implemented in Phase 3A).
 *    Defaults to fail-closed if no verifier is provided.
 */
export function requireCsrfProtection(verifier?: CsrfTokenVerifier): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!STATE_CHANGING_METHODS.has(method)) {
      await next();
      return;
    }

    const secFetchSite = c.req.header('Sec-Fetch-Site')?.trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      throw Errors.forbidden('Cross-site state-changing requests are not permitted.');
    }

    const presentedToken = c.req.header('X-CSRF-Token')?.trim() ?? '';
    if (!presentedToken || !verifier) {
      throw Errors.forbidden('Valid CSRF token is required.');
    }

    const valid = await verifier(presentedToken, c.req.raw);
    if (!valid) {
      throw Errors.forbidden('Invalid CSRF token.');
    }

    await next();
  };
}
