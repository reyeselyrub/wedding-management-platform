import { z } from 'zod';

/**
 * Phase 6D Strict Validation Schemas for Guest Imports, Purpose-Specific
 * Exports, and Dashboard Analytics.
 *
 * Security Invariants:
 * - Strictly bounded file/row/cell limits to prevent memory exhaustion on
 *   Cloudflare Workers (`MAX_IMPORT_ROWS = 1000`, `MAX_EXPORT_ROWS = 5000`).
 * - Rejects unexpected extra properties (`.strict()`) and ASCII control chars.
 * - Export report keys and filters are strictly allowlisted (never arbitrary
 *   table names or SQL expressions).
 */

export const MAX_IMPORT_ROWS = 1000;
export const MAX_IMPORT_COLUMNS = 30;
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_EXPORT_ROWS = 5000;

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const safeText = (maxLen: number) =>
  z
    .string()
    .max(maxLen, `Must be at most ${maxLen} characters.`)
    .refine((v) => !CONTROL_CHAR_REGEX.test(v), 'Control characters are not allowed.');

export const EXPORT_REPORT_KEYS = [
  'guests',
  'households',
  'invitations',
  'pending',
  'rsvps',
  'attending',
  'plus_ones',
  'meals',
  'dietary',
  'seating',
  'tables',
  'table_catering',
  'songs',
  'dj_playlist',
  'messages',
  'summary',
] as const;

export type ExportReportKey = (typeof EXPORT_REPORT_KEYS)[number];

export const exportReportKeySchema = z.enum(EXPORT_REPORT_KEYS);

export const rawImportRowSchema = z
  .object({
    line: z.number().int().min(1).max(10_000).optional(),
    householdId: z.string().uuid('Household ID must be a valid UUID.').optional(),
    householdName: safeText(160).optional().default(''),
    firstName: safeText(120).optional().default(''),
    lastName: safeText(120).optional().default(''),
    email: safeText(254).optional(),
    phone: safeText(60).optional(),
    ageGroup: z.string().max(40).optional(),
    plusOneAllowed: z.union([z.boolean(), z.string().max(40)]).optional(),
    tags: z.union([z.array(safeText(50)).max(15), safeText(300)]).optional(),
    notes: safeText(600).optional(),
  })
  .strict();

export type RawImportRowInput = z.infer<typeof rawImportRowSchema>;

export const importPreviewRequestSchema = z
  .object({
    fileName: safeText(255).min(1).default('guests.csv'),
    csvText: z.string().max(120_000, 'CSV payload exceeds maximum preview size.').optional(),
    rows: z.array(rawImportRowSchema).max(MAX_IMPORT_ROWS, `At most ${MAX_IMPORT_ROWS} rows per import.`).optional(),
  })
  .strict()
  .refine(
    (v) => (typeof v.csvText === 'string' && v.csvText.trim().length > 0) || (Array.isArray(v.rows) && v.rows.length > 0),
    { message: 'Provide either non-empty rows or csvText to preview.' },
  );

export type ImportPreviewRequest = z.infer<typeof importPreviewRequestSchema>;

export const commitImportRowSchema = z
  .object({
    line: z.number().int().min(1).max(10_000).optional(),
    householdId: z.string().uuid('Household ID must be a valid UUID.').optional(),
    householdName: safeText(120).trim().min(1, 'Household name is required.'),
    firstName: safeText(80).trim().min(1, 'First name is required.'),
    lastName: safeText(80).trim().min(1, 'Last name is required.'),
    email: safeText(254).trim().optional(),
    phone: safeText(40).trim().optional(),
    ageGroup: z.enum(['adult', 'child']).default('adult'),
    plusOneAllowed: z.boolean().default(false),
    tags: z.array(safeText(40).trim().min(1)).max(12).default([]),
    notes: safeText(500).trim().optional(),
  })
  .strict();

export type CommitImportRowInput = z.infer<typeof commitImportRowSchema>;

export const importCommitRequestSchema = z
  .object({
    fileName: safeText(255).min(1).default('guests.csv'),
    previewId: z.string().uuid('previewId must be a valid UUID.').optional(),
    expectedSnapshotFingerprint: z.string().min(16).max(128).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
    rows: z
      .array(commitImportRowSchema)
      .min(1, 'Select at least one valid guest row to import.')
      .max(MAX_IMPORT_ROWS, `At most ${MAX_IMPORT_ROWS} rows can be imported at once.`),
    totalRows: z.number().int().min(1).max(MAX_IMPORT_ROWS).optional(),
    skippedRows: z.number().int().min(0).max(MAX_IMPORT_ROWS).optional().default(0),
    failedRows: z.number().int().min(0).max(MAX_IMPORT_ROWS).optional().default(0),
    allowSameNameDuplicates: z.boolean().optional().default(false),
  })
  .strict();

export type ImportCommitRequest = z.infer<typeof importCommitRequestSchema>;

export const exportQuerySchema = z
  .object({
    format: z.enum(['csv', 'json']).optional().default('csv'),
    rsvpStatus: z.enum(['all', 'attending', 'declined', 'pending']).optional().default('all'),
    invitationStatus: z
      .enum(['all', 'not_sent', 'sent', 'opened', 'rsvp_complete', 'declined', 'delivery_failed', 'revoked', 'expired'])
      .optional()
      .default('all'),
    householdId: z.string().uuid().optional(),
    mealOptionId: z.string().uuid().optional(),
    tableId: z.string().uuid().optional(),
    songStatus: z.enum(['all', 'pending', 'approved', 'rejected']).optional().default('all'),
    groupTag: safeText(60).optional(),
  })
  .strict();

export type ExportQueryInput = z.infer<typeof exportQuerySchema>;

export const listImportsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  })
  .strict();

export const activityQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
    category: z
      .enum(['all', 'guests', 'invitations', 'rsvps', 'meals', 'seating', 'songs', 'messages', 'imports', 'exports'])
      .optional()
      .default('all'),
  })
  .strict();

export type ActivityQueryInput = z.infer<typeof activityQuerySchema>;
