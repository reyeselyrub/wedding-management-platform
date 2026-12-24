import { z } from 'zod';

/**
 * Shared validation schemas for route parameters and identifiers.
 * Matches PostgreSQL CHECK constraints from Migration 001.
 */

export const weddingSlugSchema = z
  .string()
  .trim()
  .min(3, 'Wedding identifier must be between 3 and 80 characters.')
  .max(80, 'Wedding identifier must be between 3 and 80 characters.')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Wedding identifier must contain lowercase letters, numbers, and hyphens only.');

export const uuidSchema = z.string().uuid('Identifier must be a valid UUID.');
export const uuidParamSchema = uuidSchema;

export function zodFieldErrors(issues: readonly z.ZodIssue[]): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : 'request';
    if (!(key in fieldErrors)) {
      fieldErrors[key] = issue.message;
    }
  }
  return fieldErrors;
}
