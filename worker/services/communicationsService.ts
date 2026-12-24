import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type {
  AudienceFilter,
  CommunicationKind,
  ListEmailsQuery,
  PreviewEmailRequest,
  SendEmailRequest,
  SendTestEmailRequest,
  UpsertEmailTemplateInput,
} from '../schemas/communications';
import { processDueEmailJobs, type DispatchBatchSummary } from './emailDispatchService';
import { getDefaultTemplate, renderBrandedEmail } from './emailTemplates';

/**
 * Phase 7A Administrative Wedding Communications Service (AAL2 + Live RLS + RBAC).
 *
 * Security Invariants:
 * - Reads require AAL2 + active wedding membership.
 * - Sending, scheduling, test sending, cancelling, retrying, and managing
 *   suppressions require AAL2 + `communications.send` (`owner`, `partner`, `planner`).
 * - Day-of `coordinator` and read-only `viewer` roles are strictly denied writes.
 * - Recipient eligibility is ALWAYS derived from authoritative PostgreSQL
 *   wedding records (never trusting client-supplied email addresses for bulk sends).
 * - Never exposes raw invitation tokens in previews, history, or audit logs.
 */

export interface EligibleRecipientView {
  readonly householdId: string;
  readonly invitationId?: string;
  readonly name: string;
  readonly salutation: string;
  readonly email: string;
  readonly suppressed?: boolean;
}

export interface CommunicationPreviewView {
  readonly kind: CommunicationKind;
  readonly subject: string;
  readonly body: string;
  readonly htmlBody: string;
  readonly senderDisplayName: string;
  readonly fromAddress: string;
  readonly providerMode: string;
  readonly recipients: EligibleRecipientView[];
  readonly missingEmailCount: number;
  readonly suppressedCount: number;
}

export interface CommunicationDeliveryItemView {
  readonly id: string;
  readonly batchId: string;
  readonly householdId?: string;
  readonly householdName?: string;
  readonly invitationId?: string;
  readonly kind: string;
  readonly audience?: string;
  readonly subject: string;
  readonly recipientEmail: string;
  readonly status: string;
  readonly providerMode: string;
  readonly scheduledFor: string;
  readonly sentAt?: string | null;
  readonly deliveredAt?: string | null;
  readonly bouncedAt?: string | null;
  readonly cancelledAt?: string | null;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly failureCode?: string | null;
  readonly errorReason?: string | null;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface CommunicationBatchHistoryView {
  readonly id: string;
  readonly kind: string;
  readonly subject: string;
  readonly recipientCount: number;
  readonly householdIds: string[];
  readonly status: string;
  readonly providerMode: string;
  readonly scheduledFor: string;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly deliveries: CommunicationDeliveryItemView[];
}

export interface EmailTemplateRecordView {
  readonly id?: string;
  readonly kind: CommunicationKind;
  readonly subjectTemplate: string;
  readonly bodyTemplate: string;
  readonly version: number;
  readonly customized: boolean;
  readonly updatedAt?: string;
}

export interface SuppressionRecordView {
  readonly id: string;
  readonly email: string;
  readonly reason: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly liftedAt?: string | null;
}

function requireActiveWeddingAal2(principal: AuthenticatedPrincipal): string {
  if (principal.aal !== 'aal2') {
    throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
  }
  if (!principal.weddingId) {
    throw Errors.forbidden('You do not have an active wedding membership.');
  }
  return principal.weddingId;
}

function assertCommunicationsSend(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'communications.send')) {
    throw Errors.forbidden('Missing required permission: communications.send.');
  }
  return weddingId;
}

function formatDateInTz(iso: string | null | undefined, timeZone: string): string {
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

function mapPgError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? '';
  if (code === '42501') throw Errors.forbidden(msg || 'Permission denied.');
  if (code === 'P0002') throw Errors.notFound(msg || 'Communication record not found.');
  if (code === '40001' || code === '23505') throw Errors.conflict(msg || 'Communication state conflict.');
  if (code === '23514' || code === '22P02' || code === '23503') throw Errors.validation(msg || 'Invalid communication request.');
  throw Errors.internal('Unable to complete communication operation.');
}

