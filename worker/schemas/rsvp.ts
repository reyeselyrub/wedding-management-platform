import { z } from 'zod';
import { uuidSchema } from './common';

/**
 * Phase 5 Strict RSVP Request & Query Validation Schemas.
 *
 * Security invariants:
 * - Rejects unknown keys (`.strict()`), oversized free-text fields, and
 *   ASCII control characters (`\u0000-\u0008`, `\u000B`, `\u000C`, `\u000E-\u001F`, `\u007F`).
 * - Never trusts HTML tags or client-supplied timestamps/household IDs.
 * - Matches `src/domain/rsvpValidation.ts` limits while enforcing server-side
 *   authoritative bounds independently.
 */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const NAME_PATTERN = /^[\p{L}][\p{L}\p{M}'’.\- ]*[\p{L}.]$/u;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

function safeFreeText(maxLen: number, label: string) {
  return z
    .string()
    .transform((s) => s.trim())
    .refine((s) => !CONTROL_CHARS_RE.test(s), `${label} contains unsupported control characters.`)
    .refine((s) => s.length <= maxLen, `Please keep ${label.toLowerCase()} under ${maxLen} characters.`);
}

const optionalMealOptionId = z
  .union([uuidSchema, z.literal(''), z.null()])
  .optional()
  .transform((v) => (!v ? undefined : v));

const guestResponseItemSchema = z
  .object({
    guestId: uuidSchema,
    attending: z.boolean(),
    mealOptionId: optionalMealOptionId,
    dietaryRestrictions: safeFreeText(500, 'Dietary restrictions').optional(),
  })
  .strict();

const plusOneInputSchema = z
  .object({
    guestId: uuidSchema.optional(),
    fullName: z
      .string()
      .transform((s) => s.trim().replace(/\s+/g, ' '))
      .refine((s) => !CONTROL_CHARS_RE.test(s), 'Guest name contains unsupported characters.')
      .refine((s) => s.length >= 3 && s.length <= 120, 'Please enter your guest’s full name (up to 120 characters).')
      .refine((s) => s.split(' ').length >= 2, 'Please enter both a first and last name.')
      .refine((s) => NAME_PATTERN.test(s), 'Names may only contain letters, spaces, hyphens and apostrophes.'),
    mealOptionId: optionalMealOptionId,
    dietaryRestrictions: safeFreeText(500, 'Plus-one dietary restrictions').optional(),
  })
  .strict();

const songInputSchema = z
  .object({
    title: safeFreeText(160, 'Song title'),
    artist: safeFreeText(160, 'Song artist').optional().default(''),
  })
  .strict()
  .refine((s) => s.title.length > 0 || s.artist.length === 0, {
    message: 'Add the song title too, so the band can find it.',
    path: ['title'],
  });

export const guestSubmitRsvpSchema = z
  .object({
    responses: z
      .array(guestResponseItemSchema)
      .min(1, 'Please respond for every invited guest.')
      .max(20, 'Too many guest responses in one submission.'),
    plusOne: plusOneInputSchema.nullable().optional().default(null),
    song: songInputSchema.nullable().optional().default(null),
    message: safeFreeText(1000, 'Message').optional().default(''),
    confirmed: z.literal(true, {
      error: 'Please confirm your response before sending.',
    }),
    expectedRevision: z.number().int().min(0).max(1_000_000).optional(),
    eventId: uuidSchema.optional(),
    idempotencyKey: z
      .string()
      .trim()
      .regex(IDEMPOTENCY_KEY_RE, 'Invalid idempotency key format.')
      .optional(),
  })
  .strict();

export const idempotencyKeyHeaderSchema = z
  .string()
  .trim()
  .regex(IDEMPOTENCY_KEY_RE, 'Idempotency-Key must be 8–128 URL-safe characters.');

export const adminUpdateGuestResponseSchema = z
  .object({
    rsvpStatus: z.enum(['pending', 'attending', 'declined']).optional(),
    mealOptionId: z
      .union([uuidSchema, z.literal(''), z.null()])
      .optional(),
    dietaryRestrictions: safeFreeText(500, 'Dietary restrictions').optional(),
    expectedRevision: z.number().int().min(0).max(1_000_000).optional(),
    eventId: uuidSchema.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.rsvpStatus !== undefined ||
      v.mealOptionId !== undefined ||
      v.dietaryRestrictions !== undefined,
    { message: 'Provide at least one RSVP field to update.' },
  );

export const listRsvpsQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    status: z.enum(['all', 'attending', 'declined']).optional(),
    householdId: uuidSchema.optional(),
    eventId: uuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).optional().default(200),
  })
  .strict();

export type GuestSubmitRsvpInput = z.infer<typeof guestSubmitRsvpSchema>;
export type AdminUpdateGuestResponseInput = z.infer<typeof adminUpdateGuestResponseSchema>;
export type ListRsvpsQuery = z.infer<typeof listRsvpsQuerySchema>;
