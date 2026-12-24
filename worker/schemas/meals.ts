import { z } from 'zod';
import { uuidSchema } from './common';

/**
 * Phase 6A Strict Menu & Meal Configuration Validation Schemas.
 *
 * Security invariants:
 * - Rejects unknown keys (`.strict()`), ASCII control characters, and
 *   oversized labels/descriptions.
 * - Matches `src/domain/meals.ts` limits (`label <= 60`, `description <= 140`).
 * - Never accepts client-supplied `weddingId` or selection counts.
 */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const mealCategorySchema = z.enum([
  'chicken',
  'beef',
  'fish',
  'vegetarian',
  'vegan',
  'kids',
  'other',
]);

const mealLabelSchema = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => s.length > 0, 'Give the option a name.')
  .refine((s) => !CONTROL_CHARS_RE.test(s), 'Meal name contains unsupported control characters.')
  .refine((s) => s.length <= 60, 'Keep the name under 60 characters.');

const mealDescriptionSchema = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => !CONTROL_CHARS_RE.test(s), 'Description contains unsupported control characters.')
  .refine((s) => s.length <= 140, 'Keep the description under 140 characters.');

export const createMealOptionSchema = z
  .object({
    label: mealLabelSchema,
    description: mealDescriptionSchema.optional().default(''),
    category: mealCategorySchema,
    childrenOnly: z.boolean().optional().default(false),
  })
  .strict();

export const updateMealOptionSchema = z
  .object({
    label: mealLabelSchema.optional(),
    description: mealDescriptionSchema.optional(),
    category: mealCategorySchema.optional(),
    childrenOnly: z.boolean().optional(),
    active: z.boolean().optional(),
    expectedVersion: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.label !== undefined ||
      v.description !== undefined ||
      v.category !== undefined ||
      v.childrenOnly !== undefined ||
      v.active !== undefined,
    { message: 'Provide at least one menu option field to update.' },
  );

export const reorderMealOptionsSchema = z
  .object({
    ids: z
      .array(uuidSchema)
      .min(1, 'Provide at least one menu option ID.')
      .max(100, 'Too many menu options in one reorder request.'),
  })
  .strict();

export const deleteMealOptionQuerySchema = z
  .object({
    reassignTo: z.union([z.literal('none'), uuidSchema]).optional(),
  })
  .strict();

export type MealCategoryValue = z.infer<typeof mealCategorySchema>;
export type CreateMealOptionInput = z.infer<typeof createMealOptionSchema>;
export type UpdateMealOptionInput = z.infer<typeof updateMealOptionSchema>;
export type ReorderMealOptionsInput = z.infer<typeof reorderMealOptionsSchema>;
export type DeleteMealOptionQuery = z.infer<typeof deleteMealOptionQuerySchema>;
