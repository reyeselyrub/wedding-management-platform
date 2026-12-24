import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/context/ToastContext';
import { useAsync } from '@/hooks/useAsync';
import { guestService } from '@/services';
import type {
  ImportDuplicateWarning,
  ImportGuestRow,
  ImportHistoryEntry,
  ImportPreviewResponse,
  ImportResult,
} from '@/services/contracts';
import { errorMessage, isServiceError } from '@/services/errors';
import { downloadText } from '@/utils/download';
import { formatDateTime } from '@/utils/format';
import {
  extractMappedRows,
  guessMapping,
  IMPORT_FIELDS,
  ImportError,
  parseSpreadsheet,
  SAMPLE_CSV,
  TEMPLATE_CSV,
  validateRows,
  type ColumnMapping,
  type ParsedSheet,
} from '../import/importLogic';
import { PageHeader } from '../components/PageHeader';
import styles from '../dashboard.module.css';
import local from './ImportPage.module.css';

type Step = 'upload' | 'map' | 'review' | 'done';
const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'upload', label: 'Upload' },
  { key: 'map', label: 'Map columns' },
  { key: 'review', label: 'Review' },
  { key: 'done', label: 'Done' },
];

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `imp-${crypto.randomUUID()}`;
  }
  return `imp-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export default function ImportPage() {
  const toast = useToast();
  const hasServerPreview = typeof guestService.previewGuestImport === 'function';
  const existing = useAsync(() => (hasServerPreview ? Promise.resolve([]) : guestService.listGuestRows()));
  const history = useAsync<ImportHistoryEntry[]>(() =>
    guestService.listImportHistory ? guestService.listImportHistory(10) : Promise.resolve([]),
  );

  const [step, setStep] = useState<Step>('upload');
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [serverPreview, setServerPreview] = useState<ImportPreviewResponse | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = async (file: File) => {
    setParsing(true);
    setParseError(null);
    setServerPreview(null);
    setImportError(null);
    setConflictDetected(false);
    try {
      const parsed = await parseSpreadsheet(file);
      setSheet(parsed);
      setMapping(guessMapping(parsed.headers));
      setStep('map');
    } catch (e) {
      setParseError(e instanceof ImportError ? e.message : 'We couldn’t read that file.');
    } finally {
      setParsing(false);
    }
  };

  const clientValidation = useMemo(() => {
    if (hasServerPreview || !sheet || !mapping) return null;
    const guests = (existing.data ?? []).filter((r) => !r.guest.archived).map((r) => r.guest);
    return validateRows(sheet, mapping, guests);
  }, [hasServerPreview, sheet, mapping, existing.data]);

  const missingRequired = mapping ? IMPORT_FIELDS.filter((f) => f.required && mapping[f.key] === null) : [];

  const runPreview = async () => {
    if (!sheet || !mapping) return;
    setImportError(null);
    setConflictDetected(false);
    setAcknowledged(false);

    if (!guestService.previewGuestImport) {
      setIdempotencyKey(createIdempotencyKey());
      setStep('review');
      return;
    }

    setPreviewing(true);
    try {
      const mapped = extractMappedRows(sheet, mapping);
      const preview = await guestService.previewGuestImport({
        fileName: sheet.fileName,
        rows: mapped.map((m) => m.row),
      });
      setServerPreview(preview);
      setIdempotencyKey(createIdempotencyKey());
      setStep('review');
    } catch (e) {
      setParseError(errorMessage(e));
      toast(`Preview failed: ${errorMessage(e)}`, 'error');
    } finally {
      setPreviewing(false);
    }
  };

  const activeValidation = useMemo((): {
    valid: Array<{ line: number; row: ImportGuestRow; householdResolution?: 'existing' | 'new' }>;
    invalid: Array<{ line: number; errors: string[] }>;
    duplicates: Array<ImportDuplicateWarning | { line: number; message: string; severity?: 'conflict' | 'warning' | 'info' }>;
    newHouseholds?: number;
    existingHouseholdsMatched?: number;
  } | null => {
    if (hasServerPreview) {
      if (!serverPreview) return null;
      return {
        valid: serverPreview.valid,
        invalid: serverPreview.invalid,
        duplicates: serverPreview.duplicates,
        newHouseholds: serverPreview.summary.newHouseholds,
        existingHouseholdsMatched: serverPreview.summary.existingHouseholdsMatched,
      };
    }
    return clientValidation;
  }, [hasServerPreview, serverPreview, clientValidation]);

  // Informational shared-household-email notes never exclude valid household members.
  const skippableDuplicateLines = new Set(
    (activeValidation?.duplicates ?? [])
      .filter((d) => !('severity' in d) || d.severity !== 'info')
      .map((d) => d.line),
  );

  const toImport = activeValidation
    ? activeValidation.valid.filter((v) => !(skipDuplicates && skippableDuplicateLines.has(v.line)))
    : [];

  const skippedCount = activeValidation ? activeValidation.valid.length - toImport.length : 0;

  const runImport = async () => {
    setImporting(true);
    setImportError(null);
    setConflictDetected(false);
    try {
      let r: ImportResult;
      if (guestService.commitGuestImport) {
        const rows = toImport.map((v) => v.row);
        // Only send previewId when committing the exact previewed valid set; if the admin
        // excluded duplicate warnings, commit the selected subset with expectedSnapshotFingerprint
        // so server freshness & idempotency checks still protect the commit!
        const matchesExactPreviewSet =
          serverPreview !== null &&
          rows.length === serverPreview.valid.length &&
          rows.every((row, i) => row.line === serverPreview.valid[i]?.line);

        r = await guestService.commitGuestImport({
          fileName: sheet?.fileName ?? 'guests.csv',
          ...(matchesExactPreviewSet && serverPreview ? { previewId: serverPreview.previewId } : {}),
          ...(serverPreview ? { expectedSnapshotFingerprint: serverPreview.snapshotFingerprint } : {}),
          idempotencyKey: idempotencyKey || createIdempotencyKey(),
          rows,
          totalRows: sheet?.rows.length ?? rows.length,
          skippedRows: skippedCount,
          failedRows: activeValidation?.invalid.length ?? 0,
          allowSameNameDuplicates: !skipDuplicates,
        });
      } else {
        r = await guestService.importGuests(toImport.map((v) => v.row));
      }
      setResult(r);
      setStep('done');
      history.reload();
      toast(r.idempotentReplay ? `Import already completed (${r.guestsCreated} guests)` : `Imported ${r.guestsCreated} guests`);
    } catch (e) {
      if (isServiceError(e) && e.code === 'CONFLICT') {
        setConflictDetected(true);
      }
      setImportError(errorMessage(e));
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      const csv = guestService.downloadImportTemplate ? await guestService.downloadImportTemplate() : TEMPLATE_CSV;
      downloadText(csv, 'guest-import-template.csv', 'text/csv');
    } catch (e) {
      toast(`Could not download template: ${errorMessage(e)}`, 'error');
    }
  };

  const restart = () => {
    setSheet(null);
    setMapping(null);
    setServerPreview(null);
    setResult(null);
    setParseError(null);
    setImportError(null);
    setConflictDetected(false);
    setAcknowledged(false);
    setStep('upload');
  };

  return (
    <div className={styles.page}>
      <PageHeader title="Import guests" intro="Bring your guest list in from Excel or Google Sheets. Nothing is added until you review and confirm." />

      <ol className={local.steps} aria-label="Import progress">
        {STEPS.map((s, i) => {
          const current = STEPS.findIndex((x) => x.key === step);
          return (
            <li key={s.key} aria-current={s.key === step ? 'step' : undefined} data-done={i < current || undefined}>
              <span>{i < current ? <Icon name="check" size={13} strokeWidth={2.4} /> : i + 1}</span>
              {s.label}
            </li>
          );
        })}
      </ol>

      {step === 'upload' && (
        <>
          <section className={styles.card} aria-labelledby="upload-title">
            <h2 id="upload-title" className={styles.cardTitle}>
              Upload a spreadsheet
            </h2>
            <label
              className={local.drop}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files[0];
                if (f) void load(f);
              }}
            >
              <Icon name="upload" size={28} />
              <strong>{parsing ? 'Reading file…' : 'Drop a .csv or .xlsx file here'}</strong>
              <span>or click to choose a file · max 2 MB, 1,000 rows</span>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="visually-hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void load(f);
                  e.target.value = '';
                }}
              />
            </label>
            {parseError && (
              <div className={styles.dangerNotice} role="alert">
                <Icon name="alert" size={18} />
                <p>{parseError}</p>
              </div>
            )}
            <div className={styles.toolbar} style={{ marginTop: '1rem' }}>
              <Button look="app" variant="quiet" icon="download" onClick={handleDownloadTemplate}>
                Download template
              </Button>
              <Button look="app" variant="secondary" icon="file" onClick={() => load(new File([SAMPLE_CSV], 'sample-guests.csv', { type: 'text/csv' }))}>
                Try a sample file
              </Button>
            </div>
            <p className={styles.muted} style={{ marginTop: '0.75rem', fontSize: '0.82rem' }}>
              The sample deliberately contains an invalid email, a missing name and a duplicate so you can see how problems are caught.
            </p>
          </section>

          {history.data && history.data.length > 0 && (
            <section className={styles.card} aria-labelledby="history-title">
              <div className={styles.cardHeader}>
                <h2 id="history-title" className={styles.cardTitle}>
                  Recent imports
                </h2>
                <span className={styles.muted}>{history.data.length} recorded</span>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <caption className="visually-hidden">Previous guest imports</caption>
                  <thead>
                    <tr>
                      <th scope="col">File</th>
                      <th scope="col">Guests added</th>
                      <th scope="col">Households</th>
                      <th scope="col">Skipped / Invalid</th>
                      <th scope="col">Imported by</th>
                      <th scope="col">Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.data.map((run) => (
                      <tr key={run.id}>
                        <th scope="row" className={styles.cellPrimary}>
                          {run.fileName}
                        </th>
                        <td>{run.guestsCreated}</td>
                        <td>
                          {run.householdsCreated} new
                          {run.householdsReused > 0 ? `, ${run.householdsReused} existing` : ''}
                        </td>
                        <td>
                          {run.skippedRows} / {run.failedRows}
                        </td>
                        <td>{run.actorName}</td>
                        <td className={styles.muted}>{formatDateTime(run.completedAt ?? run.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {step === 'map' && sheet && mapping && (
        <section className={styles.card} aria-labelledby="map-title">
          <div className={styles.cardHeader}>
            <h2 id="map-title" className={styles.cardTitle}>
              Match your columns
            </h2>
            <span className={styles.muted}>
              {sheet.fileName} · {sheet.rows.length} rows
            </span>
          </div>
          <div className={local.mapGrid}>
            {IMPORT_FIELDS.map((f) => (
              <label key={f.key} className={local.mapRow}>
                <span>
                  <strong>
                    {f.label}
                    {f.required && <span aria-hidden="true"> *</span>}
                  </strong>
                  {f.hint && <small>{f.hint}</small>}
                </span>
                <select
                  className={styles.select}
                  value={mapping[f.key] ?? ''}
                  onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? null : Number(e.target.value) })}
                  aria-required={f.required}
                  aria-invalid={f.required && mapping[f.key] === null}
                >
                  <option value="">{f.required ? 'Choose a column…' : '— Not imported —'}</option>
                  {sheet.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          <h3 className={local.subhead}>Preview</h3>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <caption className="visually-hidden">First rows of the uploaded file</caption>
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  {sheet.headers.map((h, i) => (
                    <th key={i} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.slice(0, 5).map((r, i) => (
                  <tr key={i}>
                    <td className={styles.muted}>{i + 2}</td>
                    {sheet.headers.map((_, j) => (
                      <td key={j}>{r[j]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {missingRequired.length > 0 && (
            <div className={styles.notice} role="status" style={{ marginTop: '1rem' }}>
              <Icon name="info" size={18} />
              <p>Match the required columns to continue: {missingRequired.map((f) => f.label).join(', ')}.</p>
            </div>
          )}
          {parseError && (
            <div className={styles.dangerNotice} role="alert" style={{ marginTop: '1rem' }}>
              <Icon name="alert" size={18} />
              <p>{parseError}</p>
            </div>
          )}
          <div className={local.actions}>
            <Button look="app" variant="ghost" icon="arrowLeft" onClick={restart}>
              Choose another file
            </Button>
            <Button look="app" iconAfter="arrowRight" loading={previewing} disabled={missingRequired.length > 0} onClick={runPreview}>
              Validate rows
            </Button>
          </div>
        </section>
      )}

      {step === 'review' && activeValidation && (
        <section className={styles.card} aria-labelledby="review-title">
          <h2 id="review-title" className={styles.cardTitle}>
            Review before importing
          </h2>
          <div className={styles.statGrid} style={{ margin: '1rem 0' }}>
            <div className={styles.stat}>
              <span className={styles.statLabel}>
                <Icon name="check" size={15} /> Ready
              </span>
              <span className={styles.statValue}>{activeValidation.valid.length}</span>
            </div>
            <div className={styles.stat}>
              <span className={styles.statLabel}>
                <Icon name="alert" size={15} /> Invalid
              </span>
              <span className={styles.statValue}>{activeValidation.invalid.length}</span>
            </div>
            <div className={styles.stat}>
              <span className={styles.statLabel}>
                <Icon name="copy" size={15} /> Possible duplicates
              </span>
              <span className={styles.statValue}>{activeValidation.duplicates.length}</span>
            </div>
            {typeof activeValidation.newHouseholds === 'number' && (
              <div className={styles.stat}>
                <span className={styles.statLabel}>
                  <Icon name="users" size={15} /> Households
                </span>
                <span className={styles.statValue}>
                  {activeValidation.newHouseholds} new
                  {activeValidation.existingHouseholdsMatched ? ` · ${activeValidation.existingHouseholdsMatched} existing` : ''}
                </span>
              </div>
            )}
          </div>

          {activeValidation.invalid.length > 0 && (
            <div className={styles.dangerNotice} style={{ marginBottom: '1rem' }}>
              <Icon name="alert" size={18} />
              <div>
                <p>
                  <strong>{activeValidation.invalid.length} rows can’t be imported</strong> and will be left out. Fix them in your spreadsheet and import them again later.
                </p>
                <ul className={local.issues}>
                  {activeValidation.invalid.map((r) => (
                    <li key={r.line}>
                      <strong>Line {r.line}:</strong> {r.errors.join('; ')}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {activeValidation.duplicates.length > 0 && (
            <div className={styles.notice} style={{ marginBottom: '1rem' }}>
              <Icon name="copy" size={18} />
              <div>
                <p>
                  <strong>Possible duplicates &amp; shared contacts</strong>
                </p>
                <ul className={local.issues}>
                  {activeValidation.duplicates.map((d) => (
                    <li key={`${d.line}-${d.message}`}>
                      <strong>Line {d.line}:</strong> {d.message}
                    </li>
                  ))}
                </ul>
                {skippableDuplicateLines.size > 0 && (
                  <Checkbox label="Skip rows that look like duplicates" checked={skipDuplicates} onChange={(e) => setSkipDuplicates(e.target.checked)} />
                )}
              </div>
            </div>
          )}

          <h3 className={local.subhead}>Will be imported ({toImport.length})</h3>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <caption className="visually-hidden">Rows that will be imported</caption>
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Household</th>
                  <th scope="col">Name</th>
                  <th scope="col">Email</th>
                  <th scope="col">Child</th>
                  <th scope="col">Plus-one</th>
                </tr>
              </thead>
              <tbody>
                {toImport.map(({ line, row, householdResolution }) => (
                  <tr key={line}>
                    <td className={styles.muted}>{line}</td>
                    <td>
                      {row.householdName}
                      {householdResolution === 'existing' ? <span className={styles.muted}> (existing)</span> : null}
                    </td>
                    <th scope="row" className={styles.cellPrimary}>
                      {row.firstName} {row.lastName}
                    </th>
                    <td>{row.email ?? '—'}</td>
                    <td>{row.ageGroup === 'child' ? 'Yes' : 'No'}</td>
                    <td>{row.plusOneAllowed ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ marginTop: '1rem' }}>
            <Checkbox
              label={`I’ve reviewed these ${toImport.length} guests and want to add them.`}
              description="Invitations are not automatically generated or emailed during import — generate and share them when ready on the Invitations page."
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
          </div>
          {importError && (
            <div className={styles.dangerNotice} role="alert" style={{ marginTop: '1rem' }}>
              <Icon name="alert" size={18} />
              <div>
                <p>Import failed: {importError} No guests were added — try again.</p>
                {conflictDetected && hasServerPreview && (
                  <div style={{ marginTop: '0.5rem' }}>
                    <Button look="app" variant="secondary" size="sm" loading={previewing} onClick={runPreview}>
                      Refresh preview
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
          <div className={local.actions}>
            <Button look="app" variant="ghost" icon="arrowLeft" onClick={() => setStep('map')}>
              Back to mapping
            </Button>
            <Button look="app" icon="upload" loading={importing} disabled={!acknowledged || toImport.length === 0} onClick={runImport}>
              Import {toImport.length} guests
            </Button>
          </div>
        </section>
      )}

      {step === 'done' && result && (
        <section className={styles.card} aria-labelledby="done-title">
          <div className={styles.successNotice} role="status">
            <Icon name="check" size={18} />
            <p id="done-title">
              <strong>
                {result.guestsCreated} guests in {result.householdsCreated} new{' '}
                {result.householdsCreated === 1 ? 'household' : 'households'}
                {result.householdsReused ? ` (and ${result.householdsReused} existing)` : ''} were added.
              </strong>{' '}
              {result.idempotentReplay ? '(Verified idempotent replay — no duplicates created.) ' : ''}
              Generate personalized links from the Invitations page whenever you are ready.
            </p>
          </div>
          <div className={local.actions}>
            <Button look="app" variant="secondary" onClick={restart}>
              Import another file
            </Button>
            <ButtonLink look="app" to="/dashboard/guests">
              View guest list
            </ButtonLink>
          </div>
          <p className={styles.muted} style={{ fontSize: '0.82rem' }}>
            Need to undo? Archive guests from the <Link to="/dashboard/guests">guest list</Link>.
          </p>
        </section>
      )}
    </div>
  );
}