async function resolveWeddingAndRecipients(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  filter: { audience: AudienceFilter; householdIds?: string[]; groupTag?: string },
  requireActiveInvitation: boolean,
): Promise<{
  wedding: {
    coupleNames: string;
    city: string;
    timeZone: string;
    weddingDate: string;
    rsvpDeadline: string;
    contactEmail?: string;
    contactName?: string;
  };
  recipients: EligibleRecipientView[];
  missingEmailCount: number;
  suppressedCount: number;
}> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const canCheckSuppressions = roleHasPermission(principal.role, 'communications.send');

  const [weddingRes, settingsRes, eventsRes, hhRes, guestsRes, invsRes, rsvpsRes, suppressRes] = await Promise.all([
    client
      .from('weddings')
      .select('partner_one_first_name, partner_two_first_name, city, time_zone')
      .eq('id', weddingId)
      .single(),
    client
      .from('wedding_settings')
      .select('rsvp_deadline, reply_to_email, reply_to_verified_at')
      .eq('wedding_id', weddingId)
      .single(),
    client
      .from('events')
      .select('starts_at, kind, sort_order')
      .eq('wedding_id', weddingId)
      .order('sort_order', { ascending: true })
      .limit(1),
    client.from('households').select('id, name, salutation, tags').eq('wedding_id', weddingId).order('name'),
    client
      .from('guests')
      .select('id, household_id, first_name, last_name, email, is_primary, plus_one_of, archived_at')
      .eq('wedding_id', weddingId)
      .is('archived_at', null)
      .is('plus_one_of', null),
    client
      .from('invitations')
      .select('id, household_id, status, opened_at, expires_at, revoked_at')
      .eq('wedding_id', weddingId)
      .is('revoked_at', null),
    client.from('rsvps').select('household_id, status').eq('wedding_id', weddingId),
    canCheckSuppressions
      ? client.rpc('list_wedding_suppressions', { p_wedding_id: weddingId })
      : Promise.resolve({ data: [] as unknown[], error: null }),
  ]);

  if (weddingRes.error || hhRes.error || guestsRes.error) {
    throw Errors.forbidden('Unable to load wedding recipients.');
  }

  const timeZone = weddingRes.data.time_zone ?? 'UTC';
  const coupleNames = `${weddingRes.data.partner_one_first_name} & ${weddingRes.data.partner_two_first_name}`;
  const weddingDate = formatDateInTz(eventsRes.data?.[0]?.starts_at, timeZone);
  const rsvpDeadline = formatDateInTz(settingsRes.data?.rsvp_deadline, timeZone);

  const nowMs = Date.now();
  const activeInvByHh = new Map<string, { id: string; openedAt: string | null; status: string }>();
  for (const inv of invsRes.data ?? []) {
    if (Date.parse(inv.expires_at) > nowMs) {
      activeInvByHh.set(inv.household_id, { id: inv.id, openedAt: inv.opened_at, status: inv.status });
    }
  }

  const rsvpStateByHh = new Map<string, { responded: boolean; attending: boolean; declined: boolean }>();
  for (const r of rsvpsRes.data ?? []) {
    const cur = rsvpStateByHh.get(r.household_id) ?? { responded: false, attending: false, declined: false };
    cur.responded = true;
    if (r.status === 'attending') cur.attending = true;
    if (r.status === 'declined') cur.declined = true;
    rsvpStateByHh.set(r.household_id, cur);
  }

  const guestsByHh = new Map<string, Array<{ email: string | null; is_primary: boolean }>>();
  for (const g of guestsRes.data ?? []) {
    const arr = guestsByHh.get(g.household_id) ?? [];
    arr.push({ email: g.email, is_primary: g.is_primary });
    guestsByHh.set(g.household_id, arr);
  }

  const suppressedEmails = new Set<string>(
    (Array.isArray(suppressRes.data) ? (suppressRes.data as Array<{ email?: string; active?: boolean }>) : [])
      .filter((s) => s.active !== false && s.email)
      .map((s) => s.email!.toLowerCase()),
  );

  const selectedHhSet = filter.householdIds ? new Set(filter.householdIds) : null;
  const tagLower = filter.groupTag?.trim().toLowerCase();

  const recipients: EligibleRecipientView[] = [];
  let missingEmailCount = 0;
  let suppressedCount = 0;

  for (const hh of hhRes.data ?? []) {
    const members = guestsByHh.get(hh.id) ?? [];
    if (members.length === 0) continue; // Skip empty/archived households

    if (selectedHhSet && !selectedHhSet.has(hh.id)) continue;
    if (tagLower && !(hh.tags ?? []).some((t) => t.toLowerCase() === tagLower)) continue;

    const inv = activeInvByHh.get(hh.id);
    if (requireActiveInvitation && !inv) continue;

    const rsvp = rsvpStateByHh.get(hh.id);
    if (filter.audience === 'pending' && rsvp?.responded) continue;
    if (filter.audience === 'attending' && !rsvp?.attending) continue;
    if (filter.audience === 'declined' && (!rsvp?.responded || rsvp.attending)) continue;
    if (filter.audience === 'not_opened' && (!inv || Boolean(inv.openedAt))) continue;

    members.sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
    const contactEmail = members.find((m) => m.email && m.email.trim().length > 0)?.email?.trim();

    if (!contactEmail) {
      missingEmailCount += 1;
      continue;
    }

    if (suppressedEmails.has(contactEmail.toLowerCase())) {
      suppressedCount += 1;
      continue;
    }

    recipients.push({
      householdId: hh.id,
      ...(inv ? { invitationId: inv.id } : {}),
      name: hh.name,
      salutation: hh.salutation,
      email: contactEmail,
    });
  }

  const verifiedReplyTo =
    config.emailReplyToPolicy === 'wedding_contact' &&
    settingsRes.data?.reply_to_email &&
    settingsRes.data?.reply_to_verified_at
      ? settingsRes.data.reply_to_email
      : config.emailReplyToPolicy === 'studio_only'
        ? config.emailFromAddress
        : undefined;

  return {
    wedding: {
      coupleNames,
      city: weddingRes.data.city,
      timeZone,
      weddingDate,
      rsvpDeadline,
      contactEmail: verifiedReplyTo,
      contactName: coupleNames,
    },
    recipients,
    missingEmailCount,
    suppressedCount,
  };
}

