import type { WorkerConfig } from '../config/env';
import { createPublicSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import { weddingSlugSchema, zodFieldErrors } from '../schemas/common';
import { publicWeddingSiteSchema, type PublicWeddingSite } from '../schemas/publicWedding';
import type { PublicClientFactory } from './healthService';

/**
 * Retrieves the strictly restricted public projection of a wedding website.
 *
 * Security invariants:
 * - Validates `slug` strictly before hitting the database (`400 VALIDATION`).
 * - Queries PostgreSQL exclusively via `public.get_public_wedding_site(p_slug)`
 *   using the `anon` client (preserves all Phase 2B RLS and grants).
 * - Private weddings (`is_public = false`) and nonexistent slugs both return `NULL`
 *   from PostgreSQL and map to the exact same `404 NOT_FOUND` response, preventing
 *   private wedding enumeration.
 * - Validates and strips output through `publicWeddingSiteSchema` as defense in depth.
 */
export async function getPublicWeddingBySlug(
  rawSlug: string,
  config: WorkerConfig | null,
  logger: Logger,
  clientFactory: PublicClientFactory = createPublicSupabaseClient,
): Promise<PublicWeddingSite> {
  if (!config) {
    logger.error('public_wedding.config_invalid');
    throw Errors.notConfigured('Server configuration is incomplete.');
  }

  const parsedSlug = weddingSlugSchema.safeParse(rawSlug);
  if (!parsedSlug.success) {
    throw Errors.validation('Invalid wedding identifier.', zodFieldErrors(parsedSlug.error.issues));
  }

  let data: unknown;
  try {
    const supabase = clientFactory(config);
    const result = await supabase.rpc('get_public_wedding_site', {
      p_slug: parsedSlug.data,
    });

    if (result.error) {
      logger.error('public_wedding.database_error', { errorCode: result.error.code ?? 'unknown' });
      throw Errors.dependencyUnavailable('Unable to load wedding content right now.');
    }

    data = result.data;
  } catch (err) {
    if (err instanceof Error && err.name === 'ApiError') {
      throw err;
    }
    logger.error('public_wedding.database_unreachable', { error: err });
    throw Errors.dependencyUnavailable('Unable to load wedding content right now.');
  }

  if (data === null || data === undefined) {
    throw Errors.notFound('Wedding site not found.');
  }

  const parsedProjection = publicWeddingSiteSchema.safeParse(data);
  if (!parsedProjection.success) {
    logger.error('public_wedding.invalid_projection_shape', {
      issueCount: parsedProjection.error.issues.length,
    });
    throw Errors.internal('Unable to serialize public wedding content.');
  }

  return parsedProjection.data;
}
