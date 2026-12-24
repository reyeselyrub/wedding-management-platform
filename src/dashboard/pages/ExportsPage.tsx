import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/Icon';
import { appConfig } from '@/config/app.config';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { isDemoRuntime } from '@/demo/runtime';
import { groupSongs } from '@/domain/songs';
import { useAsync } from '@/hooks/useAsync';
import { dashboardService, guestService, seatingService } from '@/services';
import type { ExportCatalogItem, ExportReportKey } from '@/services/contracts';
import { errorMessage } from '@/services/errors';
import type { GuestMessage, GuestRow, MealSummary, SeatAssignment, SongRequest, Table } from '@/types';
import { sanitizeSpreadsheetCell, toCsv, type CsvCell } from '@/utils/csv';
import { downloadBlob, downloadText } from '@/utils/download';
import { RequirePermission } from '../components/Can';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import styles from '../dashboard.module.css';
import s from './ExportsPage.module.css';

interface DemoExportData {
  guests: GuestRow[];
  meals: MealSummary;
  tables: Table[];
  seats: SeatAssignment[];
  songs: SongRequest[];
  messages: GuestMessage[];
}

interface DemoDataset {
  id: string;
  title: string;
  description: string;
  icon: IconName;
  sheet: string;
  includeInWorkbook: boolean;
  requiresGuestsManage?: boolean;
  build: (d: DemoExportData) => { headers: string[]; rows: CsvCell[][] };
}

const REPORT_ICONS: Record<ExportReportKey, IconName> = {
  guests: 'users',
  attending: 'check',
  pending: 'clock',
  households: 'users',
  invitations: 'mail',
  rsvps: 'check',
  plus_ones: 'plus',
  meals: 'utensils',
  dietary: 'alert',
  seating: 'table',
  tables: 'table',
  table_catering: 'utensils',
  songs: 'music',
  dj_playlist: 'music',
  messages: 'message',
  summary: 'file',
};

const name = (g: GuestRow) => `${g.guest.firstName} ${g.guest.lastName}`;
const RSVP_LABEL = { attending: 'Attending', declined: 'Declined', pending: 'Pending' } as const;

const guestColumns = ['Name', 'Household', 'Email', 'Phone', 'Age group', 'Plus-one of', 'RSVP', 'Meal', 'Dietary', 'Table', 'Notes'];
const guestRow = (g: GuestRow, all: GuestRow[]): CsvCell[] => [
  name(g),
  g.household.name,
  g.guest.email,
  g.guest.phone,
  g.guest.ageGroup === 'child' ? 'Child' : 'Adult',
  g.guest.plusOneOf ? (all.find((x) => x.guest.id === g.guest.plusOneOf) ? name(all.find((x) => x.guest.id === g.guest.plusOneOf)!) : 'Yes') : '',
  RSVP_LABEL[g.rsvpStatus],
  g.mealLabel,
  g.dietary,
  g.tableName,
  g.guest.notes,
];

