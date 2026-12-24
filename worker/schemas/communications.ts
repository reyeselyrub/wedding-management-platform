import { z } from 'zod';

/**
 * Phase 7A Strict Validation Schemas for Transactional Communications,
 * Templates, Scheduling, Suppressions & Signed Resend Webhooks.
 */

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const HEADER_BREAK_RE = /[\r\n]/;

const safeText = (maxLen: number) =>
  z
    .string()
    .max(maxLen, `Must be at most ${maxLen} characters.`)
    .refine((v) => !CONTROL_CHAR_RE.test(v), 'Control characters are not allowed.');

const safeHeaderText = (maxLen: number) =>
  safeText(maxLen).refine((v) => !HEADER_BREAK_RE.test(v), 'Line breaks are not allowed in email headers.');

export const COMMUNICATION_KINDS = [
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
] as const;

export type CommunicationKind = (typeof COMMUNICATION_KINDS)[number];

export const communicationKindSchema = z.enum(COMMUNICATION_KINDS);

export const AUDIENCE_VALUES = ['all', 'pending', 'attending', 'declined', 'not_opened', 'selected'] as const;
export type AudienceFilter = (typeof AUDIENCE_VALUES)[number];

export const emailFilterSchema = z
  .object({
    audience: z.enum(AUDIENCE_VALUES),
    householdIds: z.array(z.string().uuid()).max(100).optional(),
    groupTag: safeHeaderText(60).optional(),
  })
  .strict();

export const previewEmailRequestSchema = z
  .object({
    kind: communicationKindSchema,
    filter: emailFilterSchema,
    customSubject: safeHeaderText(240).optional(),
    customBody: safeText(8000).optional(),
    announcementNote: safeText(2000).optional(),
  })
  .strict();

export type PreviewEmailRequest = z.infer<typeof previewEmailRequestSchema>;

export const sendEmailRequestSchema = z
  .object({
    kind: communicationKindSchema,
    filter: emailFilterSchema,
    customSubject: safeHeaderText(240).optional(),
    customBody: safeText(8000).optional(),
    announcementNote: safeText(2000).optional(),
    scheduledFor: z.string().datetime({ offset: true }).optional(),
    idempotencyKey: z.string().trim().min(8).max(120).optional(),
    processImmediately: z.boolean().optional().default(true),
  })
  .strict();

export type SendEmailRequest = z.infer<typeof sendEmailRequestSchema>;

export const sendTestEmailRequestSchema = z
  .object({
    kind: communicationKindSchema,
    toEmail: z.string().trim().email('Enter a valid email address.').max(254),
    customSubject: safeHeaderText(240).optional(),
    customBody: safeText(8000).optional(),
    announcementNote: safeText(2000).optional(),
  })
  .strict();

export type SendTestEmailRequest = z.infer<typeof sendTestEmailRequestSchema>;

export const upsertEmailTemplateSchema = z
  .object({
    subjectTemplate: safeHeaderText(240).trim().min(1, 'Subject template is required.'),
    bodyTemplate: safeText(8000).trim().min(1, 'Body template is required.'),
  })
  .strict();

export type UpsertEmailTemplateInput = z.infer<typeof upsertEmailTemplateSchema>;

export const listEmailsQuerySchema = z
  .object({
    status: z
      .enum([
        'all',
        'scheduled',
        'queued',
        'processing',
        'accepted',
        'sent',
        'delivered',
        'temporarily_failed',
        'permanently_failed',
        'bounced',
        'complained',
        'cancelled',
        'unknown_outcome',
      ])
      .optional()
      .default('all'),
    kind: z.enum(['all', ...COMMUNICATION_KINDS, 'test', 'resend']).optional().default('all'),
    limit: z.coerce.number().int().min(1).max(200).optional().default(100),
  })
  .strict();

export type ListEmailsQuery = z.infer<typeof listEmailsQuerySchema>;

export const dispatchRequestSchema = z
  .object({
    batchSize: z.number().int().min(1).max(50).optional().default(20),
  })
  .strict();

export const liftSuppressionRequestSchema = z
  .object({
    email: z.string().trim().email('Valid email is required.').max(254),
  })
  .strict();

export const resendWebhookPayloadSchema = z.object({
  type: z.string().min(1).max(80),
  created_at: z.string().optional(),
  data: z
    .object({
      email_id: z.string().min(1).max(200).optional(),
      id: z.string().min(1).max(200).optional(),
      bounce: z
        .object({
          message: z.string().max(400).optional(),
          type: z.string().max(80).optional(),
        })
        .optional(),
      reason: z.string().max(400).optional(),
    })
    .passthrough(),
});

export type ResendWebhookPayload = z.infer<typeof resendWebhookPayloadSchema>;
