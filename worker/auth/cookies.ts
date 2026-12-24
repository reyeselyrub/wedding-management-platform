import type { WorkerConfig } from '../config/env';

/**
 * Browser cookie builder & parser for opaque BFF sessions, pre-login CSRF,
 * and completely isolated guest-access invitation sessions.
 *
 * Security invariants:
 * - Production ALWAYS uses `__Host-` prefix + `Secure` + `HttpOnly` + `Path=/`
 *   + NO `Domain` attribute (host-only binding).
 * - Administrative BFF sessions (`wedding_session_dev` / `__Host-wedding_session`)
 *   and guest invitation sessions (`wedding_guest_session_dev` /
 *   `__Host-wedding_guest_session`) use completely separate cookie names and
 *   separate database tables/roles; neither can ever substitute for the other.
 * - Cookies carry ONLY opaque CSPRNG session identifiers (never JWTs,
 *   passwords, roles, permissions, or guest PII).
 */

export const PROD_SESSION_COOKIE_NAME = '__Host-wedding_session';
export const DEV_SESSION_COOKIE_NAME = 'wedding_session_dev';

export const PROD_PRE_CSRF_COOKIE_NAME = '__Host-wedding_csrf_pre';
export const DEV_PRE_CSRF_COOKIE_NAME = 'wedding_csrf_pre_dev';

export const PROD_GUEST_SESSION_COOKIE_NAME = '__Host-wedding_guest_session';
export const DEV_GUEST_SESSION_COOKIE_NAME = 'wedding_guest_session_dev';

export function sessionCookieName(config: WorkerConfig): string {
  return config.appEnv === 'production' ? PROD_SESSION_COOKIE_NAME : DEV_SESSION_COOKIE_NAME;
}

export function preLoginCsrfCookieName(config: WorkerConfig): string {
  return config.appEnv === 'production' ? PROD_PRE_CSRF_COOKIE_NAME : DEV_PRE_CSRF_COOKIE_NAME;
}

export function guestSessionCookieName(config: WorkerConfig): string {
  return config.appEnv === 'production' ? PROD_GUEST_SESSION_COOKIE_NAME : DEV_GUEST_SESSION_COOKIE_NAME;
}

export function parseCookie(cookieHeader: string | undefined, targetName: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === targetName) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export function buildSetSessionCookie(config: WorkerConfig, opaqueSessionId: string): string {
  const isProd = config.appEnv === 'production';
  const name = sessionCookieName(config);
  const parts = [
    `${name}=${opaqueSessionId}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${config.sessionAbsoluteLifetimeSeconds}`,
  ];
  if (isProd) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(config: WorkerConfig): string {
  const isProd = config.appEnv === 'production';
  const name = sessionCookieName(config);
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isProd) parts.push('Secure');
  return parts.join('; ');
}

export function buildSetPreLoginCsrfCookie(config: WorkerConfig, signedCookieValue: string): string {
  const isProd = config.appEnv === 'production';
  const name = preLoginCsrfCookieName(config);
  const parts = [
    `${name}=${signedCookieValue}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=900',
  ];
  if (isProd) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearPreLoginCsrfCookie(config: WorkerConfig): string {
  const isProd = config.appEnv === 'production';
  const name = preLoginCsrfCookieName(config);
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isProd) parts.push('Secure');
  return parts.join('; ');
}

export function buildSetGuestSessionCookie(
  config: WorkerConfig,
  opaqueGuestSessionId: string,
  maxAgeSeconds: number,
): string {
  const isProd = config.appEnv === 'production';
  const name = guestSessionCookieName(config);
  const clampedMaxAge = Math.max(60, Math.min(Math.floor(maxAgeSeconds), config.guestSessionTtlSeconds));
  const parts = [
    `${name}=${opaqueGuestSessionId}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${clampedMaxAge}`,
  ];
  if (isProd) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearGuestSessionCookie(config: WorkerConfig): string {
  const isProd = config.appEnv === 'production';
  const name = guestSessionCookieName(config);
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isProd) parts.push('Secure');
  return parts.join('; ');
}
