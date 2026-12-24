import { z } from 'zod';
import { uuidSchema } from './common';

/**
 * Phase 6B Strict Seating Management Validation Schemas.
 *
 * Security invariants:
 * - Rejects unknown keys (`.strict()`), ASCII control characters, and
 *   oversized names/notes.
 * - Matches `public.seating_tables` limits (`name 1..40`, `capacity 1..30`,
 *   `shape IN ('round', 'long')`, `notes <= 300`).
 * - Never accepts client-supplied `weddingId` or occupancy counts.
 */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const tableShapeSchema = z.enum(['round', 'long']);
export type TableShapeValue = z.infer<typeof tableShapeSchema>;

const tableNameSchema = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => s.length > 0, 'Give the table a name.')
  .refine((s) => !CONTROL_CHARS_RE.test(s), 'Table name contains unsupported control characters.')
  .refine((s) => s.length <= 40, 'Keep the table name under 40 characters.');

const tableNotesSchema = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => !CONTROL_CHARS_RE.test(s), 'Table notes contain unsupported control characters.')
  .refine((s) => s.length <= 300, 'Keep table notes under 300 characters.');

export const createSeatingTableSchema = z
  .object({
    name: tableNameSchema,
    capacity: z.number().int().min(1).max(30),
    shape: tableShapeSchema.default('round'),
    notes: tableNotesSchema.optional(),
    eventId: uuidSchema.optional(),
  })
  .strict();

export const updateSeatingTableSchema = z
  .object({
    name: tableNameSchema.optional(),
    capacity: z.number().int().min(1).max(30).optional(),
    shape: tableShapeSchema.optional(),
    notes: tableNotesSchema.nullable().optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
    expectedVersion: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.name !== undefined ||
      v.capacity !== undefined ||
      v.shape !== undefined ||
      v.notes !== undefined ||
      v.sortOrder !== undefined,
    { message: 'Provide at least one table field to update.' },
  );

export const deleteSeatingTableQuerySchema = z
  .object({
    expectedVersion: z
      .string()
      .regex(/^[1-9]\d{0,8}$/)
      .transform((v) => Number.parseInt(v, 10))
      .optional(),
  })
  .strict();

export const assignGuestSeatSchema = z
  .object({
    tableId: uuidSchema.nullable(),
    seatNumber: z.number().int().min(1).max(30).nullable().optional(),
  })
  .strict();

export const bulkAssignSeatingSchema = z
  .object({
    guestIds: z
      .array(uuidSchema)
      .min(1, 'Select at least one guest.')
      .max(30, 'You can assign at most 30 guests in one operation.')
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'Guest IDs must be unique.',
      }),
    tableId: uuidSchema,
  })
  .strict();

export type CreateSeatingTableInput = z.infer<typeof createSeatingTableSchema>;
export type UpdateSeatingTableInput = z.infer<typeof updateSeatingTableSchema>;
export type AssignGuestSeatInput = z.infer<typeof assignGuestSeatSchema>;
export type BulkAssignSeatingInput = z.infer<typeof bulkAssignSeatingSchema>;
