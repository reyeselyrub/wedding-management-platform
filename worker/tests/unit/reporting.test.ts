import { describe, expect, it } from 'vitest';
import type { AuthenticatedPrincipal } from '../../auth/types';
import {
  exportQuerySchema,
  importCommitRequestSchema,
  importPreviewRequestSchema,
} from '../../schemas/reporting';
import {
  getAuthorizedExportCatalog,
  validateAndClassifyImportRows,
} from '../../services/importExportService';
import {
  encodeCsv,
  hasSpreadsheetFormulaTrigger,
  parseCsvBounded,
  sanitizeDownloadFilename,
  sanitizeSpreadsheetCell,
} from '../../services/spreadsheetSafety';

function fakePrincipal(role: AuthenticatedPrincipal['role']): AuthenticatedPrincipal {
  return {
    sessionId: 'sess-1',
    userId: 'user-1',
    email: 'admin@example.test',
    fullName: 'Test Admin',
    aal: 'aal2',
    weddingId: '11111111-1111-4111-8111-111111111111',
    role,
    memberships: [],
    verifiedAccessToken: 'fake-token',
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };
}

describe('Phase 6D Spreadsheet Safety, Imports, Exports & RBAC (unit)', () => {
  it('1. Neutralizes CSV formula injection across ASCII, whitespace, control & Unicode variants while preserving normal text', () => {
    expect(sanitizeSpreadsheetCell('=CMD|\'/C calc\'!A0')).toBe("'=CMD|'/C calc'!A0");
    expect(sanitizeSpreadsheetCell('  +1+1')).toBe("'  +1+1");
    expect(sanitizeSpreadsheetCell('-2+3')).toBe("'-2+3");
    expect(sanitizeSpreadsheetCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeSpreadsheetCell('\t=HYPERLINK("http://evil.test")')).toBe("'\t=HYPERLINK(\"http://evil.test\")");
    expect(sanitizeSpreadsheetCell('\uFF1D1+1')).toBe("'\uFF1D1+1");
    expect(sanitizeSpreadsheetCell("O'Connor & Léonie")).toBe("O'Connor & Léonie");

    expect(hasSpreadsheetFormulaTrigger('=SUM(A1:A2)')).toBe(true);
    expect(hasSpreadsheetFormulaTrigger('+44 7700 900711', { allowLeadingPlus: true })).toBe(false);
    expect(hasSpreadsheetFormulaTrigger('+CMD|calc', { allowLeadingPlus: true })).toBe(true);

    const csv = encodeCsv(['Guest', 'Notes'], [["Léonie O'Connor", '=1+1']]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("Léonie O'Connor,'=1+1");
  });

  it('2. Parses RFC 4180 CSV with strict row, column, cell-length, quote and NUL protections', () => {
    const parsed = parseCsvBounded('\uFEFFHousehold,First name,Last name\r\n"Delacroix, Family",Léonie,"O""Connor"\r\n');
    expect(parsed.headers).toEqual(['Household', 'First name', 'Last name']);
    expect(parsed.rows).toEqual([['Delacroix, Family', 'Léonie', 'O"Connor']]);

    expect(() => parseCsvBounded('H,F,L\nA,B,C\u0000D')).toThrow(/NUL/);
    expect(() => parseCsvBounded('H,F,L\n"unclosed,B,C')).toThrow(/unclosed/);
    expect(() => parseCsvBounded('H,F,L\n1,2,3\n4,5,6', { maxRows: 1, maxColumns: 10 })).toThrow(/maximum of 1/);
    expect(() => parseCsvBounded('A,B,C,D\n1,2,3,4', { maxRows: 10, maxColumns: 3 })).toThrow(/maximum of 3 columns/);
  });

  it('3. Sanitizes untrusted download filenames against CRLF and path traversal injection', () => {
    expect(sanitizeDownloadFilename('../../evil\r\nSet-Cookie: x=1', 'csv')).toBe('evil-set-cookie-x-1.csv');
    expect(sanitizeDownloadFilename('Éléonore & Jean-Luc — Guests', 'xlsx')).toBe('eleonore-jean-luc-guests.xlsx');
    expect(sanitizeDownloadFilename('   ', 'csv')).toBe('wedding-report.csv');
  });

  it('4. Classifies valid/invalid/formula rows, shared household emails, existing households & same-name guests accurately', () => {
    const existingHhId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const result = validateAndClassifyImportRows({
      existingHouseholds: [{ id: existingHhId, name: 'Vance Family' }],
      existingGuests: [
        {
          id: 'g-1',
          household_id: existingHhId,
          first_name: 'Eliza',
          last_name: 'Vance',
          email: 'vance.home@example.test',
        },
      ],
      rawRows: [
        {
          line: 2,
          householdName: 'Vance Family',
          firstName: 'Thomas',
          lastName: 'Vance',
          email: 'vance.home@example.test',
          phone: '+44 7700 900711',
        },
        {
          line: 3,
          householdName: 'Other Branch',
          firstName: 'Eliza',
          lastName: 'Vance',
        },
        {
          line: 4,
          householdName: 'Bad Formula HH',
          firstName: '=1+1',
          lastName: 'Inject',
        },
        {
          line: 5,
          householdName: 'Missing Email HH',
          firstName: 'Nils',
          lastName: 'Ibsen',
          email: 'not-an-email',
        },
      ],
    });

    expect(result.valid).toHaveLength(2);
    expect(result.invalid).toHaveLength(2);
    expect(result.existingHouseholdsMatched).toBe(1);
    expect(result.newHouseholds).toBe(1);

    // Line 2 shares email in same household -> informational only
    expect(result.duplicates.some((d) => d.line === 2 && d.kind === 'shared_email' && d.severity === 'info')).toBe(true);
    // Line 3 is same-name guest in different household -> warning (can be confirmed)
    expect(result.duplicates.some((d) => d.line === 3 && d.kind === 'existing_guest_name' && d.severity === 'warning')).toBe(true);
    // Line 4 rejected for formula prefix
    expect(result.invalid.find((x) => x.line === 4)?.errors[0]).toMatch(/formula/i);
  });

  it('5. Enforces exact 5-role export catalog authorization boundaries (especially private messages & contacts)', () => {
    const ownerCatalog = getAuthorizedExportCatalog(fakePrincipal('owner'));
    const coordCatalog = getAuthorizedExportCatalog(fakePrincipal('coordinator'));
    const viewerCatalog = getAuthorizedExportCatalog(fakePrincipal('viewer'));

    expect(ownerCatalog.every((r) => r.authorized)).toBe(true);
    expect(ownerCatalog.find((r) => r.key === 'messages')?.includeInWorkbook).toBe(false);
    expect(viewerCatalog.every((r) => !r.authorized)).toBe(true);

    expect(coordCatalog.find((r) => r.key === 'meals')?.authorized).toBe(true);
    expect(coordCatalog.find((r) => r.key === 'seating')?.authorized).toBe(true);
    expect(coordCatalog.find((r) => r.key === 'dj_playlist')?.authorized).toBe(true);
    expect(coordCatalog.find((r) => r.key === 'messages')?.authorized).toBe(false);
    expect(coordCatalog.find((r) => r.key === 'guests')?.authorized).toBe(false);
    expect(coordCatalog.find((r) => r.key === 'invitations')?.authorized).toBe(false);
  });

  it('6. Rejects unknown keys, arbitrary SQL filter keys, and control characters in Phase 6D Zod schemas', () => {
    expect(importPreviewRequestSchema.safeParse({ fileName: 'x.csv' }).success).toBe(false);
    expect(
      importPreviewRequestSchema.safeParse({ fileName: 'x.csv', csvText: 'a,b\n1,2', extra: true }).success,
    ).toBe(false);
    expect(
      importCommitRequestSchema.safeParse({
        rows: [{ householdName: 'HH', firstName: 'A', lastName: 'B', role: 'owner' }],
      }).success,
    ).toBe(false);
    expect(exportQuerySchema.safeParse({ format: 'csv', sql: 'DROP TABLE guests' }).success).toBe(false);
    expect(exportQuerySchema.safeParse({ format: 'csv', rsvpStatus: 'attending' }).success).toBe(true);
  });
});
