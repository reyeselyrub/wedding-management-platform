import { z } from 'zod';
import { isValidInvitationTokenFormat } from '../crypto/invitationCrypto';
import { uuidSchema } from './common';

const isoDateTimeString = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid ISO-8601 date and time.');

export const createInvitationSchema = z
  .object({
    householdId: uuidSchema,
    expiresAt: isoDateTimeString.optional(),
  })
  .strict();

export const bulkCreateInvitationsSchema = z
  .object({
    householdIds: z.array(uuidSchema).min(1, 'Select at least one household.').max(50, 'At most 50 households per bulk request.'),
    expiresAt: isoDateTimeString.optional(),
  })
  .strict();

export const revokeInvitationSchema = z
  .object({
    reason: z.string().trim().max(200, 'Reason must be 200 characters or fewer.').optional(),
  })
  .strict();

export const rotateInvitationSchema = z
  .object({
    reason: z.string().trim().max(200, 'Reason must be 200 characters or fewer.').optional(),
    expiresAt: isoDateTimeString.optional(),
  })
  .strict();

export const listInvitationsQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    status: z
      .enum(['all', 'follow_up', 'not_sent', 'sent', 'opened', 'rsvp_complete', 'declined', 'delivery_failed', 'revoked', 'replaced'])
      .optional(),
    includeInactive: z.enum(['true', 'false']).optional(),
  })
  .strict();

export const verifyGuestInvitationSchema = z
  .object({
    token: z
      .string()
      .trim()
      .refine((v) => isValidInvitationTokenFormat(v), 'Invitation token format is invalid.'),
  })
  .strict();

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
export type BulkCreateInvitationsInput = z.infer<typeof bulkCreateInvitationsSchema>;
export type RevokeInvitationInput = z.infer<typeof revokeInvitationSchema>;
export type RotateInvitationInput = z.infer<typeof rotateInvitationSchema>;
export type ListInvitationsQuery = z.infer<typeof listInvitationsQuerySchema>;
export type VerifyGuestInvitationInput = z.infer<typeof verifyGuestInvitationSchema>;
