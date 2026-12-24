import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal, Permission } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import {
  MAX_EXPORT_ROWS,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  type CommitImportRowInput,
  type ExportQueryInput,
  type ExportReportKey,
  type ImportCommitRequest,
  type ImportPreviewRequest,
  type RawImportRowInput,
} from '../schemas/reporting';
import { getEnrichedDashboardOverview } from './analyticsService';
import { getSongsSummary, listGuestMessages } from './guestContentService';
import { listGuestRows } from './guestHouseholdService';
import { listInvitations } from './invitationService';
import { getMealSummary } from './mealService';
import { listAdminRsvps } from './rsvpService';
import { getSeatingPlan } from './seatingService';
import {
  computePayloadHashHex,
  encodeCsv,
  hasSpreadsheetFormulaTrigger,
  parseCsvBounded,
  sanitizeDownloadFilename,
  type SpreadsheetCell,
} from './spreadsheetSafety';

/**
 * Phase 6D Real Guest Import & Purpose-Specific Authorized Data Export Service.
 *
 * Security & Privacy Invariants:
 * - Strictly executes through the caller's request-scoped AAL2 RLS Supabase
 *   client (`authenticated`). ZERO `service_role` bypass.
 * - Imports require AAL2 + `guests.manage` (`owner`, `partner`, `planner`).
 *   Server re-validates every cell independently of client-side parsing,
 *   rejects formula-leading cells in identity fields, detects within-file &
 *   existing duplicates while permitting legitimate same-name guests and
 *   shared household emails, and commits atomically inside PostgreSQL with
 *   idempotency replay & stale-preview fencing.
 * - Exports require AAL2 + `data.export` PLUS source-module permission
 *   (`guests.manage`, `rsvps.manage`, `seating.manage`), enforce strict
 *   per-report field allowlists (ZERO credentials, tokens, hashes, or
 *   unauthorized private messages), apply CSV formula neutralization, cap
 *   output size without silent truncation, and record non-sensitive audit logs.
 */

export const IMPORT_TEMPLATE_CSV =
  'Household,First name,Last name,Email,Phone,Child,Plus one,Tags,Notes\r\n';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+\d][\d\s().-]{5,39}$/;

const HEADER_SYNONYMS: Record<string, string[]> = {
  householdName: ['household', 'household name', 'family', 'party', 'group', 'invitation'],
  firstName: ['first name', 'first', 'given name', 'firstname', 'forename'],
  lastName: ['last name', 'last', 'surname', 'family name', 'lastname'],
  email: ['email', 'e-mail', 'email address', 'mail'],
  phone: ['phone', 'mobile', 'telephone', 'cell', 'phone number'],
  ageGroup: ['child', 'age group', 'age', 'kid', 'is child', 'child?'],
  plusOneAllowed: ['plus one', 'plus-one', '+1', 'plus one allowed', 'guest allowed'],
  tags: ['tags', 'tag', 'group tags', 'category', 'side'],
  notes: ['notes', 'note', 'guest notes'],
};

const TRUTHY_TOKENS = new Set(['yes', 'y', 'true', '1', 'x', 'allowed']);
const CHILD_TOKENS = new Set(['child', 'kid', 'yes', 'y', 'true', '1']);

function normText(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseTags(raw: string[] | string | undefined): string[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : raw.split(/[;,]/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const clean = item.trim().slice(0, 40);
    if (clean && !seen.has(clean.toLowerCase()) && out.length < 12) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

function parseBoolFlag(raw: boolean | string | undefined): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return TRUTHY_TOKENS.has(raw.trim().toLowerCase());
  return false;
}

function parseAgeGroup(raw: string | undefined): 'adult' | 'child' {
  if (!raw) return 'adult';
  const clean = raw.trim().toLowerCase();
  return CHILD_TOKENS.has(clean) ? 'child' : 'adult';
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

function assertGuestsManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'guests.manage')) {
    throw Errors.forbidden('Missing required permission: guests.manage.');
  }
  return weddingId;
}

function mapPgError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? '';
  if (code === '42501') {
    throw Errors.forbidden(msg || 'You do not have permission to perform this action.');
  }
  if (code === 'P0002') {
    throw Errors.notFound(msg || 'Referenced record was not found.');
  }
  if (code === '40001' || code === '23505') {
    throw Errors.conflict(msg || 'Conflict detected while executing operation. Refresh and try again.');
  }
  if (code === '23514' || code === '22P02' || code === '23503') {
    throw Errors.validation(msg || 'Invalid data provided.');
  }
  throw Errors.internal('Unable to complete the requested operation.');
}

// =============================================================================
// 1. Authoritative Guest Import Preview, Commit & History
// =============================================================================

export interface ImportDuplicateWarningView {
  readonly line: number;
  readonly kind: 'within_file_name' | 'existing_guest_name' | 'same_household_duplicate' | 'shared_email';
  readonly severity: 'conflict' | 'warning' | 'info';
  readonly message: string;
}

export interface ImportInvalidRowView {
  readonly line: number;
  readonly errors: string[];
}

export interface ImportValidRowView {
  readonly line: number;
  readonly row: CommitImportRowInput;
  readonly householdResolution: 'existing' | 'new';
}

export interface ImportPreviewResultView {
  readonly previewId: string;
  readonly expiresAt: string;
  readonly snapshotFingerprint: string;
  readonly fileName: string;
  readonly summary: {
    readonly totalRows: number;
    readonly validRows: number;
    readonly invalidRows: number;
    readonly duplicateWarnings: number;
    readonly newHouseholds: number;
    readonly existingHouseholdsMatched: number;
  };
  readonly valid: ImportValidRowView[];
  readonly invalid: ImportInvalidRowView[];
  readonly duplicates: ImportDuplicateWarningView[];
}

