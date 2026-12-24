/**
 * Centralized spreadsheet-safe CSV helpers (RFC 4180 + formula-injection defense).
 *
 * Compatibility note:
 * - Any string cell whose raw or leading-whitespace/control-stripped text starts
 *   with a spreadsheet formula trigger (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`,
 *   control characters, or Unicode formula equivalents such as `＝`, `＋`, `－`,
 *   `＠`, `−`) is prefixed with a leading single quote (`'`).
 * - Because CSV has no native "text-only" cell type, leading-apostrophe
 *   sanitization is the industry-standard OWASP defense; plain-text CSV viewers
 *   and some spreadsheet import wizards may display the leading `'` visibly on
 *   affected strings (including international phone numbers starting with `+`).
 * - For XLSX exports (`write-excel-file`), callers must ALSO write user-controlled
 *   cells with `type: String` AND pass them through `sanitizeSpreadsheetCell` so
 *   values cannot execute on open or if re-edited/copied into another sheet.
 */

export type CsvCell = string | number | boolean | null | undefined;

/** Quote any field containing quotes, commas, semicolons, tabs or line breaks to prevent cell splitting across locales. */
const NEEDS_QUOTING = /[",;\t\r\n]/;

/** Control characters (C0/C1) and Unicode line/paragraph separators at the start of a cell. */
const STARTS_WITH_CONTROL = /^[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/** Leading whitespace, control, zero-width and bidi format characters that spreadsheet parsers may skip before a formula prefix. */
const LEADING_IGNORABLE = /^[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060\uFEFF]+/;

/** ASCII and non-NFKC-collapsing Unicode formula prefixes. */
const FORMULA_PREFIX = /^[=+\-@\u2212\u2795\u2796\u2A75\u2A76]/;

/**
 * Sanitize a string for safe inclusion in CSV or XLSX cells.
 * Preserves Unicode text and internal punctuation while neutralizing formula
 * triggers (including leading whitespace, control chars and fullwidth/Unicode variants).
 */
export function sanitizeSpreadsheetCell(raw: string): string {
  // Strip NUL bytes that can truncate downstream C/spreadsheet parsers.
  const value = raw.replace(/\u0000/g, '');
  if (!value) return '';

  if (STARTS_WITH_CONTROL.test(value)) {
    return `'${value}`;
  }

  const stripped = value.replace(LEADING_IGNORABLE, '');
  if (!stripped) return value;

  const lead = stripped.slice(0, 2);
  if (FORMULA_PREFIX.test(lead) || FORMULA_PREFIX.test(lead.normalize('NFKC'))) {
    return `'${value}`;
  }

  return value;
}

function encodeCsvCell(cell: CsvCell): string {
  if (cell === null || cell === undefined) return '';
  let text: string;
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return '';
    // Non-negative finite numeric literals (counts, votes, capacities) are safe; negative numbers are sanitized.
    text = cell < 0 ? sanitizeSpreadsheetCell(String(cell)) : String(cell);
  } else if (typeof cell === 'boolean') {
    text = cell ? 'true' : 'false';
  } else {
    text = sanitizeSpreadsheetCell(String(cell));
  }
  return NEEDS_QUOTING.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(headers: string[], rows: CsvCell[][]): string {
  // UTF-8 BOM so Excel opens accented Unicode names correctly.
  return '\uFEFF' + [headers, ...rows].map((r) => r.map(encodeCsvCell).join(',')).join('\r\n');
}

/** Parse CSV text into rows of strings. Handles quotes, escaped quotes and CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',' || ch === ';' || ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}
