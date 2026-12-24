import { z } from 'zod';

/**
 * Phase 6C Strict Song Request & Private Guest Message Validation Schemas.
 *
 * Security invariants:
 * - Rejects unknown keys (`.strict()`) and invalid moderation statuses.
 * - Enforces bounded query/filter inputs and positive optimistic versions.
 * - Never accepts client-supplied `weddingId`, `householdId`, or `authorName`.
 */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const songModerationStatusSchema = z.enum(['pending', 'approved', 'rejected']);
export type SongModerationStatusValue = z.infer<typeof songModerationStatusSchema>;

export const listSongsQuerySchema = z
  .object({
    includeArchived: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    status: z.enum(['all', 'pending', 'approved', 'rejected']).optional(),
    q: z
      .string()
      .max(120)
      .refine((s) => !CONTROL_CHARS_RE.test(s), 'Search query contains unsupported control characters.')
      .optional(),
  })
  .strict();

export const moderateSongRequestSchema = z
  .object({
    moderationStatus: songModerationStatusSchema.optional(),
    archived: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .refine((v) => v.moderationStatus !== undefined || v.archived !== undefined, {
    message: 'Provide a moderationStatus or archived state to update.',
  });

export const listMessagesQuerySchema = z
  .object({
    includeArchived: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    readState: z.enum(['all', 'read', 'unread']).optional(),
    q: z
      .string()
      .max(120)
      .refine((s) => !CONTROL_CHARS_RE.test(s), 'Search query contains unsupported control characters.')
      .optional(),
  })
  .strict();

export const updateGuestMessageStateSchema = z
  .object({
    read: z.boolean().optional(),
    archived: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .refine((v) => v.read !== undefined || v.archived !== undefined, {
    message: 'Provide a read or archived state to update.',
  });

export const deleteContentQuerySchema = z
  .object({
    expectedVersion: z
      .string()
      .regex(/^[1-9]\d{0,8}$/)
      .transform((v) => Number.parseInt(v, 10))
      .optional(),
  })
  .strict();

export type ListSongsQuery = z.infer<typeof listSongsQuerySchema>;
export type ModerateSongRequestInput = z.infer<typeof moderateSongRequestSchema>;
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;
export type UpdateGuestMessageStateInput = z.infer<typeof updateGuestMessageStateSchema>;