export interface ImportCommitResultView {
  readonly importId: string;
  readonly idempotentReplay: boolean;
  readonly householdsCreated: number;
  readonly householdsReused: number;
  readonly guestsCreated: number;
  readonly skippedRows: number;
  readonly failedRows: number;
  readonly totalRows: number;
  readonly completedAt: string;
}

export interface ImportHistoryItemView {
  readonly id: string;
  readonly fileName: string;
  readonly status: 'pending' | 'completed' | 'failed';
  readonly totalRows: number;
  readonly guestsCreated: number;
  readonly householdsCreated: number;
  readonly householdsReused: number;
  readonly skippedRows: number;
  readonly failedRows: number;
  readonly actorName: string;
  readonly requestId?: string | null;
  readonly createdAt: string;
  readonly completedAt?: string | null;
}

function mapCsvToRawRows(csvText: string): RawImportRowInput[] {
  let parsed: { headers: string[]; rows: string[][] };
  try {
    parsed = parseCsvBounded(csvText, {
      maxRows: MAX_IMPORT_ROWS,
      maxColumns: MAX_IMPORT_COLUMNS,
      maxCellLength: 1000,
    });
  } catch (err) {
    throw Errors.validation(err instanceof Error ? err.message : 'Unable to parse CSV spreadsheet.');
  }

  const normHeaders = parsed.headers.map((h) => h.toLowerCase().replace(/_/g, ' ').trim());
  const duplicateHeaders = new Set<string>();
  const seenHeaders = new Set<string>();
  for (const h of normHeaders) {
    if (!h) continue;
    if (seenHeaders.has(h)) duplicateHeaders.add(h);
    seenHeaders.add(h);
  }
  if (duplicateHeaders.size > 0) {
    throw Errors.validation(`Duplicate column headers detected: ${[...duplicateHeaders].join(', ')}.`);
  }

  const idxOf = (field: keyof typeof HEADER_SYNONYMS): number =>
    normHeaders.findIndex((h) => HEADER_SYNONYMS[field]!.includes(h));

  const idxHh = idxOf('householdName');
  const idxFirst = idxOf('firstName');
  const idxLast = idxOf('lastName');
  const idxEmail = idxOf('email');
  const idxPhone = idxOf('phone');
  const idxAge = idxOf('ageGroup');
  const idxPlus = idxOf('plusOneAllowed');
  const idxTags = idxOf('tags');
  const idxNotes = idxOf('notes');

  if (idxHh < 0 || idxFirst < 0 || idxLast < 0) {
    throw Errors.validation('Spreadsheet must include Household, First name, and Last name columns.');
  }

  return parsed.rows.map((cells, i) => ({
    line: i + 2,
    householdName: (cells[idxHh] ?? '').trim(),
    firstName: (cells[idxFirst] ?? '').trim(),
    lastName: (cells[idxLast] ?? '').trim(),
    email: idxEmail >= 0 ? (cells[idxEmail] ?? '').trim() || undefined : undefined,
    phone: idxPhone >= 0 ? (cells[idxPhone] ?? '').trim() || undefined : undefined,
    ageGroup: idxAge >= 0 ? (cells[idxAge] ?? '').trim() || undefined : undefined,
    plusOneAllowed: idxPlus >= 0 ? (cells[idxPlus] ?? '').trim() || undefined : undefined,
    tags: idxTags >= 0 ? (cells[idxTags] ?? '').trim() || undefined : undefined,
    notes: idxNotes >= 0 ? (cells[idxNotes] ?? '').trim() || undefined : undefined,
  }));
}

