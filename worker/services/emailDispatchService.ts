import type { WorkerConfig } from '../config/env';
import { buildCanonicalInvitationUrl, decryptInvitationToken } from '../crypto/invitationCrypto';
import { createEmailDispatchSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import {
  resendWebhookPayloadSchema,
  type CommunicationKind,
} from '../schemas/communications';
import {
  computeRetryBackoffSeconds,
  RESEND_IDEMPOTENCY_WINDOW_MS,
  resolveEmailProvider,
  type EmailProvider,
} from './emailProvider';
import { renderBrandedEmail } from './emailTemplates';
import { MAX_WEBHOOK_BODY_BYTES, verifySvixWebhookSignature } from './resendWebhook';

/**
 * Phase 7A Transactional Outbox Dispatcher & Signed Resend Webhook Processor.
 *
 * Concurrency & Reliability Invariants:
 * - Executes database operations strictly through the least-privilege
 *   `email_dispatch_manager` role (`EMAIL_DISPATCH_DB_KEY`).
 * - Never holds a database transaction open during SMTP/HTTP provider I/O:
 *   1. TX 1: `claim_due_email_jobs` (`SELECT ... FOR UPDATE SKIP LOCKED`)
 *      acquires bounded lease & increments monotonic `fencing_token`.
 *   2. Volatile memory: revalidates recipient suppression, RSVP eligibility,
 *      and invitation validity; decrypts invitation token only at dispatch
 *      time; renders safe HTML+text; sends via configured `EmailProvider`.
 *   3. TX 2: `complete_email_job_attempt(id, fencingToken, ...)` persists
 *      authoritative outcome atomically (rejecting stale leases with 40001).
 */

interface ClaimedEmailJob {
  id: string;
  weddingId: string;
  batchId: string;
  householdId: string | null;
  invitationId: string | null;
  kind: string;
  audience: string | null;
  subject: string;
  recipientEmail: string;
  replyToEmail: string | null;
  idempotencyKey: string | null;
  providerMode: string;
  attemptCount: number;
  maxAttempts: number;
  fencingToken: number;
  scheduledFor: string;
  createdAt: string;
  renderContext: Record<string, unknown> | null;
  suppressed: boolean;
  householdHasRsvp: boolean;
  invitationValid: boolean;
  invitationCiphertext: string | null;
  invitationNonce: string | null;
  invitationKeyVersion: number | null;
  householdName: string | null;
  householdSalutation: string | null;
  coupleNames: string | null;
  weddingCity: string | null;
  weddingTimeZone: string | null;
  rsvpDeadline: string | null;
  customTemplateSubject: string | null;
  customTemplateBody: string | null;
}

export interface DispatchBatchSummary {
  readonly workerId: string;
  readonly claimedCount: number;
  readonly acceptedCount: number;
  readonly cancelledCount: number;
  readonly temporarilyFailedCount: number;
  readonly permanentlyFailedCount: number;
  readonly unknownOutcomeCount: number;
  readonly providerMode: string;
}

function formatDateForEmail(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function normalizeCommunicationKind(raw: string): CommunicationKind {
  const valid: readonly CommunicationKind[] = [
    'invitation',
    'invitation_reminder',
    'rsvp_deadline',
    'rsvp_confirmation',
    'rsvp_update',
    'wedding_week',
    'announcement',
    'schedule_update',
    'venue_update',
    'thank_you',
    'owner_rsvp_alert',
  ];
  return (valid.includes(raw as CommunicationKind) ? raw : 'announcement') as CommunicationKind;
}

export async function processDueEmailJobs(
  config: WorkerConfig,
  options: {
    weddingId?: string;
    batchSize?: number;
    workerId?: string;
    providerOverride?: EmailProvider;
    logger?: Logger;
  } = {},
): Promise<DispatchBatchSummary> {
  const workerId = options.workerId ?? `disp-${crypto.randomUUID().slice(0, 8)}`;
  const provider = options.providerOverride ?? resolveEmailProvider(config);

  if (!provider) {
    return {
      workerId,
      claimedCount: 0,
      acceptedCount: 0,
      cancelledCount: 0,
      temporarilyFailedCount: 0,
      permanentlyFailedCount: 0,
      unknownOutcomeCount: 0,
      providerMode: 'disabled',
    };
  }

  const dispatchClient = createEmailDispatchSupabaseClient(config);
  const { data: claimedData, error: claimErr } = await dispatchClient.rpc('claim_due_email_jobs', {
    p_worker_id: workerId,
    p_batch_size: options.batchSize ?? config.emailDispatchBatchSize,
    p_lease_seconds: config.emailDispatchLeaseSeconds,
    p_wedding_id: options.weddingId ?? undefined,
  });

  if (claimErr) {
    throw Errors.dependencyUnavailable('Unable to claim due email jobs from outbox.');
  }

  const jobs = Array.isArray(claimedData) ? (claimedData as unknown as ClaimedEmailJob[]) : [];
  let acceptedCount = 0;
  let cancelledCount = 0;
  let temporarilyFailedCount = 0;
  let permanentlyFailedCount = 0;
  let unknownOutcomeCount = 0;

  for (const job of jobs) {
    // 1. Re-verify suppression at dispatch time
    if (job.suppressed) {
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: 'cancelled',
        p_failure_code: 'RECIPIENT_SUPPRESSED',
        p_error_reason: 'Recipient address is suppressed due to a prior bounce or complaint.',
        p_provider_mode: provider.mode,
      });
      cancelledCount += 1;
      continue;
    }

    // 2. Pending-RSVP reminder eligibility re-check (never send outdated reminder to responded household!)
    if (
      (job.kind === 'rsvp_deadline' || job.kind === 'invitation_reminder') &&
      job.audience === 'pending' &&
      job.householdHasRsvp
    ) {
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: 'cancelled',
        p_failure_code: 'ALREADY_RESPONDED',
        p_error_reason: 'Household already submitted an RSVP before reminder dispatch.',
        p_provider_mode: provider.mode,
      });
      cancelledCount += 1;
      continue;
    }

    // 3. Verify invitation is still active & non-revoked before dispatching invitation-linked email
    if (job.invitationId && !job.invitationValid) {
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: 'cancelled',
        p_failure_code: 'INVITATION_INVALID',
        p_error_reason: 'Associated household invitation is revoked or expired.',
        p_provider_mode: provider.mode,
      });
      cancelledCount += 1;
      continue;
    }

    // 4. Resolve canonical invitation URL strictly in volatile memory at dispatch time
    let invitationLink: string | undefined;
    if (
      job.invitationId &&
      job.householdId &&
      job.invitationCiphertext &&
      job.invitationNonce &&
      job.invitationKeyVersion &&
      config.invitationKeyRing &&
      config.publicAppOrigin
    ) {
      try {
        const rawToken = await decryptInvitationToken(
          {
            tokenCiphertextB64: job.invitationCiphertext,
            tokenNonceB64: job.invitationNonce,
            keyVersion: job.invitationKeyVersion,
          },
          config.invitationKeyRing,
          {
            weddingId: job.weddingId,
            householdId: job.householdId,
            invitationId: job.invitationId,
          },
        );
        invitationLink = buildCanonicalInvitationUrl(config.publicAppOrigin, rawToken);
      } catch {
        await dispatchClient.rpc('complete_email_job_attempt', {
          p_delivery_id: job.id,
          p_fencing_token: job.fencingToken,
          p_next_status: 'permanently_failed',
          p_failure_code: 'INVITATION_DECRYPT_FAILED',
          p_error_reason: 'Could not decrypt household invitation link at dispatch time.',
          p_provider_mode: provider.mode,
        });
        permanentlyFailedCount += 1;
        continue;
      }
    }

    // 5. Render safe HTML + plain-text content
    const ctx = job.renderContext ?? {};
    const kind = normalizeCommunicationKind(
      typeof ctx.templateKind === 'string' ? ctx.templateKind : job.kind,
    );
    const coupleNames = job.coupleNames?.trim() || 'Your Wedding Hosts';
    const timeZone = job.weddingTimeZone?.trim() || 'UTC';
    const customSubject =
      (typeof ctx.customSubject === 'string' && ctx.customSubject.trim()) ||
      job.customTemplateSubject ||
      job.subject;
    const customBody =
      (typeof ctx.customBody === 'string' && ctx.customBody.trim()) ||
      job.customTemplateBody ||
      undefined;

    let rendered: { subject: string; textBody: string; htmlBody: string };
    try {
      rendered = renderBrandedEmail({
        kind,
        customSubject:
          job.kind === 'test' && !customSubject.startsWith('[Test]')
            ? `[Test] ${customSubject}`
            : customSubject,
        customBody,
        localTestNotice: provider.mode === 'local_mailpit',
        variables: {
          salutation: job.householdSalutation?.trim() || job.householdName?.trim() || 'Friend',
          coupleNames,
          weddingCity: job.weddingCity?.trim() || 'our celebration',
          weddingDate:
            typeof ctx.weddingDate === 'string' && ctx.weddingDate
              ? ctx.weddingDate
              : formatDateForEmail(job.rsvpDeadline, timeZone),
          rsvpDeadline: formatDateForEmail(job.rsvpDeadline, timeZone) || 'soon',
          invitationLink,
          rsvpSummary: typeof ctx.rsvpSummary === 'string' ? ctx.rsvpSummary : undefined,
          announcementNote: typeof ctx.announcementNote === 'string' ? ctx.announcementNote : undefined,
          dashboardLink: config.publicAppOrigin ? `${config.publicAppOrigin}/dashboard` : undefined,
        },
      });
    } catch (err) {
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: 'permanently_failed',
        p_failure_code: 'TEMPLATE_RENDER_ERROR',
        p_error_reason: err instanceof Error ? err.message.slice(0, 240) : 'Template rendering failed.',
        p_provider_mode: provider.mode,
      });
      permanentlyFailedCount += 1;
      continue;
    }

    // 6. Execute provider send OUTSIDE any database transaction
    const idempotencyKey = job.idempotencyKey ?? `delivery:${job.id}`;
    const sendResult = await provider.send({
      deliveryId: job.id,
      idempotencyKey,
      fromDisplayName: `${coupleNames} via ${config.emailFromName}`,
      fromAddress: config.emailFromAddress,
      to: job.recipientEmail,
      replyTo: config.emailReplyToPolicy === 'none' ? undefined : (job.replyToEmail ?? undefined),
      subject: rendered.subject,
      textBody: rendered.textBody,
      htmlBody: rendered.htmlBody,
      weddingId: job.weddingId,
      kind: job.kind,
    });

    // 7. Persist fenced outcome atomically
    if (sendResult.outcome === 'accepted') {
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: 'accepted',
        p_provider_message_id: sendResult.providerMessageId,
        p_provider_mode: sendResult.providerMode,
      });
      acceptedCount += 1;
    } else if (sendResult.outcome === 'temporary_failure') {
      const exhausted = job.attemptCount >= job.maxAttempts;
      const nextRetryAt = exhausted
        ? undefined
        : new Date(
            Date.now() + computeRetryBackoffSeconds(job.attemptCount, sendResult.retryAfterSeconds) * 1000,
          ).toISOString();
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: exhausted ? 'permanently_failed' : 'temporarily_failed',
        p_failure_code: sendResult.failureCode,
        p_error_reason: sendResult.errorReason,
        p_next_retry_at: nextRetryAt,
        p_provider_mode: sendResult.providerMode,
      });
      if (exhausted) permanentlyFailedCount += 1;
      else temporarilyFailedCount += 1;
    } else if (sendResult.outcome === 'unknown_outcome') {
      // If still well within Resend's 24h idempotency window AND attempts remain,
      // schedule safe retry using the SAME idempotency key; otherwise mark `unknown_outcome`.
      const ageMs = Date.now() - Date.parse(job.createdAt);
      const canSafeRetry = ageMs < RESEND_IDEMPOTENCY_WINDOW_MS - 600_000 && job.attemptCount < job.maxAttempts;
      const nextRetryAt = canSafeRetry
        ? new Date(Date.now() + computeRetryBackoffSeconds(job.attemptCount) * 1000).toISOString()
        : undefined;
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: canSafeRetry ? 'temporarily_failed' : 'unknown_outcome',
        p_failure_code: sendResult.failureCode,
        p_error_reason: sendResult.errorReason,
        p_next_retry_at: nextRetryAt,
        p_provider_mode: sendResult.providerMode,
      });
      if (canSafeRetry) temporarilyFailedCount += 1;
      else unknownOutcomeCount += 1;
    } else {
      await dispatchClient.rpc('complete_email_job_attempt', {
        p_delivery_id: job.id,
        p_fencing_token: job.fencingToken,
        p_next_status: 'permanently_failed',
        p_failure_code: sendResult.failureCode,
        p_error_reason: sendResult.errorReason,
        p_provider_mode: sendResult.providerMode,
      });
      permanentlyFailedCount += 1;
    }
  }

  options.logger?.info('email.dispatch_batch_completed', {
    workerId,
    providerMode: provider.mode,
    claimedCount: jobs.length,
    acceptedCount,
    cancelledCount,
    temporarilyFailedCount,
    permanentlyFailedCount,
    unknownOutcomeCount,
  });

  return {
    workerId,
    claimedCount: jobs.length,
    acceptedCount,
    cancelledCount,
    temporarilyFailedCount,
    permanentlyFailedCount,
    unknownOutcomeCount,
    providerMode: provider.mode,
  };
}