const DEMO_DATASETS: DemoDataset[] = [
  {
    id: 'guests',
    title: 'Full guest list',
    description: 'Every active guest with contact details, RSVP, meal and table.',
    icon: 'users',
    sheet: 'Guests',
    includeInWorkbook: true,
    build: (d) => ({ headers: guestColumns, rows: d.guests.map((g) => guestRow(g, d.guests)) }),
  },
  {
    id: 'attending',
    title: 'Attending guests',
    description: 'Confirmed guests only, for the venue head count.',
    icon: 'check',
    sheet: 'Attending',
    includeInWorkbook: true,
    build: (d) => ({ headers: guestColumns, rows: d.guests.filter((g) => g.rsvpStatus === 'attending').map((g) => guestRow(g, d.guests)) }),
  },
  {
    id: 'pending',
    title: 'Awaiting reply',
    description: 'Guests who haven’t responded, with contact details for follow-up.',
    icon: 'clock',
    sheet: 'Pending',
    includeInWorkbook: true,
    build: (d) => ({
      headers: ['Name', 'Household', 'Email', 'Phone', 'Invitation status'],
      rows: d.guests.filter((g) => g.rsvpStatus === 'pending').map((g) => [name(g), g.household.name, g.guest.email, g.guest.phone, g.invitation.status.replace('_', ' ')]),
    }),
  },
  {
    id: 'meals',
    title: 'Meal counts',
    description: 'Totals per menu option for the caterer.',
    icon: 'utensils',
    sheet: 'Meals',
    includeInWorkbook: true,
    build: (d) => ({
      headers: ['Menu option', 'Category', 'Count'],
      rows: [...d.meals.byOption.map((o) => [o.label, o.category, o.count]), ['Missing selections', '', d.meals.missingSelections]],
    }),
  },
  {
    id: 'dietary',
    title: 'Dietary restrictions',
    description: 'Allergies and requirements, with meal and table.',
    icon: 'alert',
    sheet: 'Dietary',
    includeInWorkbook: true,
    build: (d) => ({
      headers: ['Guest', 'Household', 'Restriction', 'Meal', 'Table'],
      rows: d.meals.dietary.map((x) => [x.guestName, x.householdName, x.restriction, x.mealLabel, x.tableName]),
    }),
  },
  {
    id: 'seating',
    title: 'Seating chart',
    description: 'Table by table, with meals and dietary notes.',
    icon: 'table',
    sheet: 'Seating',
    includeInWorkbook: true,
    build: (d) => {
      const rows: CsvCell[][] = [];
      for (const t of d.tables) {
        for (const seat of d.seats.filter((x) => x.tableId === t.id)) {
          const g = d.guests.find((x) => x.guest.id === seat.guestId);
          if (g) rows.push([t.name, t.capacity, name(g), g.household.name, g.mealLabel, g.dietary]);
        }
      }
      return { headers: ['Table', 'Capacity', 'Guest', 'Household', 'Meal', 'Dietary'], rows };
    },
  },
  {
    id: 'songs',
    title: 'Song requests',
    description: 'Grouped requests with vote counts for the band or DJ.',
    icon: 'music',
    sheet: 'Songs',
    includeInWorkbook: true,
    build: (d) => ({ headers: ['Title', 'Artist', 'Votes', 'Requested by'], rows: groupSongs(d.songs).map((g) => [g.title, g.artist, g.votes, g.requestedBy.join('; ')]) }),
  },
  {
    id: 'dj_playlist',
    title: 'Approved DJ playlist',
    description: 'Approved tracks only with vote counts — zero guest PII.',
    icon: 'music',
    sheet: 'DJ Playlist',
    includeInWorkbook: true,
    build: (d) => ({
      headers: ['Title', 'Artist', 'Approved votes'],
      rows: groupSongs(d.songs)
        .filter((g) => g.approvedVotes > 0)
        .map((g) => [g.title, g.artist, g.approvedVotes]),
    }),
  },
  {
    id: 'messages',
    title: 'Private guest messages',
    description: 'Personal notes left for the couple. Restricted to owner, partner and planner.',
    icon: 'message',
    sheet: 'Messages',
    includeInWorkbook: false,
    requiresGuestsManage: true,
    build: (d) => ({
      headers: ['Author', 'Message', 'Read status', 'Submitted at'],
      rows: d.messages.map((m) => [m.authorName, m.body, m.readAt ? 'Read' : 'Unread', m.createdAt]),
    }),
  },
];

async function toXlsx(sheets: Array<{ sheet: string; headers: string[]; rows: CsvCell[][] }>): Promise<Blob> {
  // Lazy-loaded so the spreadsheet writer only downloads when someone exports.
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  const data = sheets.map((x) => ({
    sheet: x.sheet,
    stickyRowsCount: 1,
    columns: x.headers.map((h) => ({ width: Math.max(12, h.length + 4) })),
    data: [
      x.headers.map((h) => ({ value: sanitizeSpreadsheetCell(h), type: String, fontWeight: 'bold' as const })),
      ...x.rows.map((r) =>
        r.map((c) =>
          c === null || c === undefined || c === ''
            ? null
            : typeof c === 'number' && Number.isFinite(c) && c >= 0
              ? { value: c, type: Number }
              : { value: sanitizeSpreadsheetCell(String(c)), type: String },
        ),
      ),
    ],
  }));
  return writeExcelFile(data).toBlob();
}

export default function ExportsPage() {
  return (
    <RequirePermission permission="data.export">
      <Exports />
    </RequirePermission>
  );
}

