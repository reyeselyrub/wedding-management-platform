import type { Context, MiddlewareHandler } from 'hono';
import type { WorkerAppEnv } from '../types/context';

/**
 * Applies strict security headers and safe default `Cache-Control: no-store`
 * to a Hono response context (used both in normal middleware and in `onError`/`notFound`).
 */
export function applySecurityHeaders(c: Context<WorkerAppEnv>): void {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

  const requestId = c.get('requestId');
  if (requestId) {
    c.header('X-Request-Id', requestId);
  }

  if (!c.res.headers.has('Cache-Control')) {
    c.header('Cache-Control', 'no-store');
  }

  const cfg = c.get('config');
  if (cfg?.appEnv === 'production') {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

export function securityHeadersMiddleware(): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    await next();
    applySecurityHeaders(c);
  };
}
