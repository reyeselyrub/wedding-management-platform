/**
 * Worker-side spreadsheet safety, RFC 4180 CSV parsing/encoding, formula
 * injection defense, download filename sanitization, and canonical payload
 * hashing (Web Crypto SHA-256).
 *
 * Mirrors `src/utils/csv.ts` so server-generated CSV downloads and client-side
 * demo/XLSX exports enforce identical OWASP spreadsheet-injection protections.
 */

export type SpreadsheetCell = string | number | boolean | null | undefined;

const NEEDS_QUOTING = /[",;\t\r\n]/;
// eslint-disable-next-line no-control-regex
const STARTS_WITH_CONTROL = /^[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
// eslint-disable-next-line no-control-regex
const LEADING_IGNORABLE = /^[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060\uFEFF]+/;
const FORMULA_PREFIX = /^[=+\-@\u2212\u2795\u2796\u2A75\u2A76]/;

/**
 * Neutralize spreadsheet formula triggers (including leading whitespace,
 * control characters, and Unicode equivalents) by prefixing `'`.
 */
export function sanitizeSpreadsheetCell(raw: string): string {
  // eslint-disable-next-line no-control-regex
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

/**
 * Detect whether an untrusted imported cell begins with a spreadsheet formula
 * trigger. Used during import validation to reject formula-containing cells
 * in critical identity fields (names, households, emails, tags).
 */
export function hasSpreadsheetFormulaTrigger(raw: string, options?: { allowLeadingPlus?: boolean }): boolean {
  if (!raw) return false;
  if (STARTS_WITH_CONTROL.test(raw)) return true;
  const stripped = raw.replace(LEADING_IGNORABLE, '');
  if (!stripped) return false;
  const lead = stripped.slice(0, 2);
  const norm = lead.normalize('NFKC');
  if (options?.allowLeadingPlus && (stripped[0] === '+' || norm[0] === '+')) {
    // Allow international phone prefixes like `+44 7700 900711`, but reject formulas like `+CMD|...` or `+=1`
    return !/^\+\d[\d\s().-]{4,38}$/.test(stripped);
  }
  return FORMULA_PREFIX.test(lead) || FORMULA_PREFIX.test(norm);
}

function encodeCsvCell(cell: SpreadsheetCell): string {
  if (cell === null || cell === undefined) return '';
  let text: string;
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return '';
    text = cell < 0 ? sanitizeSpreadsheetCell(String(cell)) : String(cell);
  } else if (typeof cell === 'boolean') {
    text = cell ? 'true' : 'false';
  } else {
    text = sanitizeSpreadsheetCell(String(cell));
  }
  return NEEDS_QUOTING.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function encodeCsv(headers: string[], rows: SpreadsheetCell[][]): string {
  return '\uFEFF' + [headers, ...rows].map((r) => r.map(encodeCsvCell).join(',')).join('\r\n');
}

/**
 * Bounded RFC 4180 CSV parser (comma, semicolon, or tab separated) with strict
 * row, column, and cell-length protections against malformed/huge files.
 */
export function parseCsvBounded(
  text: string,
  limits: { maxRows: number; maxColumns: number; maxCellLength?: number } = {
    maxRows: 1000,
    maxColumns: 30,
    maxCellLength: 1000,
  },
): { headers: string[]; rows: string[][] } {
  const maxCellLen = limits.maxCellLength ?? 1000;
  // eslint-disable-next-line no-control-regex
  if (/\u0000/.test(text)) {
    throw new Error('Spreadsheet contains invalid NUL bytes.');
  }
  const src = text.replace(/^\uFEFF/, '');
  const table: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === ';' || ch === '\t') {
      if (cell.length > maxCellLen) {
        throw new Error(`A cell exceeds the maximum length of ${maxCellLen} characters.`);
      }
      row.push(cell);
      if (row.length > limits.maxColumns) {
        throw new Error(`Spreadsheet exceeds maximum of ${limits.maxColumns} columns.`);
      }
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      if (cell.length > maxCellLen) {
        throw new Error(`A cell exceeds the maximum length of ${maxCellLen} characters.`);
      }
      row.push(cell);
      if (row.length > limits.maxColumns) {
        throw new Error(`Spreadsheet exceeds maximum of ${limits.maxColumns} columns.`);
      }
      if (row.some((c) => c.trim() !== '')) {
        table.push(row);
        if (table.length > limits.maxRows + 1) {
          throw new Error(`Spreadsheet exceeds maximum of ${limits.maxRows} guest rows.`);
        }
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unclosed quoted cell.');
  }

  if (cell !== '' || row.length > 0) {
    if (cell.length > maxCellLen) {
      throw new Error(`A cell exceeds the maximum length of ${maxCellLen} characters.`);
    }
    row.push(cell);
    if (row.length > limits.maxColumns) {
      throw new Error(`Spreadsheet exceeds maximum of ${limits.maxColumns} columns.`);
    }
    if (row.some((c) => c.trim() !== '')) {
      table.push(row);
      if (table.length > limits.maxRows + 1) {
        throw new Error(`Spreadsheet exceeds maximum of ${limits.maxRows} guest rows.`);
      }
    }
  }

  if (table.length < 2) {
    throw new Error('The file needs a header row and at least one guest row.');
  }

  const [rawHeaders, ...rows] = table;
  const headers = rawHeaders!.map((h) => h.trim());
  return { headers, rows };
}

/**
 * Sanitize untrusted filename stems for safe `Content-Disposition` headers.
 * Strips path separators, CRLF, quotes, and non-ASCII characters.
 */
export function sanitizeDownloadFilename(stem: string, extension: 'csv' | 'xlsx' | 'json'): string {
  const safeStem = stem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);

  return `${safeStem || 'wedding-report'}.${extension}`;
}

/**
 * Compute deterministic PostgreSQL bytea hex literal (`\x...`) of SHA-256 over
 * canonical normalized import rows.
 */
export async function computePayloadHashHex(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `\\x${hex}`;
}
