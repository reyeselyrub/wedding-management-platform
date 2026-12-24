import { z } from 'zod';

/**
 * Strict server-side validation schemas for Phase 4A Guest & Household Management.
 */

const optionalEmailSchema = z
  .union([z.literal(''), z.string().trim().email('Enter a valid email address.').max(254)])
  .optional()
  .transform((v) => (v && v.trim() ? v.trim().toLowerCase() : undefined));

const optionalTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined));

const tagSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-zA-Z0-9 _-]+$/, 'Tags may contain letters, numbers, spaces, hyphens, and underscores.');

export const newGuestInputSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required.').max(80),
  lastName: z.string().trim().min(1, 'Last name is required.').max(80),
  email: optionalEmailSchema,
  phone: optionalTrimmedString(40),
  ageGroup: z.enum(['adult', 'child']).default('adult'),
  notes: optionalTrimmedString(500),
  rsvpStatus: z.enum(['pending', 'attending', 'declined']).default('pending'),
  mealOptionId: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
  dietaryRestrictions: optionalTrimmedString(500),
  dietaryNotes: optionalTrimmedString(500),
});

export const createGuestsRequestSchema = z
  .object({
    household: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('existing'),
        householdId: z.string().uuid('Choose an existing household.'),
      }),
      z.object({
        kind: z.literal('new'),
        name: z.string().trim().min(1, 'Household name is required.').max(120),
        salutation: optionalTrimmedString(160),
        tags: z.array(tagSchema).max(15).optional().default([]),
      }),
    ]),
    plusOneAllowed: z.boolean().default(false),
    allowDuplicates: z.boolean().optional().default(false),
    guests: z.array(newGuestInputSchema).min(1, 'Add at least one guest.').max(20),
  })
  .strict();

export type CreateGuestsRequestInput = z.infer<typeof createGuestsRequestSchema>;

export const updateGuestSchema = z
  .object({
    firstName: z.string().trim().min(1, 'First name is required.').max(80).optional(),
    lastName: z.string().trim().min(1, 'Last name is required.').max(80).optional(),
    email: z.union([z.literal(''), z.string().trim().email('Enter a valid email address.').max(254)]).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    ageGroup: z.enum(['adult', 'child']).optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    dietaryNotes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type UpdateGuestInput = z.infer<typeof updateGuestSchema>;

export const createHouseholdSchema = z
  .object({
    name: z.string().trim().min(1, 'Household name is required.').max(120),
    salutation: z.string().trim().max(160).optional(),
    seatsAllocated: z.number().int().min(1).max(20).optional().default(1),
    plusOneAllowed: z.boolean().optional().default(false),
    tags: z.array(tagSchema).max(15).optional().default([]),
  })
  .strict();

export type CreateHouseholdInput = z.infer<typeof createHouseholdSchema>;

export const updateHouseholdSchema = z
  .object({
    name: z.string().trim().min(1, 'Household name is required.').max(120).optional(),
    salutation: z.string().trim().min(1, 'Salutation is required.').max(160).optional(),
    seatsAllocated: z.number().int().min(1).max(20).optional(),
    tags: z.array(tagSchema).max(15).optional(),
    primaryGuestId: z.string().uuid('Invalid primary contact guest ID.').optional(),
  })
  .strict();

export type UpdateHouseholdInput = z.infer<typeof updateHouseholdSchema>;

export const moveGuestHouseholdSchema = z
  .union([
    z
      .object({
        targetHouseholdId: z.string().uuid('Choose a target household.'),
        makePrimary: z.boolean().optional().default(false),
      })
      .strict(),
    z
      .object({
        splitToNewHousehold: z.object({
          name: z.string().trim().min(1, 'New household name is required.').max(120),
          salutation: optionalTrimmedString(160),
          plusOneAllowed: z.boolean().optional().default(false),
          tags: z.array(tagSchema).max(15).optional().default([]),
        }),
      })
      .strict(),
  ]);

export type MoveGuestHouseholdInput = z.infer<typeof moveGuestHouseholdSchema>;

export const setHouseholdPlusOneSchema = z
  .object({
    allowed: z.boolean(),
  })
  .strict();

export const listGuestsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  rsvp: z.enum(['all', 'attending', 'declined', 'pending']).optional().default('all'),
  householdId: z.string().uuid().optional(),
  tag: z.string().trim().max(40).optional(),
  archived: z.enum(['true', 'false', 'all']).optional().default('all'),
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(500).optional().default(500),
});

export type ListGuestsQuery = z.infer<typeof listGuestsQuerySchema>;
