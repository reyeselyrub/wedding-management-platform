/**
 * Spreadsheet import — pure, framework-free logic (easy to unit test and to
 * move server-side). CSV is parsed natively; XLSX is parsed by the lazily
 * loaded `read-excel-file` package so it never touches the main bundle.
 */
import type { ImportGuestRow } from '@/services/contracts';
import { parseCsv } from '@/utils/csv';

export type ImportField =
  | 'householdName'
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'ageGroup'
  | 'plusOneAllowed'
  | 'tags'
  | 'notes';

export const IMPORT_FIELDS: Array<{ key: ImportField; label: string; required: boolean; hint: string }> = [
  { key: 'householdName', label: 'Household', required: true, hint: 'Guests sharing a household get one invitation.' },
  { key: 'firstName', label: 'First name', required: true, hint: '' },
  { key: 'lastName', label: 'Last name', required: true, hint: '' },
  { key: 'email', label: 'Email', required: false, hint: 'Needed to send the invitation.' },
  { key: 'phone', label: 'Phone', required: false, hint: 'Kept as text (e.g. +44 7700 900711).' },
  { key: 'ageGroup', label: 'Child?', required: false, hint: '“child”, “yes”, “kid” → child' },
  { key: 'plusOneAllowed', label: 'Plus-one allowed', required: false, hint: '“yes”, “true”, “1”' },
  { key: 'tags', label: 'Tags', required: false, hint: 'Comma or semicolon separated' },
  { key: 'notes', label: 'Notes', required: false, hint: 'Optional planning note (max 500 chars)' },
];

export type ColumnMapping = Record<ImportField, number | null>;

export interface ParsedSheet {
  fileName: string;
  headers: string[];
  rows: string[][];
}

export const MAX_IMPORT_ROWS = 1000;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class ImportError extends Error {}

export async function parseSpreadsheet(file: File): Promise<ParsedSheet> {
  if (file.size > MAX_FILE_BYTES) throw new ImportError('This file is larger than 2 MB. Please split it into smaller files.');
  const name = file.name.toLowerCase();
  let table: string[][];
  if (name.endsWith('.csv') || file.type === 'text/csv') {
    table = parseCsv(await file.text());
  } else if (name.endsWith('.xlsx')) {
    try {
      const { default: readXlsxFile } = await import('read-excel-file');
      const rows = await readXlsxFile(file);
      table = rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c))));
    } catch {
      throw new ImportError('We couldn’t read this Excel file. Try saving it again as .xlsx or export it as CSV.');
    }
  } else {
    throw new ImportError('Please upload a .csv or .xlsx file.');
  }
  if (table.length < 2) throw new ImportError('The file needs a header row and at least one guest.');
  const [headers, ...rows] = table;
  if (rows.length > MAX_IMPORT_ROWS) throw new ImportError(`Please import at most ${MAX_IMPORT_ROWS} rows at a time.`);
  return { fileName: file.name, headers: headers!.map((h) => h.trim()), rows };
}

const SYNONYMS: Record<ImportField, string[]> = {
  householdName: ['household', 'household name', 'family', 'party', 'group', 'invitation'],
  firstName: ['first name', 'first', 'given name', 'firstname', 'forename'],
  lastName: ['last name', 'last', 'surname', 'family name', 'lastname'],
  email: ['email', 'e-mail', 'email address', 'mail'],
  phone: ['phone', 'mobile', 'telephone', 'cell', 'phone number'],
  ageGroup: ['child', 'age group', 'age', 'kid', 'is child'],
  plusOneAllowed: ['plus one', 'plus-one', '+1', 'plus one allowed', 'guest allowed'],
  tags: ['tags', 'tag', 'group tags', 'category', 'side'],
  notes: ['notes', 'note', 'guest notes'],
};

export function guessMapping(headers: string[]): ColumnMapping {
  const norm = headers.map((h) => h.toLowerCase().replace(/[_]/g, ' ').trim());
  const mapping = {} as ColumnMapping;
  for (const field of IMPORT_FIELDS) {
    const idx = norm.findIndex((h) => SYNONYMS[field.key].includes(h));
    mapping[field.key] = idx >= 0 ? idx : null;
  }
  return mapping;
}

export interface RowIssue {
  line: number;
  message: string;
}