export async function processSignedResendWebhook(
  config: WorkerConfig,
  params: {
    rawBody: string;
    svixId: string | null;
    svixTimestamp: string | null;
    svixSignature: string | null;
    logger?: Logger;
  },
): Promise<Record<string, unknown>> {
  if (!config.resendWebhookSecret) {
    throw Errors.notConfigured('Resend webhook signing secret is not configured.');
  }

  if (new TextEncoder().encode(params.rawBody).byteLength > MAX_WEBHOOK_BODY_BYTES) {
    throw Errors.payloadTooLarge('Webhook payload exceeds maximum allowed size.');
  }

  const verified = await verifySvixWebhookSignature({
    secret: config.resendWebhookSecret,
    rawBody: params.rawBody,
    svixId: params.svixId,
    svixTimestamp: params.svixTimestamp,
    svixSignature: params.svixSignature,
  });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(params.rawBody);
  } catch {
    throw Errors.validation('Webhook payload is not valid JSON.');
  }

  const payload = resendWebhookPayloadSchema.safeParse(parsedJson);
  if (!payload.success) {
    throw Errors.validation('Malformed Resend webhook payload.');
  }

  const eventType = payload.data.type;
  const providerMessageId = payload.data.data.email_id ?? payload.data.data.id ?? '';
  const failureReason = payload.data.data.bounce?.message ?? payload.data.data.reason ?? undefined;
  const eventTsIso = payload.data.created_at
    ? new Date(payload.data.created_at).toISOString()
    : new Date(verified.svixTimestamp * 1000).toISOString();

  const dispatchClient = createEmailDispatchSupabaseClient(config);
  const { data, error } = await dispatchClient.rpc('record_resend_webhook_event', {
    p_svix_id: verified.svixId,
    p_event_type: eventType,
    p_provider_message_id: providerMessageId,
    p_event_timestamp: eventTsIso,
    p_failure_reason: failureReason,
  });

  if (error || !data) {
    throw Errors.dependencyUnavailable('Unable to persist verified webhook event.');
  }

  const result = data as Record<string, unknown>;
  params.logger?.info('email.webhook_processed', {
    svixId: verified.svixId,
    eventType,
    outcome: String(result.outcome ?? ''),
  });

  return result;
}