export async function previewCommunication(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: PreviewEmailRequest,
): Promise<CommunicationPreviewView> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const requiresInv = input.kind === 'invitation' || input.kind === 'invitation_reminder';

  const [{ wedding, recipients, missingEmailCount, suppressedCount }, tplRes] = await Promise.all([
    resolveWeddingAndRecipients(config, principal, input.filter, requiresInv),
    client
      .from('email_templates')
      .select('subject_template, body_template')
      .eq('wedding_id', weddingId)
      .eq('kind', input.kind)
      .eq('is_active', true)
      .maybeSingle(),
  ]);

  const rendered = renderBrandedEmail({
    kind: input.kind,
    customSubject: input.customSubject ?? tplRes.data?.subject_template,
    customBody: input.customBody ?? tplRes.data?.body_template,
    preservePreviewPlaceholders: true,
    localTestNotice: config.emailProvider === 'local_mailpit',
    variables: {
      salutation: '{{salutation}}',
      coupleNames: wedding.coupleNames,
      weddingCity: wedding.city,
      weddingDate: wedding.weddingDate,
      rsvpDeadline: wedding.rsvpDeadline,
      invitationLink: '{{invitationLink}}',
      contactName: wedding.contactName,
      announcementNote: input.announcementNote ?? 'We look forward to celebrating with you.',
    },
  });

  return {
    kind: input.kind,
    subject: rendered.subject,
    body: rendered.textBody,
    htmlBody: rendered.htmlBody,
    senderDisplayName: `${wedding.coupleNames} via ${config.emailFromName}`,
    fromAddress: config.emailFromAddress,
    providerMode: config.emailProvider,
    recipients,
    missingEmailCount,
    suppressedCount,
  };
}

