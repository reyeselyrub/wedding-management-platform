import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import type { PublicClientFactory } from '../services/healthService';
import { getPublicWeddingBySlug } from '../services/publicWeddingService';
import type { WorkerAppEnv } from '../types/context';

/**
 * Handles `GET /api/v1/public/weddings/:slug`.
 * Rejects arbitrary query parameters (e.g. `?select=*`, `?fields=...`) to
 * prevent unrestricted filtering or field selection.
 */
export function createPublicWeddingHandler(clientFactory?: PublicClientFactory) {
  return async (c: Context<WorkerAppEnv>) => {
    const queryEntries = Array.from(new URL(c.req.url).searchParams.keys());
    if (queryEntries.length > 0) {
      throw Errors.validation('Query parameters are not permitted on this endpoint.', {
        query: 'Unexpected query parameters.',
      });
    }

    const slug = c.req.param('slug') ?? '';
    const site = await getPublicWeddingBySlug(slug, c.get('config'), c.get('logger'), clientFactory);

    // Public 200 projection may be briefly cached at the edge; private/error responses remain `no-store`.
    c.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=30');
    return c.json(
      {
        data: site,
        requestId: c.get('requestId'),
      },
      200,
    );
  };
}