export function validateAndClassifyImportRows(params: {
  rawRows: RawImportRowInput[];
  existingHouseholds: Array<{ id: string; name: string }>;
  existingGuests: Array<{ id: string; household_id: string; first_name: string; last_name: string; email: string | null }>;
}): {
  valid: ImportValidRowView[];
  invalid: ImportInvalidRowView[];
  duplicates: ImportDuplicateWarningView[];
  newHouseholds: number;
  existingHouseholdsMatched: number;
} {
  const existingHhById = new Map(params.existingHouseholds.map((h) => [h.id, h]));
  const existingHhByNormName = new Map(params.existingHouseholds.map((h) => [normText(h.name), h]));

  const existingNames = new Map<string, Array<{ householdId: string; householdName: string }>>();
  const existingEmails = new Map<string, Array<{ name: string; householdId: string }>>();
  for (const g of params.existingGuests) {
    const nKey = `${normText(g.first_name)} ${normText(g.last_name)}`;
    const hhName = existingHhById.get(g.household_id)?.name ?? 'existing household';
    existingNames.set(nKey, [...(existingNames.get(nKey) ?? []), { householdId: g.household_id, householdName: hhName }]);
    if (g.email) {
      const eKey = g.email.trim().toLowerCase();
      existingEmails.set(eKey, [
        ...(existingEmails.get(eKey) ?? []),
        { name: `${g.first_name} ${g.last_name}`, householdId: g.household_id },
      ]);
    }
  }

  const seenNamesInFile = new Map<string, { line: number; householdKey: string }>();
  const seenEmailsInFile = new Map<string, { line: number; householdKey: string }>();
  const matchedExistingHhIds = new Set<string>();
  const plannedNewHhNames = new Set<string>();

  const valid: ImportValidRowView[] = [];
  const invalid: ImportInvalidRowView[] = [];
  const duplicates: ImportDuplicateWarningView[] = [];

  params.rawRows.forEach((raw, idx) => {
    const line = raw.line ?? idx + 2;
    const errors: string[] = [];

    const firstName = (raw.firstName ?? '').trim();
    const lastName = (raw.lastName ?? '').trim();
    let householdName = (raw.householdName ?? '').trim();
    const householdId = raw.householdId?.trim() || undefined;
    const email = raw.email?.trim() || undefined;
    const phone = raw.phone?.trim() || undefined;
    const notes = raw.notes?.trim() || undefined;
    const ageGroup = parseAgeGroup(raw.ageGroup);
    const plusOneAllowed = parseBoolFlag(raw.plusOneAllowed);
    const tags = parseTags(raw.tags);

    if (householdId) {
      const hh = existingHhById.get(householdId);
      if (!hh) {
        errors.push('Referenced household does not exist in this wedding');
      } else if (!householdName) {
        householdName = hh.name;
      }
    }

    if (!householdName) errors.push('Household is missing');
    if (!firstName) errors.push('First name is missing');
    if (!lastName) errors.push('Last name is missing');
    if (householdName.length > 120) errors.push('Household name exceeds 120 characters');
    if (firstName.length > 80 || lastName.length > 80) errors.push('Name exceeds 80 characters');
    if (hasSpreadsheetFormulaTrigger(householdName)) errors.push('Household cannot start with a formula or control character');
    if (hasSpreadsheetFormulaTrigger(firstName)) errors.push('First name cannot start with a formula or control character');
    if (hasSpreadsheetFormulaTrigger(lastName)) errors.push('Last name cannot start with a formula or control character');

    if (email) {
      if (hasSpreadsheetFormulaTrigger(email)) errors.push('Email cannot start with a formula or control character');
      else if (!EMAIL_REGEX.test(email)) errors.push(`“${email}” is not a valid email address`);
    }
    if (phone) {
      if (hasSpreadsheetFormulaTrigger(phone, { allowLeadingPlus: true }) || !PHONE_REGEX.test(phone)) {
        errors.push(`“${phone}” is not a valid phone number`);
      }
    }
    if (notes) {
      if (notes.length > 500) errors.push('Notes exceed 500 characters');
      if (hasSpreadsheetFormulaTrigger(notes)) errors.push('Notes cannot start with a formula or control character');
    }
    for (const tag of tags) {
      if (hasSpreadsheetFormulaTrigger(tag)) {
        errors.push(`Tag “${tag}” cannot start with a formula or control character`);
        break;
      }
    }

    if (errors.length > 0) {
      invalid.push({ line, errors });
      return;
    }

    const matchedHh = householdId ? existingHhById.get(householdId) : existingHhByNormName.get(normText(householdName));
    const householdKey = matchedHh ? `id:${matchedHh.id}` : `new:${normText(householdName)}`;
    const householdResolution: 'existing' | 'new' = matchedHh ? 'existing' : 'new';

    if (matchedHh) matchedExistingHhIds.add(matchedHh.id);
    else plannedNewHhNames.add(normText(householdName));

    const nameKey = `${normText(firstName)} ${normText(lastName)}`;
    const existingNameMatches = existingNames.get(nameKey);
    if (existingNameMatches && existingNameMatches.length > 0) {
      const sameHh = matchedHh && existingNameMatches.some((m) => m.householdId === matchedHh.id);
      if (sameHh) {
        duplicates.push({
          line,
          kind: 'same_household_duplicate',
          severity: 'conflict',
          message: `${firstName} ${lastName} already exists in household “${matchedHh.name}”`,
        });
      } else {
        duplicates.push({
          line,
          kind: 'existing_guest_name',
          severity: 'warning',
          message: `${firstName} ${lastName} matches an existing guest in ${existingNameMatches[0]!.householdName} (uncheck skip if this is a different person with the same name)`,
        });
      }
    } else if (seenNamesInFile.has(nameKey)) {
      const prev = seenNamesInFile.get(nameKey)!;
      duplicates.push({
        line,
        kind: prev.householdKey === householdKey ? 'same_household_duplicate' : 'within_file_name',
        severity: prev.householdKey === householdKey ? 'conflict' : 'warning',
        message: `${firstName} ${lastName} also appears on line ${prev.line}`,
      });
    }
    seenNamesInFile.set(nameKey, { line, householdKey });

    if (email) {
      const eKey = email.toLowerCase();
      const existingEmailMatches = existingEmails.get(eKey);
      if (existingEmailMatches && existingEmailMatches.length > 0) {
        const sameHhEmail = matchedHh && existingEmailMatches.some((m) => m.householdId === matchedHh.id);
        duplicates.push({
          line,
          kind: 'shared_email',
          severity: sameHhEmail ? 'info' : 'warning',
          message: sameHhEmail
            ? `${email} is shared with another member of ${matchedHh.name} (allowed for shared household contact)`
            : `${email} is already used by ${existingEmailMatches[0]!.name} in another household`,
        });
      } else if (seenEmailsInFile.has(eKey)) {
        const prev = seenEmailsInFile.get(eKey)!;
        if (prev.householdKey !== householdKey) {
          duplicates.push({
            line,
            kind: 'shared_email',
            severity: 'warning',
            message: `${email} is also used in a different household on line ${prev.line}`,
          });
        }
      }
      seenEmailsInFile.set(eKey, { line, householdKey });
    }

    const row: CommitImportRowInput = {
      line,
      ...(householdId ? { householdId } : {}),
      householdName,
      firstName,
      lastName,
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ageGroup,
      plusOneAllowed,
      tags,
      ...(notes ? { notes } : {}),
    };

    valid.push({ line, row, householdResolution });
  });

  return {
    valid,
    invalid,
    duplicates,
    newHouseholds: plannedNewHhNames.size,
    existingHouseholdsMatched: matchedExistingHhIds.size,
  };
}

function canonicalRowsForHash(rows: CommitImportRowInput[]) {
  return rows.map((r) => ({
    householdId: r.householdId ?? null,
    householdName: r.householdName.trim(),
    firstName: r.firstName.trim(),
    lastName: r.lastName.trim(),
    email: r.email?.trim().toLowerCase() ?? null,
    phone: r.phone?.trim() ?? null,
    ageGroup: r.ageGroup,
    plusOneAllowed: r.plusOneAllowed,
    tags: [...r.tags].map((t) => t.trim()).sort(),
    notes: r.notes?.trim() ?? null,
  }));
}

