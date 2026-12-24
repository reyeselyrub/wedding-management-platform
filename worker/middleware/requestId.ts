import type { MiddlewareHandler } from 'hono';
import type { WorkerAppEnv } from '../types/context';

/**
 * Generates a fresh CSPRNG request identifier for every incoming request
 * and echoes it in `X-Request-Id`. Never trusts unvalidated client headers.
 */
export function requestIdMiddleware(): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set('requestId', requestId);
    await next();
    c.header('X-Request-Id', requestId);
  };
}
