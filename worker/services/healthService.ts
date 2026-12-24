import type { WorkerConfig } from '../config/env';
import { createPublicSupabaseClient, type TypedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';

export interface LivenessPayload {
  readonly status: 'ok';
  readonly requestId: string;
}

export interface ReadinessPayload {
  readonly status: 'ready';
  readonly checks: {
    readonly config: 'ok';
    readonly database: 'ok';
  };
  readonly requestId: string;
}

export type PublicClientFactory = (config: WorkerConfig) => TypedSupabaseClient;

export function getLivenessStatus(requestId: string): LivenessPayload {
  return {
    status: 'ok',
    requestId,
  };
}

/**
 * Verifies required server configuration and live PostgreSQL connectivity via
 * the least-privilege `anon` RPC (`public.get_public_wedding_site`).
 * Never uses `service_role`, never reads private guest data, and never exposes
 * raw SQL/PostgREST error text to clients.
 */
export async function checkReadiness(
  config: WorkerConfig | null,
  requestId: string,
  logger: Logger,
  clientFactory: PublicClientFactory = createPublicSupabaseClient,
): Promise<ReadinessPayload> {
  if (!config) {
    logger.error('readiness.config_invalid');
    throw Errors.notConfigured('Server configuration is incomplete.');
  }

  try {
    const supabase = clientFactory(config);
    const { error } = await supabase.rpc('get_public_wedding_site', {
      p_slug: '__readiness_probe__',
    });

    if (error) {
      logger.error('readiness.database_error', { errorCode: error.code ?? 'unknown' });
      throw Errors.dependencyUnavailable('Database connectivity check failed.');
    }

    return {
      status: 'ready',
      checks: {
        config: 'ok',
        database: 'ok',
      },
      requestId,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'ApiError') {
      throw err;
    }
    logger.error('readiness.database_unreachable', { error: err });
    throw Errors.dependencyUnavailable('Database connectivity check failed.');
  }
}
