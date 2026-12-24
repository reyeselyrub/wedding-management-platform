import type { MiddlewareHandler } from 'hono';
import { Errors } from '../errors/apiError';
import type { WorkerAppEnv } from '../types/context';

/**
 * Rate-limiting interface and local-development in-memory implementation.
 *
 * IMPORTANT SECURITY DISTINCTION:
 * - `LocalMemoryRateLimiter` is strictly for local development and single-isolate
 *   testing. It does NOT provide globally consistent rate limiting across
 *   distributed Cloudflare edge isolates.
 * - Production deployments MUST enforce edge rate limiting via Cloudflare WAF
 *   Rate Limiting Rules and/or Durable Object token buckets.
 */

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetEpochSeconds: number;
  readonly scope: 'local-isolate-memory' | 'distributed';
}

export interface RateLimiter {
  check(key: string, maxRequests: number, windowMs: number, nowMs?: number): Promise<RateLimitDecision>;
}

interface WindowBucket {
  count: number;
  resetAtMs: number;
}

export class LocalMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, WindowBucket>();
  private readonly maxTrackedKeys: number;

  constructor(maxTrackedKeys = 5_000) {
    this.maxTrackedKeys = maxTrackedKeys;
  }

  async check(key: string, maxRequests: number, windowMs: number, nowMs = Date.now()): Promise<RateLimitDecision> {
    const existing = this.buckets.get(key);
    let bucket: WindowBucket;

    if (!existing || existing.resetAtMs <= nowMs) {
      if (this.buckets.size >= this.maxTrackedKeys) {
        this.pruneExpired(nowMs);
      }
      bucket = { count: 0, resetAtMs: nowMs + windowMs };
      this.buckets.set(key, bucket);
    } else {
      bucket = existing;
    }

    bucket.count += 1;
    const allowed = bucket.count <= maxRequests;
    const remaining = Math.max(0, maxRequests - bucket.count);

    return {
      allowed,
      limit: maxRequests,
      remaining,
      resetEpochSeconds: Math.ceil(bucket.resetAtMs / 1000),
      scope: 'local-isolate-memory',
    };
  }

  private pruneExpired(nowMs: number): void {
    for (const [k, b] of this.buckets.entries()) {
      if (b.resetAtMs <= nowMs) {
        this.buckets.delete(k);
      }
    }
  }
}

/**
 * Derives a rate-limit client key without trusting spoofable `X-Forwarded-For` headers.
 * In Cloudflare production, `CF-Connecting-IP` is set exclusively by Cloudflare's edge.
 */
export function resolveRateLimitKey(request: Request, isProduction: boolean, bucketName: string): string {
  const cfIp = isProduction ? request.headers.get('CF-Connecting-IP')?.trim() : undefined;
  const clientKey = cfIp && cfIp.length > 0 ? cfIp : 'local-client';
  return `${bucketName}:${clientKey}`;
}

export function rateLimitMiddleware(
  limiter: RateLimiter,
  bucketName: string,
  overrides?: { maxRequests?: number; windowMs?: number },
): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const config = c.get('config');
    const maxRequests = overrides?.maxRequests ?? config?.rateLimitMaxRequests ?? 60;
    const windowMs = overrides?.windowMs ?? config?.rateLimitWindowMs ?? 60_000;
    const key = resolveRateLimitKey(c.req.raw, config?.appEnv === 'production', bucketName);

    const decision = await limiter.check(key, maxRequests, windowMs);
    c.header('X-RateLimit-Limit', String(decision.limit));
    c.header('X-RateLimit-Remaining', String(decision.remaining));
    c.header('X-RateLimit-Reset', String(decision.resetEpochSeconds));

    if (!decision.allowed) {
      throw Errors.rateLimited();
    }

    await next();
  };
}