function Exports() {
  const isApiExport =
    typeof dashboardService.listExportCatalog === 'function' &&
    typeof dashboardService.downloadReportCsv === 'function' &&
    typeof dashboardService.fetchReportJson === 'function';

  if (isApiExport) {
    return <ApiExports />;
  }
  return <DemoExports />;
}

function ApiExports() {
  const w = useWedding();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const state = useAsync<ExportCatalogItem[]>(() => dashboardService.listExportCatalog!());
  const prefix = `${w.couple.partnerOne.firstName}-${w.couple.partnerTwo.firstName}`.toLowerCase().replace(/[^a-z0-9-]/g, '');

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
      toast('Export downloaded');
    } catch (e) {
      toast(`Export failed: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="Export data"
        intro="Download authorized wedding reports as CSV or Excel. Every export enforces your role permissions, neutralizes formulas, and is recorded in the audit log."
      />
      <AsyncBoundary state={state} reload={state.reload} label="Loading authorized reports…">
        {(catalog) => {
          const authorized = catalog.filter((item) => item.authorized);
          const workbookItems = authorized.filter((item) => item.includeInWorkbook);
          return (
            <>
              <section className={`${styles.card} ${s.workbook}`} aria-labelledby="wb-title">
                <div>
                  <h2 id="wb-title" className={styles.cardTitle}>
                    Everything in one workbook
                  </h2>
                  <p className={styles.muted}>
                    One Excel file with {workbookItems.length} authorized operational sheets (private couple messages are exported separately).
                  </p>
                </div>
                <Button
                  look="app"
                  icon="download"
                  loading={busy === 'all'}
                  disabled={workbookItems.length === 0}
                  onClick={() =>
                    run('all', async () => {
                      const fetched = await Promise.all(workbookItems.map((item) => dashboardService.fetchReportJson!(item.key)));
                      const blob = await toXlsx(
                        fetched.map((f) => ({
                          sheet: f.sheetName,
                          headers: f.headers,
                          rows: f.rows,
                        })),
                      );
                      downloadBlob(blob, `${prefix}-wedding-data.xlsx`);
                    })
                  }
                >
                  Download workbook (.xlsx)
                </Button>
              </section>
              <ul className={s.grid}>
                {authorized.map((item) => (
                  <li key={item.key} className={`${styles.card} ${s.item}`}>
                    <div className={s.itemHead}>
                      <span className={s.icon} aria-hidden="true">
                        <Icon name={REPORT_ICONS[item.key] ?? 'file'} size={18} />
                      </span>
                      <div>
                        <h2 className={s.title}>{item.title}</h2>
                        <p className={styles.muted}>{item.description}</p>
                      </div>
                    </div>
                    <p className={s.count}>
                      {item.columns.length} fields{item.sensitive ? ' · Sensitive data' : ''}
                    </p>
                    <div className={s.actions}>
                      <Button
                        look="app"
                        variant="secondary"
                        size="sm"
                        icon="file"
                        loading={busy === `${item.key}-csv`}
                        onClick={() =>
                          run(`${item.key}-csv`, async () => {
                            const res = await dashboardService.downloadReportCsv!(item.key);
                            downloadText(res.text, res.filename, 'text/csv');
                          })
                        }
                        aria-label={`Download ${item.title} as CSV`}
                      >
                        CSV
                      </Button>
                      <Button
                        look="app"
                        variant="secondary"
                        size="sm"
                        icon="download"
                        loading={busy === `${item.key}-xlsx`}
                        onClick={() =>
                          run(`${item.key}-xlsx`, async () => {
                            const res = await dashboardService.fetchReportJson!(item.key);
                            const blob = await toXlsx([{ sheet: res.sheetName, headers: res.headers, rows: res.rows }]);
                            downloadBlob(blob, `${prefix}-${item.key}.xlsx`);
                          })
                        }
                        aria-label={`Download ${item.title} as Excel`}
                      >
                        Excel
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className={styles.notice} role="note">
                <Icon name="shield" size={18} />
                <p>
                  Exports contain personal data and cannot be remotely revoked once downloaded. Store them securely and delete copies you no longer need. User-supplied text starting with formula triggers (
                  <code>=</code>, <code>+</code>, <code>-</code>, <code>@</code>, or control characters) is neutralized as text in both CSV and Excel exports. Every export is logged in the server audit trail.
                </p>
              </div>
            </>
          );
        }}
      </AsyncBoundary>
    </div>
  );
}

function DemoExports() {
  const { can } = useAuth();
  const w = useWedding();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const canMessages = can('guests.manage');

  const state = useAsync(async (): Promise<DemoExportData> => {
    const [guests, meals, tables, seats, songs, messages] = await Promise.all([
      guestService.listGuestRows(),
      dashboardService.getMealSummary(),
      seatingService.listTables(),
      seatingService.listAssignments(),
      dashboardService.listSongRequests(),
      canMessages ? dashboardService.listMessages() : Promise.resolve([]),
    ]);
    return { guests: guests.filter((g) => !g.guest.archived), meals, tables, seats, songs, messages };
  });
  const prefix = `${w.couple.partnerOne.firstName}-${w.couple.partnerTwo.firstName}`.toLowerCase().replace(/[^a-z0-9-]/g, '');

  const run = async (key: string, fn: () => Promise<void> | void) => {
    setBusy(key);
    try {
      await fn();
      toast('Export downloaded');
    } catch (e) {
      toast(`Export failed: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const visibleDatasets = DEMO_DATASETS.filter((x) => !x.requiresGuestsManage || canMessages);

  return (
    <div className={styles.page}>
      <PageHeader title="Export data" intro="Download guest data as CSV or Excel. Files are generated in your browser from the current data." />
      <AsyncBoundary state={state} reload={state.reload} label="Preparing data…">
        {(d) => (
          <>
            <section className={`${styles.card} ${s.workbook}`} aria-labelledby="wb-title">
              <div>
                <h2 id="wb-title" className={styles.cardTitle}>
                  Everything in one workbook
                </h2>
                <p className={styles.muted}>One Excel file with a sheet for each operational export below.</p>
              </div>
              <Button
                look="app"
                icon="download"
                loading={busy === 'all'}
                onClick={() =>
                  run('all', async () =>
                    downloadBlob(
                      await toXlsx(visibleDatasets.filter((x) => x.includeInWorkbook).map((x) => ({ sheet: x.sheet, ...x.build(d) }))),
                      `${prefix}-wedding-data.xlsx`,
                    ),
                  )
                }
              >
                Download workbook (.xlsx)
              </Button>
            </section>
            <ul className={s.grid}>
              {visibleDatasets.map((x) => {
                const built = x.build(d);
                return (
                  <li key={x.id} className={`${styles.card} ${s.item}`}>
                    <div className={s.itemHead}>
                      <span className={s.icon} aria-hidden="true">
                        <Icon name={x.icon} size={18} />
                      </span>
                      <div>
                        <h2 className={s.title}>{x.title}</h2>
                        <p className={styles.muted}>{x.description}</p>
                      </div>
                    </div>
                    <p className={s.count}>{built.rows.length} rows</p>
                    <div className={s.actions}>
                      <Button
                        look="app"
                        variant="secondary"
                        size="sm"
                        icon="file"
                        disabled={!built.rows.length}
                        onClick={() => run(`${x.id}-csv`, () => downloadText(toCsv(built.headers, built.rows), `${prefix}-${x.id}.csv`, 'text/csv'))}
                        aria-label={`Download ${x.title} as CSV`}
                      >
                        CSV
                      </Button>
                      <Button
                        look="app"
                        variant="secondary"
                        size="sm"
                        icon="download"
                        disabled={!built.rows.length}
                        loading={busy === `${x.id}-xlsx`}
                        onClick={() => run(`${x.id}-xlsx`, async () => downloadBlob(await toXlsx([{ sheet: x.sheet, ...built }]), `${prefix}-${x.id}.xlsx`))}
                        aria-label={`Download ${x.title} as Excel`}
                      >
                        Excel
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className={styles.notice} role="note">
              <Icon name="shield" size={18} />
              <p>
                Exports contain personal data. Store them securely and delete copies you no longer need. User-supplied text starting with formula triggers (<code>=</code>, <code>+</code>,{' '}
                <code>-</code>, <code>@</code>, or control characters) is neutralized as text in both CSV and Excel exports.
                {isDemoRuntime && appConfig.demoMode ? '' : ' Every export is logged in the server audit trail.'}
              </p>
            </div>
          </>
        )}
      </AsyncBoundary>
    </div>
  );
}
