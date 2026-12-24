import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import type { WorkerAppEnv } from '../types/context';

/**
 * Representative protected endpoint (`GET /api/v1/dashboard/me`).
 *
 * Protected by `requireAuthenticated()` and `requireAal2()`.
 * Enforces live active wedding membership so revoked users cannot access
 * protected wedding endpoints even with a valid AAL2 BFF cookie.
 */
export function handleDashboardMe(c: Context<WorkerAppEnv>): Response {
  c.header('Cache-Control', 'no-store');
  const auth = c.get('auth');
  if (auth.kind !== 'authenticated') {
    throw Errors.unauthenticated();
  }
  if (auth.principal.aal !== 'aal2') {
    throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
  }
  if (!auth.principal.weddingId) {
    throw Errors.forbidden('You do not have an active wedding membership.');
  }

  return c.json(
    {
      user: {
        id: auth.principal.userId,
        name: auth.principal.fullName,
        email: auth.principal.email,
        role: auth.principal.role,
      },
      aal: auth.principal.aal,
      activeWeddingId: auth.principal.weddingId,
      role: auth.principal.role,
      permissions: auth.principal.permissions,
      memberships: auth.principal.memberships,
      requestId: c.get('requestId'),
    },
    200,
  );
}

/**
 * Explicit fail-closed handler for future unimplemented business endpoints (Phases 4–7).
 * Never fabricates success responses or falls back to mock data.
 */
export function handleNotImplemented(featureLabel: string) {
  return (c: Context<WorkerAppEnv>): Response => {
    c.header('Cache-Control', 'no-store');
    throw Errors.notImplemented(`${featureLabel} is not yet connected in this release.`);
  };
}