export async function sendOrScheduleCommunication(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: SendEmailRequest,
  idempotencyHeader: string | undefined,
  requestId: string,
  logger: Logger,
): Promise<{
  batch: CommunicationBatchHistoryView;
  queuedCount: number;
  suppressedCount: number;
  idempotentReplay: boolean;
  dispatch?: DispatchBatchSummary;
}> {
  const weddingId = assertCommunicationsSend(principal);
  if (config.appEnv === 'production' && config.emailProvider !== 'resend') {
    throw Errors.notConfigured(
      'Production transactional email delivery is disabled until Phase 7B Resend credentials and verified domain are configured.',
    );
  }

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const requiresInv = input.kind === 'invitation' || input.kind === 'invitation_reminder';
  const { wedding, recipients, suppressedCount: preSuppressed } = await resolveWeddingAndRecipients(
    config,
    principal,
    input.filter,
    requiresInv,
  );

  if (recipients.length === 0) {
    throw Errors.validation('No eligible recipients with an active, non-suppressed email address match this filter.');
  }
  if (recipients.length > 100) {
    throw Errors.validation('Bulk sends are bounded to 100 households per request. Filter by group or audience.');
  }

  const { data: customTpl } = await client
    .from('email_templates')
    .select('subject_template, body_template')
    .eq('wedding_id', weddingId)
    .eq('kind', input.kind)
    .eq('is_active', true)
    .maybeSingle();

  // Validate template syntax/variables before enqueuing any jobs
  const sampleRendered = renderBrandedEmail({
    kind: input.kind,
    customSubject: input.customSubject ?? customTpl?.subject_template,
    customBody: input.customBody ?? customTpl?.body_template,
    preservePreviewPlaceholders: true,
    variables: {
      salutation: 'Guest',
      coupleNames: wedding.coupleNames,
      weddingCity: wedding.city,
      weddingDate: wedding.weddingDate,
      rsvpDeadline: wedding.rsvpDeadline,
      announcementNote: input.announcementNote,
    },
  });

  const idemPrefix = (idempotencyHeader?.trim() || input.idempotencyKey?.trim() || `comm-${crypto.randomUUID()}`).slice(0, 120);
  const scheduledFor = input.scheduledFor ?? new Date().toISOString();
  const isFutureScheduled = Date.parse(scheduledFor) > Date.now() + 5_000;
  const replyTo = config.emailReplyToPolicy === 'wedding_contact' ? wedding.contactEmail : undefined;

  const { data: enqData, error: enqErr } = await client.rpc('enqueue_communication_batch', {
    p_wedding_id: weddingId,
    p_kind: input.kind,
    p_subject: sampleRendered.subject,
    p_audience: input.filter.audience,
    p_recipients: recipients.map((r) => ({
      householdId: r.householdId,
      ...(r.invitationId ? { invitationId: r.invitationId } : {}),
      email: r.email,
    })),
    p_idempotency_prefix: idemPrefix,
    p_provider_mode: config.emailProvider === 'resend' ? 'resend' : 'local_mailpit',
    p_scheduled_for: scheduledFor,
    p_reply_to_email: replyTo,
    p_render_context: {
      weddingDate: wedding.weddingDate,
      ...(input.customSubject ? { customSubject: input.customSubject } : {}),
      ...(input.customBody ? { customBody: input.customBody } : {}),
      ...(input.announcementNote ? { announcementNote: input.announcementNote } : {}),
    },
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (enqErr || !enqData) {
    mapPgError(enqErr ?? { message: 'Unable to enqueue communication batch.' });
  }

  const enq = enqData as Record<string, unknown>;
  const batchId = String(enq.batchId);
  const queuedCount = Number(enq.queuedCount ?? 0);
  const suppressedCount = preSuppressed + Number(enq.suppressedCount ?? 0);
  const idempotentReplay = Boolean(enq.idempotentReplay);

  let dispatch: DispatchBatchSummary | undefined;
  if (!isFutureScheduled && input.processImmediately && !idempotentReplay && config.emailDispatchDbKey) {
    dispatch = await processDueEmailJobs(config, {
      weddingId,
      batchSize: Math.min(50, Math.max(10, queuedCount)),
      logger,
    });
  }

  const history = await listCommunicationHistory(config, principal, { status: 'all', kind: 'all', limit: 100 });
  const batch = history.find((b) => b.id === batchId) ?? {
    id: batchId,
    kind: input.kind,
    subject: sampleRendered.subject,
    recipientCount: queuedCount,
    householdIds: recipients.map((r) => r.householdId),
    status: String(enq.status ?? 'queued'),
    providerMode: config.emailProvider,
    scheduledFor,
    createdAt: new Date().toISOString(),
    createdBy: principal.fullName || principal.email,
    deliveries: [],
  };

  return { batch, queuedCount, suppressedCount, idempotentReplay, dispatch };
}

export async function sendTestCommunication(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: SendTestEmailRequest,
  requestId: string,
  logger: Logger,
): Promise<{ batch: CommunicationBatchHistoryView; dispatch?: DispatchBatchSummary }> {
  const weddingId = assertCommunicationsSend(principal);
  if (config.appEnv === 'production' && config.emailProvider !== 'resend') {
    throw Errors.notConfigured('Production transactional email delivery is not configured yet.');
  }

  // In local/development mode, restrict test email destinations strictly to reserved fictional domains
  if (config.appEnv !== 'production') {
    const domain = input.toEmail.split('@')[1]?.toLowerCase() ?? '';
    const isReservedTestDomain =
      domain.endsWith('.test') ||
      domain.endsWith('.local') ||
      domain.endsWith('.invalid') ||
      domain === 'example.com' ||
      domain === 'example.org' ||
      domain === 'example.net' ||
      domain === 'localhost';
    if (!isReservedTestDomain) {
      throw Errors.validation(
        'In local development mode, test emails may only use reserved fictional domains (.test, .local, example.com).',
        { email: 'Use a fictional .test or example.com address in local mode.' },
      );
    }
  }

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const { wedding } = await resolveWeddingAndRecipients(config, principal, { audience: 'all' }, false);

  const sampleRendered = renderBrandedEmail({
    kind: input.kind,
    customSubject: input.customSubject,
    customBody: input.customBody,
    preservePreviewPlaceholders: true,
    variables: {
      salutation: 'Sample Household',
      coupleNames: wedding.coupleNames,
      weddingCity: wedding.city,
      weddingDate: wedding.weddingDate,
      rsvpDeadline: wedding.rsvpDeadline,
      announcementNote: input.announcementNote ?? 'Sample test message.',
    },
  });

  const { data: enqData, error: enqErr } = await client.rpc('enqueue_communication_batch', {
    p_wedding_id: weddingId,
    p_kind: 'test',
    p_subject: `[Test] ${sampleRendered.subject}`,
    p_audience: 'test',
    p_recipients: [{ email: input.toEmail.trim() }],
    p_idempotency_prefix: `test-${crypto.randomUUID()}`,
    p_provider_mode: config.emailProvider === 'resend' ? 'resend' : 'local_mailpit',
    p_scheduled_for: new Date().toISOString(),
    p_render_context: {
      templateKind: input.kind,
      weddingDate: wedding.weddingDate,
      ...(input.customSubject ? { customSubject: input.customSubject } : {}),
      ...(input.customBody ? { customBody: input.customBody } : {}),
      ...(input.announcementNote ? { announcementNote: input.announcementNote } : {}),
    },
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (enqErr || !enqData) {
    mapPgError(enqErr ?? { message: 'Unable to enqueue test email.' });
  }

  const enq = enqData as Record<string, unknown>;
  const batchId = String(enq.batchId);

  let dispatch: DispatchBatchSummary | undefined;
  if (config.emailDispatchDbKey) {
    dispatch = await processDueEmailJobs(config, { weddingId, batchSize: 5, logger });
  }

  const history = await listCommunicationHistory(config, principal, { status: 'all', kind: 'all', limit: 50 });
  const batch = history.find((b) => b.id === batchId) ?? {
    id: batchId,
    kind: 'test',
    subject: `[Test] ${sampleRendered.subject}`,
    recipientCount: 1,
    householdIds: [],
    status: 'queued',
    providerMode: config.emailProvider,
    scheduledFor: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    createdBy: principal.fullName || principal.email,
    deliveries: [],
  };

  return { batch, dispatch };
}

export async function listCommunicationHistory(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListEmailsQuery = { status: 'all', kind: 'all', limit: 100 },
): Promise<CommunicationBatchHistoryView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  let req = client
    .from('email_deliveries')
    .select(
      'id, batch_id, household_id, invitation_id, kind, audience, subject, recipient_email, status, provider_mode, scheduled_for, sent_at, delivered_at, bounced_at, cancelled_at, attempt_count, max_attempts, failure_code, error_reason, created_at, created_by',
    )
    .eq('wedding_id', weddingId)
    .order('created_at', { ascending: false })
    .limit(Math.min(200, query.limit * 2));

  if (query.status !== 'all') req = req.eq('status', query.status);
  if (query.kind !== 'all') req = req.eq('kind', query.kind);

  const [delivRes, hhRes, profRes] = await Promise.all([
    req,
    client.from('households').select('id, name').eq('wedding_id', weddingId),
    client.from('profiles').select('id, full_name'),
  ]);

  if (delivRes.error) {
    throw Errors.forbidden('Unable to load communication history.');
  }

  const hhNameById = new Map((hhRes.data ?? []).map((h) => [h.id, h.name]));
  const profileNameById = new Map((profRes.data ?? []).map((p) => [p.id, p.full_name]));

  const batches = new Map<string, CommunicationDeliveryItemView[]>();
  for (const row of delivRes.data ?? []) {
    const item: CommunicationDeliveryItemView = {
      id: row.id,
      batchId: row.batch_id,
      ...(row.household_id ? { householdId: row.household_id, householdName: hhNameById.get(row.household_id) } : {}),
      ...(row.invitation_id ? { invitationId: row.invitation_id } : {}),
      kind: row.kind,
      ...(row.audience ? { audience: row.audience } : {}),
      subject: row.subject,
      recipientEmail: row.recipient_email,
      status: row.status,
      providerMode: row.provider_mode,
      scheduledFor: row.scheduled_for,
      sentAt: row.sent_at,
      deliveredAt: row.delivered_at,
      bouncedAt: row.bounced_at,
      cancelledAt: row.cancelled_at,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
      failureCode: row.failure_code,
      errorReason: row.error_reason,
      createdAt: row.created_at,
      createdBy: row.created_by ? (profileNameById.get(row.created_by) ?? 'Team member') : 'Automated system',
    };
    const arr = batches.get(row.batch_id) ?? [];
    arr.push(item);
    batches.set(row.batch_id, arr);
  }

  const summarizeStatus = (items: CommunicationDeliveryItemView[]): string => {
    const statuses = new Set(items.map((i) => i.status));
    if (statuses.has('bounced') || statuses.has('complained')) return 'bounced';
    if (statuses.has('permanently_failed') || statuses.has('failed')) return 'permanently_failed';
    if (statuses.has('unknown_outcome')) return 'unknown_outcome';
    if (statuses.has('temporarily_failed')) return 'temporarily_failed';
    if (statuses.has('processing')) return 'processing';
    if (statuses.has('scheduled')) return 'scheduled';
    if (statuses.has('queued')) return 'queued';
    if (statuses.size === 1 && statuses.has('cancelled')) return 'cancelled';
    if (statuses.size === 1 && statuses.has('delivered')) return 'delivered';
    if (statuses.has('accepted') || statuses.has('sent') || statuses.has('delivered')) return 'accepted';
    return items[0]?.status ?? 'queued';
  };

  return [...batches.entries()]
    .map(([batchId, deliveries]) => {
      const first = deliveries[0]!;
      return {
        id: batchId,
        kind: first.kind,
        subject: first.subject,
        recipientCount: deliveries.length,
        householdIds: deliveries.map((d) => d.householdId).filter((x): x is string => Boolean(x)),
        status: summarizeStatus(deliveries),
        providerMode: first.providerMode,
        scheduledFor: first.scheduledFor,
        createdAt: first.createdAt,
        createdBy: first.createdBy,
        deliveries,
      };
    })
    .slice(0, query.limit);
}

export async function listEmailTemplates(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<EmailTemplateRecordView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client
    .from('email_templates')
    .select('id, kind, subject_template, body_template, version, updated_at')
    .eq('wedding_id', weddingId)
    .eq('is_active', true);

  if (error) throw Errors.forbidden('Unable to load email templates.');

  const customByKind = new Map((data ?? []).map((t) => [t.kind, t]));
  const kinds: CommunicationKind[] = [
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

  return kinds.map((kind) => {
    const custom = customByKind.get(kind);
    const def = getDefaultTemplate(kind);
    return {
      ...(custom ? { id: custom.id, updatedAt: custom.updated_at } : {}),
      kind,
      subjectTemplate: custom?.subject_template ?? def.subject,
      bodyTemplate: custom?.body_template ?? def.body,
      version: custom?.version ?? 1,
      customized: Boolean(custom),
    };
  });
}

export async function upsertEmailTemplate(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  kind: CommunicationKind,
  input: UpsertEmailTemplateInput,
  requestId: string,
): Promise<EmailTemplateRecordView> {
  const weddingId = requireActiveWeddingAal2(principal);
  if (
    !roleHasPermission(principal.role, 'communications.send') &&
    !roleHasPermission(principal.role, 'website.edit')
  ) {
    throw Errors.forbidden('Missing required permission to edit email templates.');
  }

  // Validate template syntax & allowlisted variables before saving
  renderBrandedEmail({
    kind,
    customSubject: input.subjectTemplate,
    customBody: input.bodyTemplate,
    preservePreviewPlaceholders: true,
    variables: {
      salutation: 'Sample',
      coupleNames: 'Couple',
      weddingCity: 'City',
      weddingDate: 'Date',
      rsvpDeadline: 'Deadline',
    },
  });

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const { data, error } = await client.rpc('upsert_wedding_email_template', {
    p_wedding_id: weddingId,
    p_kind: kind,
    p_subject_template: input.subjectTemplate,
    p_body_template: input.bodyTemplate,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) mapPgError(error ?? { message: 'Unable to save template.' });
  const row = data as Record<string, unknown>;
  return {
    id: String(row.id),
    kind,
    subjectTemplate: String(row.subjectTemplate),
    bodyTemplate: String(row.bodyTemplate),
    version: Number(row.version ?? 1),
    customized: true,
    updatedAt: String(row.updatedAt ?? new Date().toISOString()),
  };
}

export async function cancelCommunication(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  targetId: string,
  requestId: string,
): Promise<{ targetId: string; cancelledCount: number }> {
  const weddingId = assertCommunicationsSend(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('cancel_scheduled_communication', {
    p_wedding_id: weddingId,
    p_target_id: targetId,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) mapPgError(error ?? { message: 'Unable to cancel communication.' });
  const row = data as Record<string, unknown>;
  return { targetId: String(row.targetId), cancelledCount: Number(row.cancelledCount ?? 0) };
}

export async function retryCommunication(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  deliveryId: string,
  requestId: string,
  logger: Logger,
): Promise<{ deliveryId: string; status: string; dispatch?: DispatchBatchSummary }> {
  const weddingId = assertCommunicationsSend(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('retry_failed_communication', {
    p_wedding_id: weddingId,
    p_delivery_id: deliveryId,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) mapPgError(error ?? { message: 'Unable to retry email delivery.' });
  const row = data as Record<string, unknown>;

  let dispatch: DispatchBatchSummary | undefined;
  if (config.emailDispatchDbKey) {
    dispatch = await processDueEmailJobs(config, { weddingId, batchSize: 5, logger });
  }

  return { deliveryId: String(row.deliveryId), status: String(row.status), dispatch };
}

export async function listSuppressions(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<SuppressionRecordView[]> {
  const weddingId = assertCommunicationsSend(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('list_wedding_suppressions', { p_wedding_id: weddingId });
  if (error) mapPgError(error);
  return Array.isArray(data) ? (data as unknown as SuppressionRecordView[]) : [];
}

export async function liftSuppression(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  email: string,
): Promise<{ lifted: boolean }> {
  const weddingId = assertCommunicationsSend(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('lift_wedding_suppression', {
    p_wedding_id: weddingId,
    p_email: email,
    p_actor_name: principal.fullName || principal.email,
  });
  if (error || !data) mapPgError(error ?? { message: 'Unable to lift suppression.' });
  return { lifted: Boolean((data as Record<string, unknown>).lifted) };
}