export async function previewGuestImport(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: ImportPreviewRequest,
): Promise<ImportPreviewResultView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const rawRows = input.csvText ? mapCsvToRawRows(input.csvText) : (input.rows ?? []);
  if (rawRows.length === 0) {
    throw Errors.validation('Spreadsheet contains no guest rows.');
  }
  if (rawRows.length > MAX_IMPORT_ROWS) {
    throw Errors.validation(`Please import at most ${MAX_IMPORT_ROWS} rows at a time.`);
  }

  const [hhRes, guestRes] = await Promise.all([
    client.from('households').select('id, name').eq('wedding_id', weddingId),
    client
      .from('guests')
      .select('id, household_id, first_name, last_name, email')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
  ]);

  if (hhRes.error || guestRes.error) {
    throw Errors.forbidden('Unable to inspect current wedding guests for import preview.');
  }

  const classified = validateAndClassifyImportRows({
    rawRows,
    existingHouseholds: hhRes.data ?? [],
    existingGuests: guestRes.data ?? [],
  });

  const payloadHashHex = await computePayloadHashHex(
    canonicalRowsForHash(classified.valid.map((v) => v.row)),
  );

  const { data: previewMeta, error: previewErr } = await client.rpc('create_guest_import_preview_record', {
    p_wedding_id: weddingId,
    p_file_name: input.fileName,
    p_payload_hash: payloadHashHex,
    p_total_rows: rawRows.length,
    p_valid_rows: classified.valid.length,
    p_invalid_rows: classified.invalid.length,
    p_duplicate_rows: classified.duplicates.length,
  });

  if (previewErr || !previewMeta) {
    mapPgError(previewErr ?? { message: 'Unable to record import preview.' });
  }

  const meta = previewMeta as Record<string, unknown>;

  return {
    previewId: String(meta.previewId),
    expiresAt: String(meta.expiresAt),
    snapshotFingerprint: String(meta.snapshotFingerprint),
    fileName: input.fileName,
    summary: {
      totalRows: rawRows.length,
      validRows: classified.valid.length,
      invalidRows: classified.invalid.length,
      duplicateWarnings: classified.duplicates.length,
      newHouseholds: classified.newHouseholds,
      existingHouseholdsMatched: classified.existingHouseholdsMatched,
    },
    valid: classified.valid,
    invalid: classified.invalid,
    duplicates: classified.duplicates,
  };
}

export async function commitGuestImport(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: ImportCommitRequest,
  idempotencyHeader: string | undefined,
  requestId: string,
  logger: Logger,
): Promise<ImportCommitResultView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  // Server independently re-validates every submitted row regardless of client preview.
  for (let i = 0; i < input.rows.length; i++) {
    const r = input.rows[i]!;
    if (
      hasSpreadsheetFormulaTrigger(r.householdName) ||
      hasSpreadsheetFormulaTrigger(r.firstName) ||
      hasSpreadsheetFormulaTrigger(r.lastName)
    ) {
      throw Errors.validation(`Row ${r.line ?? i + 1} contains disallowed formula or control characters.`);
    }
    if (r.email && (hasSpreadsheetFormulaTrigger(r.email) || !EMAIL_REGEX.test(r.email))) {
      throw Errors.validation(`Row ${r.line ?? i + 1} has an invalid email address.`);
    }
    if (r.phone && (hasSpreadsheetFormulaTrigger(r.phone, { allowLeadingPlus: true }) || !PHONE_REGEX.test(r.phone))) {
      throw Errors.validation(`Row ${r.line ?? i + 1} has an invalid phone number.`);
    }
    if (r.notes && hasSpreadsheetFormulaTrigger(r.notes)) {
      throw Errors.validation(`Row ${r.line ?? i + 1} has disallowed formula characters in notes.`);
    }
  }

  const canonical = canonicalRowsForHash(input.rows);
  const payloadHashHex = await computePayloadHashHex(canonical);
  const rawKey = (idempotencyHeader?.trim() || input.idempotencyKey?.trim() || '').slice(0, 128);
  const idempotencyKey =
    rawKey.length >= 8 ? rawKey : `auto-${payloadHashHex.slice(2, 34)}`;

  const { data, error } = await client.rpc('execute_guest_import_atomic', {
    p_wedding_id: weddingId,
    p_idempotency_key: idempotencyKey,
    p_payload_hash: payloadHashHex,
    p_rows: input.rows.map((r) => ({
      ...(r.householdId ? { householdId: r.householdId } : {}),
      householdName: r.householdName.trim(),
      firstName: r.firstName.trim(),
      lastName: r.lastName.trim(),
      ...(r.email ? { email: r.email.trim() } : {}),
      ...(r.phone ? { phone: r.phone.trim() } : {}),
      ageGroup: r.ageGroup,
      plusOneAllowed: r.plusOneAllowed,
      tags: r.tags,
      ...(r.notes ? { notes: r.notes.trim() } : {}),
    })),
    p_file_name: input.fileName,
    p_preview_id: input.previewId ?? undefined,
    p_expected_snapshot_fingerprint: input.expectedSnapshotFingerprint ?? undefined,
    p_total_rows: input.totalRows ?? input.rows.length,
    p_skipped_rows: input.skippedRows ?? 0,
    p_failed_rows: input.failedRows ?? 0,
    p_allow_same_name_duplicates: input.allowSameNameDuplicates ?? false,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Unable to commit guest import.' });
  }

  const res = data as Record<string, unknown>;
  logger.info('guests.import_committed', {
    weddingId,
    importId: String(res.importId ?? ''),
    guestsCreated: Number(res.guestsCreated ?? 0),
    householdsCreated: Number(res.householdsCreated ?? 0),
    householdsReused: Number(res.householdsReused ?? 0),
    idempotentReplay: Boolean(res.idempotentReplay),
  });

  return {
    importId: String(res.importId),
    idempotentReplay: Boolean(res.idempotentReplay),
    householdsCreated: Number(res.householdsCreated ?? 0),
    householdsReused: Number(res.householdsReused ?? 0),
    guestsCreated: Number(res.guestsCreated ?? 0),
    skippedRows: Number(res.skippedRows ?? 0),
    failedRows: Number(res.failedRows ?? 0),
    totalRows: Number(res.totalRows ?? input.rows.length),
    completedAt: String(res.completedAt ?? new Date().toISOString()),
  };
}

