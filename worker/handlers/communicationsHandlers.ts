import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  communicationKindSchema,
  dispatchRequestSchema,
  liftSuppressionRequestSchema,
  listEmailsQuerySchema,
  previewEmailRequestSchema,
  sendEmailRequestSchema,
  sendTestEmailRequestSchema,
  upsertEmailTemplateSchema,
} from '../schemas/communications';
import {
  cancelCommunication,
  liftSuppression,
  listCommunicationHistory,
  listEmailTemplates,
  listSuppressions,
  previewCommunication,
  retryCommunication,
  sendOrScheduleCommunication,
  sendTestCommunication,
  upsertEmailTemplate,
} from '../services/communicationsService';
import { processDueEmailJobs, processSignedResendWebhook } from '../services/emailDispatchService';
import { MAX_WEBHOOK_BODY_BYTES } from '../services/resendWebhook';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

export function createGetCommunicationConfigHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    return c.json(
      {
        providerMode: config.emailProvider,
        appEnv: config.appEnv,
        deliveryConfigured: config.emailProvider === 'resend' || config.emailProvider === 'local_mailpit',
        localCaptureOnly: config.emailProvider === 'local_mailpit',
        fromAddress: config.emailFromAddress,
        fromName: config.emailFromName,
      },
      200,
    );
  };
}

export function createListEmailsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listEmailsQuerySchema.safeParse({
      status: url.searchParams.get('status') ?? undefined,
      kind: url.searchParams.get('kind') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid email history filter.', zodFieldErrors(parsed.error.issues));
    }

    const history = await listCommunicationHistory(config, auth.principal, parsed.data);
    return c.json(history, 200);
  };
}

export function createPreviewEmailHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = previewEmailRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid email preview request.', zodFieldErrors(parsed.error.issues));
    }

    const preview = await previewCommunication(config, auth.principal, parsed.data);
    return c.json(preview, 200);
  };
}

export function createSendEmailHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = sendEmailRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid send email request.', zodFieldErrors(parsed.error.issues));
    }

    const res = await sendOrScheduleCommunication(
      config,
      auth.principal,
      parsed.data,
      c.req.header('Idempotency-Key') ?? undefined,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(res, res.idempotentReplay ? 200 : 201);
  };
}

export function createSendTestEmailHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = sendTestEmailRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Enter a valid email address.', zodFieldErrors(parsed.error.issues));
    }

    const res = await sendTestCommunication(config, auth.principal, parsed.data, c.get('requestId'), c.get('logger'));
    return c.json(res, 201);
  };
}

export function createListEmailTemplatesHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const templates = await listEmailTemplates(config, auth.principal);
    return c.json(templates, 200);
  };
}

export function createUpsertEmailTemplateHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const kindParsed = communicationKindSchema.safeParse(c.req.param('kind'));
    if (!kindParsed.success) throw Errors.notFound('Unsupported email template kind.');

    const bodyParsed = upsertEmailTemplateSchema.safeParse(c.get('parsedJsonBody'));
    if (!bodyParsed.success) {
      throw Errors.validation('Invalid template payload.', zodFieldErrors(bodyParsed.error.issues));
    }

    const saved = await upsertEmailTemplate(config, auth.principal, kindParsed.data, bodyParsed.data, c.get('requestId'));
    return c.json(saved, 200);
  };
}

export function createCancelEmailHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('targetId'));
    if (!idParsed.success) throw Errors.validation('Invalid communication identifier.');

    const res = await cancelCommunication(config, auth.principal, idParsed.data, c.get('requestId'));
    return c.json(res, 200);
  };
}

export function createRetryEmailHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('deliveryId'));
    if (!idParsed.success) throw Errors.validation('Invalid email delivery identifier.');

    const res = await retryCommunication(config, auth.principal, idParsed.data, c.get('requestId'), c.get('logger'));
    return c.json(res, 200);
  };
}

export function createDispatchDueEmailsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    if (!auth.principal.weddingId) {
      throw Errors.forbidden('Active wedding membership required.');
    }

    const rawBody = c.get('parsedJsonBody') ?? {};
    const parsed = dispatchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw Errors.validation('Invalid dispatch options.', zodFieldErrors(parsed.error.issues));
    }

    const summary = await processDueEmailJobs(config, {
      weddingId: auth.principal.weddingId,
      batchSize: parsed.data.batchSize,
      logger: c.get('logger'),
    });
    return c.json(summary, 200);
  };
}

export function createListSuppressionsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const list = await listSuppressions(config, auth.principal);
    return c.json(list, 200);
  };
}

export function createLiftSuppressionHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = liftSuppressionRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Valid email address required.', zodFieldErrors(parsed.error.issues));
    }

    const res = await liftSuppression(config, auth.principal, parsed.data.email);
    return c.json(res, 200);
  };
}

/**
 * Signed Resend Webhook Receiver (`POST /api/v1/webhooks/resend`).
 * - Does NOT require browser session cookies or browser CSRF tokens.
 * - Verifies exact raw request body against `svix-id`, `svix-timestamp`, and
 *   `svix-signature` using `RESEND_WEBHOOK_SECRET` (HMAC-SHA256).
 */
export function createResendWebhookHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const contentLengthHeader = c.req.header('Content-Length');
    if (contentLengthHeader) {
      const declaredBytes = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_WEBHOOK_BODY_BYTES) {
        throw Errors.payloadTooLarge('Webhook payload exceeds maximum allowed size.');
      }
    }

    const rawBody = await c.req.text();
    const result = await processSignedResendWebhook(config, {
      rawBody,
      svixId: c.req.header('svix-id') ?? null,
      svixTimestamp: c.req.header('svix-timestamp') ?? null,
      svixSignature: c.req.header('svix-signature') ?? null,
      logger: c.get('logger'),
    });

    return c.json(result, 200);
  };
}