export interface ValidationResult {
  valid: Array<{ line: number; row: ImportGuestRow }>;
  invalid: Array<{ line: number; cells: string[]; errors: string[] }>;
  duplicates: RowIssue[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FORMULA_LEAD = /^[\s\u0000-\u001F\u007F]*[=+\-@\u2212\u2795\u2796\u2A75\u2A76]/;
const truthy = (v: string) => ['yes', 'y', 'true', '1', 'x', 'allowed'].includes(v.trim().toLowerCase());

export function extractMappedRows(sheet: ParsedSheet, mapping: ColumnMapping): Array<{ line: number; row: ImportGuestRow }> {
  const cell = (row: string[], f: ImportField) => (mapping[f] === null ? '' : (row[mapping[f]!] ?? '').trim());
  return sheet.rows.map((cells, i) => {
    const line = i + 2;
    const notes = cell(cells, 'notes') || undefined;
    return {
      line,
      row: {
        line,
        householdName: cell(cells, 'householdName'),
        firstName: cell(cells, 'firstName'),
        lastName: cell(cells, 'lastName'),
        email: cell(cells, 'email') || undefined,
        phone: cell(cells, 'phone') || undefined,
        ageGroup: /child|kid|yes|true|1/i.test(cell(cells, 'ageGroup')) ? 'child' : 'adult',
        plusOneAllowed: truthy(cell(cells, 'plusOneAllowed')),
        tags: cell(cells, 'tags')
          .split(/[;,]/)
          .map((t) => t.trim())
          .filter(Boolean),
        ...(notes ? { notes } : {}),
      },
    };
  });
}

export function validateRows(sheet: ParsedSheet, mapping: ColumnMapping, existing: Array<{ firstName: string; lastName: string; email?: string }>): ValidationResult {
  const result: ValidationResult = { valid: [], invalid: [], duplicates: [] };
  const cell = (row: string[], f: ImportField) => (mapping[f] === null ? '' : (row[mapping[f]!] ?? '').trim());
  const existingNames = new Set(existing.map((g) => `${g.firstName} ${g.lastName}`.toLowerCase()));
  const existingEmails = new Set(existing.map((g) => g.email?.toLowerCase()).filter(Boolean));
  const seenNames = new Map<string, number>();
  const seenEmails = new Map<string, number>();

  sheet.rows.forEach((cells, i) => {
    const line = i + 2; // header is line 1
    const errors: string[] = [];
    const notes = cell(cells, 'notes') || undefined;
    const row: ImportGuestRow = {
      line,
      householdName: cell(cells, 'householdName'),
      firstName: cell(cells, 'firstName'),
      lastName: cell(cells, 'lastName'),
      email: cell(cells, 'email') || undefined,
      phone: cell(cells, 'phone') || undefined,
      ageGroup: /child|kid|yes|true|1/i.test(cell(cells, 'ageGroup')) ? 'child' : 'adult',
      plusOneAllowed: truthy(cell(cells, 'plusOneAllowed')),
      tags: cell(cells, 'tags')
        .split(/[;,]/)
        .map((t) => t.trim())
        .filter(Boolean),
      ...(notes ? { notes } : {}),
    };
    if (!row.householdName) errors.push('Household is missing');
    if (!row.firstName) errors.push('First name is missing');
    if (!row.lastName) errors.push('Last name is missing');
    if (row.firstName.length > 80 || row.lastName.length > 80) errors.push('Name is longer than 80 characters');
    if (FORMULA_LEAD.test(row.householdName) || FORMULA_LEAD.test(row.firstName) || FORMULA_LEAD.test(row.lastName)) {
      errors.push('Formula-leading characters (=, +, -, @) are not allowed in names or households');
    }
    if (row.email && !EMAIL.test(row.email)) errors.push(`“${row.email}” is not a valid email`);
    if (row.phone && !/^[+\d][\d\s().-]{5,}$/.test(row.phone)) errors.push(`“${row.phone}” doesn’t look like a phone number`);
    if (row.notes && row.notes.length > 500) errors.push('Notes exceed 500 characters');

    if (errors.length) {
      result.invalid.push({ line, cells, errors });
      return;
    }
    const nameKey = `${row.firstName} ${row.lastName}`.toLowerCase();
    if (existingNames.has(nameKey)) result.duplicates.push({ line, message: `${row.firstName} ${row.lastName} is already on your guest list` });
    else if (seenNames.has(nameKey)) result.duplicates.push({ line, message: `${row.firstName} ${row.lastName} also appears on line ${seenNames.get(nameKey)}` });
    if (row.email) {
      const e = row.email.toLowerCase();
      if (existingEmails.has(e)) result.duplicates.push({ line, message: `${row.email} already belongs to an existing guest` });
      else if (seenEmails.has(e)) result.duplicates.push({ line, message: `${row.email} is also used on line ${seenEmails.get(e)}` });
      seenEmails.set(e, line);
    }
    seenNames.set(nameKey, line);
    result.valid.push({ line, row });
  });
  return result;
}

/** Downloadable template + realistic sample (includes deliberate mistakes for the demo). */
export const TEMPLATE_CSV = 'Household,First name,Last name,Email,Phone,Child,Plus one,Tags,Notes\n';

export const SAMPLE_CSV = [
  'Household,First name,Last name,Email,Phone,Child,Plus one,Tags',
  'Ashworth,Clementine,Ashworth,clementine.ashworth@example.com,+44 7700 900711,,no,friends',
  'Ashworth,Felix,Ashworth,,,,,friends',
  'Delacroix family,Mathilde,Delacroix,mathilde.d@example.com,,,no,family',
  'Delacroix family,Bastien,Delacroix,,,,,family',
  'Delacroix family,Léonie,Delacroix,,,yes,,family; kids',
  'Ibsen,Nils,Ibsen,nils.ibsen@example,,,yes,work',
  'Moreno,,Moreno,lucia.moreno@example.com,,,,work',
  'Vance,Eliza,Vance,eliza.vance@example.com,,,,university',
  'Quint,Henrietta,Quint,henrietta.quint@example.com,+1 555 0199,,yes,friends',
].join('\n');