export async function listGuestImportHistory(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  limit = 20,
): Promise<ImportHistoryItemView[]> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('list_guest_import_runs', {
    p_wedding_id: weddingId,
    p_limit: limit,
  });

  if (error) {
    mapPgError(error);
  }

  return Array.isArray(data) ? (data as unknown as ImportHistoryItemView[]) : [];
}

// =============================================================================
// 2. Purpose-Specific Authorized Data Exports
// =============================================================================

export interface ExportCatalogEntry {
  readonly key: ExportReportKey;
  readonly title: string;
  readonly description: string;
  readonly sheetName: string;
  readonly requiredPermissions: readonly Permission[];
  readonly sensitive: boolean;
  readonly includeInWorkbook: boolean;
  readonly columns: readonly string[];
}

export const EXPORT_CATALOG: readonly ExportCatalogEntry[] = Object.freeze([
  {
    key: 'guests',
    title: 'Full guest list',
    description: 'Every active guest with contact details, RSVP, meal and table.',
    sheetName: 'Guests',
    requiredPermissions: ['data.export', 'guests.manage'],
    sensitive: true,
    includeInWorkbook: true,
    columns: ['Name', 'Household', 'Email', 'Phone', 'Age group', 'Plus-one of', 'RSVP', 'Meal', 'Dietary', 'Table', 'Notes'],
  },
  {
    key: 'attending',
    title: 'Attending guests',
    description: 'Confirmed guests only, for the venue head count.',
    sheetName: 'Attending',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Name', 'Household', 'Age group', 'Plus-one of', 'RSVP', 'Meal', 'Dietary', 'Table'],
  },
  {
    key: 'pending',
    title: 'Awaiting reply',
    description: 'Guests who haven’t responded, with contact details for follow-up.',
    sheetName: 'Pending',
    requiredPermissions: ['data.export', 'guests.manage'],
    sensitive: true,
    includeInWorkbook: true,
    columns: ['Name', 'Household', 'Email', 'Phone', 'Invitation status'],
  },
  {
    key: 'households',
    title: 'Households',
    description: 'Invitation groups with seat allocations, plus-one allowance and tags.',
    sheetName: 'Households',
    requiredPermissions: ['data.export', 'guests.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Household', 'Salutation', 'Active guests', 'Seats allocated', 'Plus-one allowed', 'Tags'],
  },
  {
    key: 'invitations',
    title: 'Invitation status',
    description: 'Lifecycle status and timestamps per household (never includes raw invite links).',
    sheetName: 'Invitations',
    requiredPermissions: ['data.export', 'guests.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Household', 'Primary guest', 'Guests', 'Status', 'Sent at', 'Opened at', 'Expires at'],
  },
  {
    key: 'rsvps',
    title: 'RSVP responses',
    description: 'Submitted household RSVP attendance statuses and response timestamps.',
    sheetName: 'RSVPs',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Household', 'Attending', 'Declined', 'Plus-one', 'Revision', 'Submitted at', 'Updated at'],
  },
  {
    key: 'plus_ones',
    title: 'Plus-ones',
    description: 'Households permitted a plus-one and confirmed named plus-one guests.',
    sheetName: 'Plus-ones',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Household', 'Plus-one allowed', 'Confirmed plus-one', 'Meal', 'Dietary', 'Table'],
  },
  {
    key: 'meals',
    title: 'Meal counts',
    description: 'Totals per menu option for the caterer.',
    sheetName: 'Meals',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Menu option', 'Category', 'Status', 'Count'],
  },
  {
    key: 'dietary',
    title: 'Dietary restrictions',
    description: 'Allergies and requirements, with meal and table.',
    sheetName: 'Dietary',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: true,
    includeInWorkbook: true,
    columns: ['Guest', 'Household', 'Restriction', 'Meal', 'Table'],
  },
  {
    key: 'seating',
    title: 'Seating chart',
    description: 'Table by table, with meals and dietary notes.',
    sheetName: 'Seating',
    requiredPermissions: ['data.export', 'seating.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Table', 'Capacity', 'Seat', 'Guest', 'Household', 'Meal', 'Dietary'],
  },
  {
    key: 'tables',
    title: 'Table occupancy',
    description: 'Capacity, occupied seats and remaining seats per table.',
    sheetName: 'Tables',
    requiredPermissions: ['data.export', 'seating.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Table', 'Shape', 'Capacity', 'Occupied', 'Remaining', 'Status'],
  },
  {
    key: 'table_catering',
    title: 'Table catering sheet',
    description: 'Per-table course quantities and dietary counts for banquet service.',
    sheetName: 'Table Catering',
    requiredPermissions: ['data.export', 'seating.manage', 'rsvps.manage'],
    sensitive: true,
    includeInWorkbook: true,
    columns: ['Table', 'Occupied', 'Meal breakdown', 'Missing meals', 'Dietary notes'],
  },
  {
    key: 'songs',
    title: 'Song requests',
    description: 'Grouped active guest song requests with moderation status and vote counts.',
    sheetName: 'Songs',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Title', 'Artist', 'Votes', 'Approved votes', 'Requested by'],
  },
  {
    key: 'dj_playlist',
    title: 'Approved DJ playlist',
    description: 'Approved tracks only with vote counts — zero guest contact or identity details.',
    sheetName: 'DJ Playlist',
    requiredPermissions: ['data.export', 'rsvps.manage'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Title', 'Artist', 'Approved votes'],
  },
  {
    key: 'messages',
    title: 'Private guest messages',
    description: 'Personal notes left for the couple. Restricted to owner, partner and planner.',
    sheetName: 'Messages',
    requiredPermissions: ['data.export', 'guests.manage'],
    sensitive: true,
    includeInWorkbook: false, // Never silently bundled into operational vendor workbooks
    columns: ['Author', 'Message', 'Read status', 'Submitted at'],
  },
  {
    key: 'summary',
    title: 'Wedding summary',
    description: 'High-level attendance, invitation, meal, seating and song statistics.',
    sheetName: 'Summary',
    requiredPermissions: ['data.export'],
    sensitive: false,
    includeInWorkbook: true,
    columns: ['Section', 'Metric', 'Value'],
  },
]);

export function getAuthorizedExportCatalog(principal: AuthenticatedPrincipal): Array<ExportCatalogEntry & { authorized: boolean }> {
  requireActiveWeddingAal2(principal);
  return EXPORT_CATALOG.map((entry) => ({
    ...entry,
    authorized: entry.requiredPermissions.every((p) => roleHasPermission(principal.role, p)),
  }));
}

export interface GeneratedExportPayload {
  readonly reportKey: ExportReportKey;
  readonly title: string;
  readonly sheetName: string;
  readonly filename: string;
  readonly headers: string[];
  readonly rows: SpreadsheetCell[][];
  readonly rowCount: number;
  readonly generatedAt: string;
  readonly timeZone: string;
  readonly consistency: 'bounded_read';
  readonly csvText?: string;
}

const RSVP_LABELS: Record<string, string> = {
  attending: 'Attending',
  declined: 'Declined',
  pending: 'Pending',
};

function assertExportAuthorized(principal: AuthenticatedPrincipal, reportKey: ExportReportKey): ExportCatalogEntry {
  requireActiveWeddingAal2(principal);
  const entry = EXPORT_CATALOG.find((e) => e.key === reportKey);
  if (!entry) {
    throw Errors.notFound('Requested report type is not supported.');
  }
  for (const perm of entry.requiredPermissions) {
    if (!roleHasPermission(principal.role, perm)) {
      throw Errors.forbidden(`Missing required permission: ${perm} for ${reportKey} export.`);
    }
  }
  return entry;
}

export async function generateAuthorizedExport(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  reportKey: ExportReportKey,
  query: ExportQueryInput,
  requestId: string,
  logger: Logger,
): Promise<GeneratedExportPayload> {
  const weddingId = requireActiveWeddingAal2(principal);
  const entry = assertExportAuthorized(principal, reportKey);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data: weddingRow } = await client
    .from('weddings')
    .select('slug, time_zone')
    .eq('id', weddingId)
    .single();
  const slug = weddingRow?.slug ?? 'wedding';
  const timeZone = weddingRow?.time_zone ?? 'UTC';
  const generatedAt = new Date().toISOString();

  let headers: string[] = [...entry.columns];
  let rows: SpreadsheetCell[][] = [];

  const fullName = (first: string, last: string) => `${first} ${last}`.trim();
  const matchesTag = (tags: string[] | undefined) =>
    !query.groupTag || (tags ?? []).some((t) => t.toLowerCase() === query.groupTag!.trim().toLowerCase());

  if (reportKey === 'guests' || reportKey === 'attending' || reportKey === 'pending' || reportKey === 'plus_ones') {
    const { rows: allGuestRows } = await listGuestRows(config, principal, {
      archived: 'false',
      rsvp: 'all',
      page: 1,
      pageSize: 2000,
    });
    const byGuestId = new Map(allGuestRows.map((r) => [r.guest.id, r]));
    let filtered = allGuestRows.filter((r) => {
      if (query.householdId && r.household.id !== query.householdId) return false;
      if (query.rsvpStatus !== 'all' && r.rsvpStatus !== query.rsvpStatus) return false;
      if (query.mealOptionId && r.mealOptionId !== query.mealOptionId) return false;
      if (query.tableId && r.tableId !== query.tableId) return false;
      if (!matchesTag(r.household.tags)) return false;
      return true;
    });

    if (reportKey === 'guests') {
      rows = filtered.map((g) => [
        fullName(g.guest.firstName, g.guest.lastName),
        g.household.name,
        g.guest.email ?? '',
        g.guest.phone ?? '',
        g.guest.ageGroup === 'child' ? 'Child' : 'Adult',
        g.guest.plusOneOf
          ? byGuestId.get(g.guest.plusOneOf)
            ? fullName(byGuestId.get(g.guest.plusOneOf)!.guest.firstName, byGuestId.get(g.guest.plusOneOf)!.guest.lastName)
            : 'Yes'
          : '',
        RSVP_LABELS[g.rsvpStatus] ?? g.rsvpStatus,
        g.mealLabel ?? '',
        g.dietary ?? '',
        g.tableName ?? '',
        g.guest.notes ?? '',
      ]);
    } else if (reportKey === 'attending') {
      filtered = filtered.filter((g) => g.rsvpStatus === 'attending');
      const includeContacts = roleHasPermission(principal.role, 'guests.manage');
      if (includeContacts) {
        headers = ['Name', 'Household', 'Email', 'Phone', 'Age group', 'Plus-one of', 'RSVP', 'Meal', 'Dietary', 'Table', 'Notes'];
        rows = filtered.map((g) => [
          fullName(g.guest.firstName, g.guest.lastName),
          g.household.name,
          g.guest.email ?? '',
          g.guest.phone ?? '',
          g.guest.ageGroup === 'child' ? 'Child' : 'Adult',
          g.guest.plusOneOf
            ? byGuestId.get(g.guest.plusOneOf)
              ? fullName(byGuestId.get(g.guest.plusOneOf)!.guest.firstName, byGuestId.get(g.guest.plusOneOf)!.guest.lastName)
              : 'Yes'
            : '',
          'Attending',
          g.mealLabel ?? '',
          g.dietary ?? '',
          g.tableName ?? '',
          g.guest.notes ?? '',
        ]);
      } else {
        rows = filtered.map((g) => [
          fullName(g.guest.firstName, g.guest.lastName),
          g.household.name,
          g.guest.ageGroup === 'child' ? 'Child' : 'Adult',
          g.guest.plusOneOf
            ? byGuestId.get(g.guest.plusOneOf)
              ? fullName(byGuestId.get(g.guest.plusOneOf)!.guest.firstName, byGuestId.get(g.guest.plusOneOf)!.guest.lastName)
              : 'Yes'
            : '',
          'Attending',
          g.mealLabel ?? '',
          g.dietary ?? '',
          g.tableName ?? '',
        ]);
      }
    } else if (reportKey === 'pending') {
      filtered = filtered.filter((g) => g.rsvpStatus === 'pending');
      rows = filtered.map((g) => [
        fullName(g.guest.firstName, g.guest.lastName),
        g.household.name,
        g.guest.email ?? '',
        g.guest.phone ?? '',
        g.invitation.status.replace('_', ' '),
      ]);
    } else if (reportKey === 'plus_ones') {
      const hhSeen = new Map<string, { name: string; plusOneAllowed: boolean; plusOneRow?: (typeof allGuestRows)[number] }>();
      for (const g of filtered) {
        if (!hhSeen.has(g.household.id) && (g.household.plusOneAllowed || g.guest.plusOneOf)) {
          hhSeen.set(g.household.id, { name: g.household.name, plusOneAllowed: g.household.plusOneAllowed });
        }
        if (g.guest.plusOneOf && hhSeen.has(g.household.id)) {
          hhSeen.get(g.household.id)!.plusOneRow = g;
        }
      }
      rows = [...hhSeen.values()].map((item) => [
        item.name,
        item.plusOneAllowed ? 'Yes' : 'No',
        item.plusOneRow ? fullName(item.plusOneRow.guest.firstName, item.plusOneRow.guest.lastName) : '',
        item.plusOneRow?.mealLabel ?? '',
        item.plusOneRow?.dietary ?? '',
        item.plusOneRow?.tableName ?? '',
      ]);
    }
  } else if (reportKey === 'households') {
    const [hhRes, gRes] = await Promise.all([
      client.from('households').select('id, name, salutation, seats_allocated, plus_one_allowed, tags').eq('wedding_id', weddingId).order('name'),
      client.from('guests').select('household_id').eq('wedding_id', weddingId).is('archived_at', null),
    ]);
    if (hhRes.error || gRes.error) throw Errors.forbidden('Unable to load households for export.');
    const counts = new Map<string, number>();
    for (const g of gRes.data ?? []) {
      counts.set(g.household_id, (counts.get(g.household_id) ?? 0) + 1);
    }
    rows = (hhRes.data ?? [])
      .filter((h) => (!query.householdId || h.id === query.householdId) && matchesTag(h.tags))
      .map((h) => [
        h.name,
        h.salutation,
        counts.get(h.id) ?? 0,
        h.seats_allocated,
        h.plus_one_allowed ? 'Yes' : 'No',
        (h.tags ?? []).join('; '),
      ]);
  } else if (reportKey === 'invitations') {
    const invRows = await listInvitations(config, principal, { includeInactive: 'true' });
    rows = invRows
      .filter((r) => {
        if (query.householdId && r.household.id !== query.householdId) return false;
        if (query.invitationStatus !== 'all' && r.invitation.status !== query.invitationStatus) return false;
        return matchesTag(r.household.tags);
      })
      .map((r) => [
        r.household.name,
        fullName(r.primaryGuest.firstName, r.primaryGuest.lastName),
        r.guestCount,
        r.invitation.status.replace('_', ' '),
        r.invitation.sentAt ?? '',
        r.invitation.openedAt ?? '',
        r.invitation.expiresAt,
      ]);
  } else if (reportKey === 'rsvps') {
    const [rsvps, hhRes] = await Promise.all([
      listAdminRsvps(config, principal, {
        status: query.rsvpStatus === 'attending' || query.rsvpStatus === 'declined' ? query.rsvpStatus : 'all',
        householdId: query.householdId,
        limit: 500,
      }),
      client.from('households').select('id, name').eq('wedding_id', weddingId),
    ]);
    const hhMap = new Map((hhRes.data ?? []).map((h) => [h.id, h.name]));
    rows = rsvps.map((r) => [
      hhMap.get(r.householdId) ?? 'Household',
      r.responses.filter((x) => x.attending).length + (r.plusOne ? 1 : 0),
      r.responses.filter((x) => !x.attending).length,
      r.plusOne?.fullName ?? '',
      r.revision,
      r.submittedAt,
      r.updatedAt,
    ]);
  } else if (reportKey === 'meals') {
    const meals = await getMealSummary(config, principal);
    const filteredOpts = query.mealOptionId
      ? meals.byOption.filter((o) => o.optionId === query.mealOptionId)
      : meals.byOption;
    rows = [
      ...filteredOpts.map((o) => [o.label, o.category, o.active ? 'Active' : 'Archived', o.count]),
      ...(query.mealOptionId ? [] : [['Missing selections', '', '', meals.missingSelections]]),
    ];
  } else if (reportKey === 'dietary') {
    const meals = await getMealSummary(config, principal);
    rows = meals.dietary.map((d) => [d.guestName, d.householdName, d.restriction, d.mealLabel ?? '', d.tableName ?? '']);
  } else if (reportKey === 'seating' || reportKey === 'tables' || reportKey === 'table_catering') {
    const plan = await getSeatingPlan(config, principal);
    const filteredTables = query.tableId ? plan.tables.filter((t) => t.id === query.tableId) : plan.tables;

    if (reportKey === 'seating') {
      const guestById = new Map(plan.eligibleGuests.map((g) => [g.guestId, g]));
      for (const t of filteredTables) {
        const assigned = plan.assignments.filter((a) => a.tableId === t.id);
        for (const a of assigned) {
          const g = guestById.get(a.guestId);
          if (!g) continue;
          rows.push([
            t.name,
            t.capacity,
            a.seatNumber ?? '',
            fullName(g.firstName, g.lastName),
            g.householdName,
            g.mealLabel ?? '',
            g.dietary ?? '',
          ]);
        }
      }
    } else if (reportKey === 'tables') {
      rows = filteredTables.map((t) => [
        t.name,
        t.shape,
        t.capacity,
        t.occupancy ?? 0,
        t.remaining ?? t.capacity,
        t.isFull ? 'Full' : 'Open',
      ]);
    } else {
      const cateringByTable = new Map(plan.tableCatering.map((tc) => [tc.tableId, tc]));
      rows = filteredTables.map((t) => {
        const tc = cateringByTable.get(t.id);
        const mealStr = (tc?.byOption ?? [])
          .filter((o) => o.count > 0)
          .map((o) => `${o.count} ${o.label}`)
          .join('; ');
        const dietStr = (tc?.dietary ?? []).map((d) => `${d.guestName}: ${d.restriction}`).join('; ');
        return [t.name, tc?.occupiedSeats ?? 0, mealStr, tc?.missingSelections ?? 0, dietStr];
      });
    }
  } else if (reportKey === 'songs') {
    const summary = await getSongsSummary(config, principal, {
      status: query.songStatus,
      includeArchived: false,
    });
    const groups =
      query.songStatus === 'all'
        ? summary.groups
        : summary.groups.filter((g) =>
            query.songStatus === 'approved'
              ? g.approvedVotes > 0
              : query.songStatus === 'pending'
                ? g.pendingVotes > 0
                : g.rejectedVotes > 0,
          );
    rows = groups.map((g) => [g.title, g.artist, g.votes, g.approvedVotes, g.requestedBy.join('; ')]);
  } else if (reportKey === 'dj_playlist') {
    const summary = await getSongsSummary(config, principal, { includeArchived: false });
    rows = summary.approvedPlaylist.map((p) => [p.title, p.artist, p.votes]);
  } else if (reportKey === 'messages') {
    const messages = await listGuestMessages(config, principal, { includeArchived: false });
    rows = messages
      .filter((m) => !query.householdId || m.householdId === query.householdId)
      .map((m) => [m.authorName, m.body, m.readAt ? 'Read' : 'Unread', m.createdAt]);
  } else if (reportKey === 'summary') {
    const overview = await getEnrichedDashboardOverview(config, principal);
    const a = overview.analytics;
    rows = [
      ['Attendance', 'Invited guests', a.attendance.invited],
      ['Attendance', 'Confirmed attending (incl. plus-ones)', a.attendance.attending],
      ['Attendance', 'Declined guests', a.attendance.declined],
      ['Attendance', 'Pending guests', a.attendance.pending],
      ['Attendance', 'Confirmed plus-ones', a.attendance.confirmedPlusOnes],
      ['Attendance', 'Household response rate (%)', a.progress.rsvpCompletionPct],
      ['Invitations', 'Eligible households', a.invitations.eligibleHouseholds],
      ['Invitations', 'Active invitations generated', a.invitations.generated],
      ['Invitations', 'Invitations opened', a.invitations.opened],
      ['Meals', 'Meals selected', a.meals.selected],
      ['Meals', 'Missing meal selections', a.meals.missingSelections],
      ['Meals', 'Dietary notes count', a.meals.dietaryCount],
      ['Seating', 'Active tables', a.seating.tableCount],
      ['Seating', 'Seated confirmed guests', a.seating.seatedAttendees],
      ['Seating', 'Unassigned confirmed guests', a.seating.unassignedAttendees],
      ['Songs', 'Active song requests', a.songsAndMessages.totalSongRequests],
      ['Songs', 'Approved DJ playlist tracks', a.songsAndMessages.approvedPlaylistCount],
    ];
    if (a.songsAndMessages.privateMessagesAuthorized && a.songsAndMessages.messageCount !== null) {
      rows.push(['Messages', 'Active private guest messages', a.songsAndMessages.messageCount]);
      rows.push(['Messages', 'Unread private messages', a.songsAndMessages.unreadMessageCount ?? 0]);
    }
  }

  if (rows.length > MAX_EXPORT_ROWS) {
    throw Errors.validation(
      `Requested report contains ${rows.length} rows, exceeding the maximum export limit of ${MAX_EXPORT_ROWS} rows. Apply a filter and try again.`,
    );
  }

  const format = query.format;
  const filename = sanitizeDownloadFilename(`${slug}-${reportKey}`, format);

  // Record non-sensitive export audit in PostgreSQL (`import_jobs` + `audit_logs`)
  const { error: auditErr } = await client.rpc('record_data_export_audit', {
    p_wedding_id: weddingId,
    p_report_key: reportKey,
    p_format: format,
    p_row_count: rows.length,
    p_file_name: filename,
    p_filters: {
      ...(query.rsvpStatus !== 'all' ? { rsvpStatus: query.rsvpStatus } : {}),
      ...(query.invitationStatus !== 'all' ? { invitationStatus: query.invitationStatus } : {}),
      ...(query.householdId ? { householdId: query.householdId } : {}),
      ...(query.mealOptionId ? { mealOptionId: query.mealOptionId } : {}),
      ...(query.tableId ? { tableId: query.tableId } : {}),
      ...(query.songStatus !== 'all' ? { songStatus: query.songStatus } : {}),
      ...(query.groupTag ? { groupTag: query.groupTag } : {}),
    },
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (auditErr) {
    mapPgError(auditErr);
  }

  logger.info('data.exported', {
    weddingId,
    reportKey,
    format,
    rowCount: rows.length,
  });

  return {
    reportKey,
    title: entry.title,
    sheetName: entry.sheetName,
    filename,
    headers,
    rows,
    rowCount: rows.length,
    generatedAt,
    timeZone,
    consistency: 'bounded_read',
    ...(format === 'csv' ? { csvText: encodeCsv(headers, rows) } : {}),
  };
}
