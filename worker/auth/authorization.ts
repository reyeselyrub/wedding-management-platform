import type { MiddlewareHandler } from 'hono';
import { Errors } from '../errors/apiError';
import type { WorkerAppEnv } from '../types/context';
import type { AuthContext, Permission, WeddingRole } from './types';

/**
 * Server-side 5-role x 8-permission matrix matching `src/domain/permissions.ts`
 * and PostgreSQL `app_security.has_permission(wedding_id, permission)`.
 */
export const ROLE_PERMISSIONS: Readonly<Record<WeddingRole, readonly Permission[]>> = Object.freeze({
  owner: Object.freeze<Permission[]>([
    'guests.manage',
    'rsvps.manage',
    'seating.manage',
    'website.edit',
    'communications.send',
    'data.export',
    'users.manage',
    'settings.manage',
  ]),
  partner: Object.freeze<Permission[]>([
    'guests.manage',
    'rsvps.manage',
    'seating.manage',
    'website.edit',
    'communications.send',
    'data.export',
    'users.manage',
  ]),
  planner: Object.freeze<Permission[]>([
    'guests.manage',
    'rsvps.manage',
    'seating.manage',
    'website.edit',
    'communications.send',
    'data.export',
  ]),
  coordinator: Object.freeze<Permission[]>(['rsvps.manage', 'seating.manage', 'data.export']),
  viewer: Object.freeze<Permission[]>([]),
});

export function roleHasPermission(role: WeddingRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Verifies a request's resolved principal matches a target wedding tenant.
 * Never trusts client-supplied `weddingId` as proof of authorization.
 */
export function assertTenantAccess(auth: AuthContext, targetWeddingId: string): void {
  if (auth.kind !== 'authenticated') {
    throw Errors.unauthenticated();
  }
  if (auth.principal.aal !== 'aal2') {
    throw Errors.forbidden('Multi-factor authentication (AAL2) is required.');
  }
  if (auth.principal.weddingId !== targetWeddingId) {
    throw Errors.forbidden('Access to the requested wedding tenant is denied.');
  }
}

/**
 * Fail-closed authentication gate. Rejects anonymous requests AND any forged
 * client headers (because `auth` is only ever populated by the verified
 * server-side SessionResolver).
 */
export function requireAuthenticated(): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') {
      throw Errors.unauthenticated();
    }
    await next();
  };
}

/**
 * Enforces mandatory TOTP MFA (AAL2) for ALL five dashboard roles
 * (owner, partner, planner, coordinator, viewer).
 */
export function requireAal2(): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') {
      throw Errors.unauthenticated();
    }
    if (auth.principal.aal !== 'aal2') {
      throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
    }
    await next();
  };
}

/**
 * Enforces authenticated + AAL2 + verified role permission.
 */
export function requirePermission(permission: Permission): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') {
      throw Errors.unauthenticated();
    }
    if (auth.principal.aal !== 'aal2') {
      throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
    }
    if (!roleHasPermission(auth.principal.role, permission)) {
      throw Errors.forbidden(`Missing required permission: ${permission}.`);
    }
    await next();
  };
}
