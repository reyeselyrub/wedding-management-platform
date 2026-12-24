import { describe, expect, it } from 'vitest';
import { parseCsv, sanitizeSpreadsheetCell, toCsv } from '@/utils/csv';

describe('Spreadsheet & CSV formula-injection defense', () => {
  const maliciousPayloads: Array<[string, string]> = [
    ['equals formula', '=CMD|\' /C calc\'!A0'],
    ['equals hyperlink', '=HYPERLINK("https://evil.example","Click")'],
    ['plus formula', '+1+1'],
    ['plus arithmetic phone-like bypass', '+1-2'],
    ['plus DDE', '+cmd|\' /C notepad\'!A0'],
    ['minus formula', '-2+3+cmd|\' /C calc\'!A0'],
    ['at-sign formula', '@SUM(1+1)*cmd|\' /C calc\'!A0'],
    ['leading tab', '\t=1+1'],
    ['leading carriage return', '\r=1+1'],
    ['leading newline', '\n=1+1'],
    ['leading spaces before equals', '   =HYPERLINK("https://evil.example")'],
    ['leading NBSP before plus', '\u00A0+1+1'],
    ['leading zero-width space before equals', '\u200B=1+1'],
    ['leading BOM before at-sign', '\uFEFF@SUM(A1:A2)'],
    ['leading C0 control char', '\x01=1+1'],
    ['fullwidth equals (Unicode)', '\uFF1D1+1'],
    ['fullwidth plus (Unicode)', '\uFF0B1+1'],
    ['fullwidth minus (Unicode)', '\uFF0D1+1'],
    ['fullwidth at-sign (Unicode)', '\uFF20SUM(1,2)'],
    ['Unicode minus sign', '\u22121+1'],
    ['small form equals', '\uFE661+1'],
    ['international phone with plus', '+39 0577 000 101'],
  ];

  it.each(maliciousPayloads)('neutralizes %s', (_label, payload) => {
    const sanitized = sanitizeSpreadsheetCell(payload);
    expect(sanitized.startsWith("'")).toBe(true);
    expect(sanitized.slice(1)).toBe(payload);
  });

  it('strips NUL bytes before checking formula triggers', () => {
    expect(sanitizeSpreadsheetCell('\u0000=1+1')).toBe("'=1+1");
    expect(sanitizeSpreadsheetCell('Alice\u0000Smith')).toBe('AliceSmith');
  });

  it('preserves safe normal text and accented Unicode names untouched', () => {
    const safeValues = [
      'Freja Sørensen',
      'Édith Piaf',
      'Inês Duarte',
      'Léonie Delacroix',
      'Coeliac — strictly gluten-free',
      'O’Connell',
      'Table 1',
      'guest@example.com',
    ];
    for (const v of safeValues) {
      expect(sanitizeSpreadsheetCell(v)).toBe(v);
    }
  });

  it('properly quotes commas, semicolons, tabs, quotes, and newlines to prevent cell splitting', () => {
    const csv = toCsv(
      ['Guest', 'Dietary', 'Song', 'Message'],
      [
        [
          '=1+1, "Injected"',
          'Nut allergy; =CMD|\' /C calc\'!A0',
          'Dancing\tQueen',
          'Line 1\r\n=HYPERLINK("https://evil.example")',
        ],
      ],
    );

    // Must start with UTF-8 BOM
    expect(csv.startsWith('\uFEFF')).toBe(true);

    // Must parse back into exactly 2 rows (header + 1 data row) of 4 cells — never split into extra cells or rows!
    const parsed = parseCsv(csv);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual(['Guest', 'Dietary', 'Song', 'Message']);
    expect(parsed[1]).toEqual([
      '\'=1+1, "Injected"',
      'Nut allergy; =CMD|\' /C calc\'!A0',
      'Dancing\tQueen',
      'Line 1\r\n=HYPERLINK("https://evil.example")',
    ]);
  });

  it('neutralizes malicious headers and negative numeric literals while keeping safe non-negative counts numeric', () => {
    const csv = toCsv(['=Header', 'Votes', 'Delta'], [['Normal', 5, -3]]);
    const parsed = parseCsv(csv);
    expect(parsed[0]).toEqual(["'=Header", 'Votes', 'Delta']);
    expect(parsed[1]).toEqual(['Normal', '5', "'-3"]);
  });

  it('sanitizes malicious guest names, dietary notes, song requests, messages and imported values across CSV export', () => {
    const csv = toCsv(
      ['Name', 'Dietary', 'Song', 'Message', 'ImportedTag'],
      [
        [
          '=IMPORTXML("https://evil.example","//a")',
          '  +2+5',
          '-10+cmd|\' /C whoami\'!A0',
          '\t@SUM(1,2)',
          '＝1+1',
        ],
      ],
    );
    const [, row] = parseCsv(csv);
    expect(row).toBeDefined();
    for (const cell of row!) {
      expect(cell.startsWith("'")).toBe(true);
    }
  });
});
