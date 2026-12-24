import { createApp } from './app';
import { resolveWorkerConfig, type WorkerBindings } from './config/env';
import { createLogger } from './logging/logger';
import { processDueEmailJobs } from './services/emailDispatchService';

/**
 * Cloudflare Worker BFF entry point.
 *
 * Exposes:
 * - `fetch`: Hono HTTP API application (`/api/v1/*`)
 * - `scheduled`: Bounded transactional email outbox dispatcher ready for
 *   Phase 7B Cloudflare Cron Triggers (inactive until configured in Phase 7B).
 */
const app = createApp();

export default {
  fetch(request: Request, env: WorkerBindings, ctx: ExecutionContext): Response | Promise<Response> {
    return app.fetch(request, env, ctx);
  },

  scheduled(_controller: ScheduledController, env: WorkerBindings, ctx: ExecutionContext): void {
    const requestId = `cron-${crypto.randomUUID().slice(0, 8)}`;
    const logger = createLogger('info', requestId);

    ctx.waitUntil(
      (async () => {
        try {
          const config = resolveWorkerConfig(env);
          if (config.emailProvider === 'disabled' || !config.emailDispatchDbKey) {
            logger.info('email.scheduled_dispatch_skipped', {
              provider: config.emailProvider,
            });
            return;
          }
          const summary = await processDueEmailJobs(config, { logger });
          logger.info('email.scheduled_dispatch_completed', {
            claimedCount: summary.claimedCount,
            acceptedCount: summary.acceptedCount,
            cancelledCount: summary.cancelledCount,
            temporarilyFailedCount: summary.temporarilyFailedCount,
            permanentlyFailedCount: summary.permanentlyFailedCount,
            unknownOutcomeCount: summary.unknownOutcomeCount,
            providerMode: summary.providerMode,
          });
        } catch (err) {
          logger.error('email.scheduled_dispatch_failed', { error: err });
        }
      })(),
    );
  },
} satisfies ExportedHandler<WorkerBindings>;
