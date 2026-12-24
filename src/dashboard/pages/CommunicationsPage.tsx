import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { TextArea, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { Badge } from '@/components/ui/StatusBadge';
import { LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { REMINDER_DESCRIPTIONS, REMINDER_LABELS } from '@/domain/emailTemplates';
import { useAsync } from '@/hooks/useAsync';
import { emailService } from '@/services';
import type { EmailDeliveryConfig, ReminderFilter } from '@/services/contracts';
import { errorMessage, isServiceError } from '@/services/errors';
import type { EmailRecord, ReminderKind } from '@/types';
import { formatDateTime } from '@/utils/format';
import { PermissionNotice } from '../components/Can';
import { DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { FilterChips } from '../components/Toolbar';
import styles from '../dashboard.module.css';
import s from './CommunicationsPage.module.css';

const KINDS: ReminderKind[] = ['invitation', 'rsvp_deadline', 'wedding_week', 'announcement'];
const DEFAULT_AUDIENCE: Record<ReminderKind, ReminderFilter['audience']> = {
  invitation: 'not_opened',
  rsvp_deadline: 'pending',
  wedding_week: 'attending',
  announcement: 'all',
};
const AUDIENCE_LABELS: Record<ReminderFilter['audience'], string> = {
  all: 'Everyone invited',
  pending: 'Not replied',
  attending: 'Attending',
  not_opened: 'Not opened',
};

function kindLabel(kind: EmailRecord['kind']): string {
  if (kind === 'test') return 'Test';
  if (kind === 'rsvp_confirmation') return 'RSVP confirmation';
  if (kind === 'rsvp_update') return 'RSVP update';
  if (kind === 'invitation_reminder') return 'Invitation reminder';
  if (kind === 'schedule_update') return 'Schedule update';
  if (kind === 'venue_update') return 'Venue update';
  if (kind === 'thank_you') return 'Thank you';
  if (kind === 'owner_rsvp_alert') return 'RSVP alert';
  return REMINDER_LABELS[kind] ?? kind;
}

function defaultFutureLocalDateTime(): string {
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderStatusBadge(record: EmailRecord) {
  if (__IS_DEMO_BUILD__ && record.status === 'simulated') {
    return <Badge label="Simulated, not delivered" tone="neutral" icon="info" />;
  }
  switch (record.status) {
    case 'accepted':
      if (record.providerMode === 'local_mailpit') {
        return <Badge label="Local capture (Mailpit)" tone="info" icon="mail" />;
      }
      return <Badge label="Accepted by provider" tone="info" />;
    case 'delivered':
      return <Badge label="Delivered" tone="success" />;
    case 'sent':
      return <Badge label="Sent" tone="info" />;
    case 'scheduled':
      return <Badge label="Scheduled" tone="warning" />;
    case 'queued':
      return <Badge label="Queued" tone="neutral" />;
    case 'processing':
      return <Badge label="Sending…" tone="info" />;
    case 'cancelled':
      return <Badge label="Cancelled" tone="neutral" />;
    case 'bounced':
      return <Badge label="Bounced" tone="danger" />;
    case 'complained':
      return <Badge label="Complaint" tone="danger" />;
    case 'temporarily_failed':
      return <Badge label="Retrying" tone="warning" />;
    case 'permanently_failed':
      return <Badge label="Failed" tone="danger" />;
    case 'unknown_outcome':
      return <Badge label="Verify provider" tone="warning" />;
    default:
      return <Badge label={record.status} tone="neutral" />;
  }
}

export default function CommunicationsPage() {
  const w = useWedding();
  const { can, session } = useAuth();
  const toast = useToast();
  const canSend = can('communications.send');
  const hasRealBackend = !(__IS_DEMO_BUILD__ && appConfig.demoMode) && typeof emailService.getConfig === 'function';

  const [kind, setKind] = useState<ReminderKind>('rsvp_deadline');
  const [audience, setAudience] = useState<ReminderFilter['audience']>('pending');
  const [announcementNote, setAnnouncementNote] = useState('');
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduledLocal, setScheduledLocal] = useState(defaultFutureLocalDateTime);
  const [previewMode, setPreviewMode] = useState<'text' | 'html'>('text');

  const [testEmail, setTestEmail] = useState(
    __IS_DEMO_BUILD__ && appConfig.demoMode ? (session?.user.email ?? '') : 'preview.local@example.test',
  );
  const [testError, setTestError] = useState<string>();
  const [testing, setTesting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pendingIdemKey, setPendingIdemKey] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [dispatching, setDispatching] = useState(false);

  // Template & suppression management (authorized users in API mode)
  const [showAdminTools, setShowAdminTools] = useState(false);
  const [tplSubject, setTplSubject] = useState('');
  const [tplBody, setTplBody] = useState('');
  const [savingTpl, setSavingTpl] = useState(false);

  const configState = useAsync<EmailDeliveryConfig | null>(
    () => (hasRealBackend && emailService.getConfig ? emailService.getConfig() : Promise.resolve(null)),
    [hasRealBackend],
  );
  const providerConfig = configState.data;
  const deliveryEnabled = hasRealBackend
    ? Boolean(providerConfig?.deliveryConfigured)
    : emailService.isDeliveryConfigured();
  const isLocalMailpit = providerConfig?.providerMode === 'local_mailpit';
  const isDisabledProd = hasRealBackend && providerConfig?.providerMode === 'disabled';

  const preview = useAsync(
    () =>
      hasRealBackend && !canSend
        ? Promise.resolve(null)
        : emailService.previewReminder(
            kind,
            { audience },
            kind === 'announcement' && announcementNote.trim() ? { announcementNote: announcementNote.trim() } : undefined,
          ),
    [hasRealBackend, canSend, kind, audience, kind === 'announcement' ? announcementNote : ''],
  );
  const history = useAsync(() => emailService.listHistory());
  const templates = useAsync(
    () => (hasRealBackend && showAdminTools && emailService.listTemplates ? emailService.listTemplates() : Promise.resolve([])),
    [hasRealBackend, showAdminTools],
  );
  const suppressions = useAsync(
    () =>
      hasRealBackend && showAdminTools && canSend && emailService.listSuppressions
        ? emailService.listSuppressions()
        : Promise.resolve([]),
    [hasRealBackend, showAdminTools, canSend],
  );

  useEffect(() => {
    if (!showAdminTools || !templates.data) return;
    const match = templates.data.find((t) => t.kind === kind);
    if (match) {
      setTplSubject(match.subjectTemplate);
      setTplBody(match.bodyTemplate);
    }
  }, [showAdminTools, templates.data, kind]);

  const chooseKind = (k: ReminderKind) => {
    setKind(k);
    setAudience(DEFAULT_AUDIENCE[k]);
    setShowAll(false);
  };

  const openConfirmSend = () => {
    setPendingIdemKey(`ui-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    setConfirming(true);
  };

  const sendTest = async () => {
    setTesting(true);
    setTestError(undefined);
    try {
      await emailService.sendTest(
        kind,
        testEmail,
        kind === 'announcement' && announcementNote.trim() ? { announcementNote: announcementNote.trim() } : undefined,
      );
      toast(
        __IS_DEMO_BUILD__ && appConfig.demoMode
          ? `Test recorded for ${testEmail}. Demo mode: nothing was delivered.`
          : isLocalMailpit
            ? `Test email captured locally in Mailpit for ${testEmail} (not delivered externally).`
            : `Test email queued for ${testEmail}.`,
        'info',
      );
      void history.reload();
    } catch (e) {
      if (isServiceError(e) && e.fieldErrors.email) setTestError(e.fieldErrors.email);
      else toast(errorMessage(e), 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleCancelBatch = async (batchId: string) => {
    if (!emailService.cancelCommunication) return;
    setBusyRowId(batchId);
    try {
      const res = await emailService.cancelCommunication(batchId);
      toast(`Cancelled ${res.cancelledCount} scheduled ${res.cancelledCount === 1 ? 'email' : 'emails'}.`, 'info');
      void history.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyRowId(null);
    }
  };

  const handleRetryDelivery = async (deliveryId: string) => {
    if (!emailService.retryDelivery) return;
    setBusyRowId(deliveryId);
    try {
      await emailService.retryDelivery(deliveryId);
      toast('Delivery queued for retry.', 'info');
      void history.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDispatchDue = async () => {
    if (!emailService.dispatchDue) return;
    setDispatching(true);
    try {
      const res = await emailService.dispatchDue(20);
      toast(
        res.claimedCount === 0
          ? 'No due emails waiting for dispatch.'
          : `Processed ${res.claimedCount} due ${res.claimedCount === 1 ? 'email' : 'emails'} (${res.acceptedCount} accepted).`,
        'info',
      );
      void history.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setDispatching(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (!emailService.updateTemplate) return;
    setSavingTpl(true);
    try {
      await emailService.updateTemplate(kind, { subjectTemplate: tplSubject, bodyTemplate: tplBody });
      toast(`Saved custom template for ${REMINDER_LABELS[kind]}.`, 'success');
      void templates.reload();
      void preview.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  const handleLiftSuppression = async (email: string) => {
    if (!emailService.liftSuppression) return;
    try {
      await emailService.liftSuppression(email);
      toast(`Lifted suppression for ${email}.`, 'info');
      void suppressions.reload();
      void preview.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const recipients = preview.data?.recipients ?? [];
  const suppressedCount = preview.data?.suppressedCount ?? 0;
  const missingEmailCount = preview.data?.missingEmailCount ?? 0;

  return (
    <div className={styles.page}>
      <PageHeader
        title="Communications"
        intro="Preview personalized guest communications, send immediately or schedule reminders, and track truthful delivery status."
      />

      {__IS_DEMO_BUILD__ && appConfig.demoMode && (
        <div className={styles.notice} role="note">
          <Icon name="info" size={18} />
          <p>
            <strong>Demo mode — no email provider is connected.</strong> “Send” records a <em>simulated</em> entry in
            the history and guest timelines; no email ever leaves the browser.
          </p>
        </div>
      )}

      {isLocalMailpit && (
        <div className={styles.notice} role="note">
          <Icon name="mail" size={18} />
          <p>
            <strong>Local Mailpit test delivery active.</strong> Emails sent here are captured locally by Mailpit for
            development testing and are <em>never delivered to external recipients</em>. Production Resend activation is
            deferred to Phase 7B.
          </p>
        </div>
      )}

      {isDisabledProd && (
        <div className={styles.notice} role="note">
          <Icon name="info" size={18} />
          <p>
            <strong>Production email delivery is not configured yet.</strong> Outbound invitation and reminder delivery
            remains fail-closed until Resend domain authentication and secrets are activated in Phase 7B.
          </p>
        </div>
      )}

      {!canSend && <PermissionNotice permission="communications.send" />}

      <div className={s.layout}>
        <div className={s.controls}>
          <fieldset className={styles.card}>
            <legend className={s.legend}>Message type</legend>
            <div className={s.kinds}>
              {KINDS.map((k) => (
                <label key={k} className={s.kind} data-active={k === kind || undefined}>
                  <input type="radio" name="kind" value={k} checked={k === kind} onChange={() => chooseKind(k)} />
                  <span>
                    <span className={styles.cellPrimary}>{REMINDER_LABELS[k]}</span>
                    <span className={styles.cellSub}>{REMINDER_DESCRIPTIONS[k]}</span>
                  </span>
                </label>
              ))}
            </div>
            {kind === 'announcement' && (
              <TextArea
                label="Announcement note"
                value={announcementNote}
                onChange={(e) => setAnnouncementNote(e.target.value)}
                rows={3}
                placeholder="Share shuttle schedules, dress code updates, or weekend timings…"
                disabled={!canSend}
              />
            )}
          </fieldset>

          <section className={styles.card} aria-labelledby="audience-title">
            <h2 id="audience-title" className={s.legend}>
              Recipients
            </h2>
            <FilterChips
              label="Recipient filter"
              value={audience}
              onChange={(a) => {
                setAudience(a);
                setShowAll(false);
              }}
              options={(Object.keys(AUDIENCE_LABELS) as ReminderFilter['audience'][]).map((a) => ({
                value: a,
                label: AUDIENCE_LABELS[a],
              }))}
            />
            {preview.status === 'loading' && !preview.data ? (
              <LoadingState compact label="Finding recipients…" />
            ) : (
              <>
                <p aria-live="polite" style={{ fontSize: '0.9rem' }}>
                  <strong>{recipients.length}</strong> {recipients.length === 1 ? 'household' : 'households'} eligible
                  {suppressedCount > 0 ? ` · ${suppressedCount} suppressed` : ''}
                  {missingEmailCount > 0 ? ` · ${missingEmailCount} without email` : ''}.
                </p>
                {recipients.length > 0 && (
                  <ul className={s.recipients}>
                    {(showAll ? recipients : recipients.slice(0, 6)).map((r) => (
                      <li key={r.householdId}>
                        <span className={styles.cellPrimary}>{r.name}</span>
                        <span className={styles.cellSub}>{r.email}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {recipients.length > 6 && (
                  <button type="button" className={styles.cardLink} onClick={() => setShowAll((v) => !v)}>
                    {showAll ? 'Show fewer' : `Show all ${recipients.length}`}
                  </button>
                )}
              </>
            )}
          </section>

          <section className={styles.card} aria-labelledby="send-title">
            <h2 id="send-title" className={s.legend}>
              Send or schedule
            </h2>
            <form
              className={s.testRow}
              onSubmit={(e) => {
                e.preventDefault();
                void sendTest();
              }}
              noValidate
            >
              <TextField
                label={isLocalMailpit ? 'Send local test to (.test)' : 'Send a test to'}
                type="email"
                value={testEmail}
                onChange={(e) => setTestEmail(e.target.value)}
                error={testError}
                disabled={!canSend || isDisabledProd}
                autoComplete="email"
              />
              <Button look="app" variant="secondary" type="submit" loading={testing} disabled={!canSend || isDisabledProd} icon="mail">
                Send test
              </Button>
            </form>

            {hasRealBackend && (
              <div className={s.scheduleBox}>
                <label className={s.checkLabel}>
                  <input
                    type="checkbox"
                    checked={scheduleEnabled}
                    onChange={(e) => setScheduleEnabled(e.target.checked)}
                    disabled={!canSend || isDisabledProd}
                  />
                  <span>Schedule for a later date &amp; time</span>
                </label>
                {scheduleEnabled && (
                  <TextField
                    label="Scheduled send time"
                    type="datetime-local"
                    value={scheduledLocal}
                    onChange={(e) => setScheduledLocal(e.target.value)}
                    disabled={!canSend || isDisabledProd}
                  />
                )}
              </div>
            )}

            <Button
              look="app"
              icon="send"
              disabled={!canSend || !recipients.length || isDisabledProd}
              onClick={openConfirmSend}
              block
            >
              {scheduleEnabled && hasRealBackend
                ? `Schedule for ${recipients.length} ${recipients.length === 1 ? 'household' : 'households'}`
                : `Send to ${recipients.length} ${recipients.length === 1 ? 'household' : 'households'}${__IS_DEMO_BUILD__ && appConfig.demoMode ? ' (simulated)' : ''}`}
            </Button>
          </section>
        </div>

        <section className={s.previewCard} aria-labelledby="preview-title" aria-busy={preview.status === 'loading'}>
          <h2 id="preview-title" className="visually-hidden">
            Email preview
          </h2>
          {hasRealBackend && !canSend ? (
            <article className={s.email}>
              <div className={s.emailBody}>
                <p className={styles.muted}>
                  You have read-only access to delivery history. Previewing recipient addresses and sending or
                  scheduling communications requires the <strong>communications.send</strong> permission.
                </p>
              </div>
            </article>
          ) : preview.status === 'error' && !preview.data ? (
            <div className={styles.dangerNotice} role="alert">
              <Icon name="alert" size={18} />
              <p>
                {errorMessage(preview.error)}{' '}
                <button type="button" className={styles.cardLink} onClick={() => void preview.reload()}>
                  Try again
                </button>
              </p>
            </div>
          ) : preview.data ? (
            <article className={s.email}>
              <div className={s.previewBar}>
                <span>Preview (no emails are sent)</span>
                {preview.data.htmlBody && (
                  <div className={s.previewTabs} role="tablist" aria-label="Preview format">
                    <button
                      type="button"
                      role="tab"
                      className={s.previewTab}
                      aria-selected={previewMode === 'text'}
                      data-active={previewMode === 'text' || undefined}
                      onClick={() => setPreviewMode('text')}
                    >
                      Plain text
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className={s.previewTab}
                      aria-selected={previewMode === 'html'}
                      data-active={previewMode === 'html' || undefined}
                      onClick={() => setPreviewMode('html')}
                    >
                      Branded HTML
                    </button>
                  </div>
                )}
              </div>
              <dl className={s.emailMeta}>
                <dt>From</dt>
                <dd>
                  {preview.data.senderDisplayName
                    ? `${preview.data.senderDisplayName} <${preview.data.fromAddress}>`
                    : `${w.couple.partnerOne.firstName} & ${w.couple.partnerTwo.firstName} via your wedding website`}
                </dd>
                <dt>To</dt>
                <dd>{`{{salutation}}`} · one personalized email per household</dd>
                <dt>Subject</dt>
                <dd>
                  <strong>{preview.data.subject}</strong>
                </dd>
              </dl>
              {previewMode === 'html' && preview.data.htmlBody ? (
                <iframe
                  className={s.htmlFrame}
                  sandbox=""
                  srcDoc={preview.data.htmlBody}
                  title="Branded HTML email preview"
                />
              ) : (
                <div className={s.emailBody}>{preview.data.body}</div>
              )}
              <p className={s.mergeNote}>
                <code>{'{{salutation}}'}</code> and <code>{'{{invitationLink}}'}</code> are filled securely per
                household at dispatch time. Private invitation links are never exposed in previews.
              </p>
            </article>
          ) : (
            <LoadingState label="Rendering preview…" />
          )}
        </section>
      </div>

      <section className={styles.card} aria-labelledby="history-title">
        <div className={styles.cardHeader}>
          <h2 id="history-title" className={styles.cardTitle}>
            Delivery history
          </h2>
          {hasRealBackend && canSend && (
            <div className={s.inlineActions}>
              {isLocalMailpit && (
                <Button look="app" variant="secondary" size="sm" loading={dispatching} onClick={() => void handleDispatchDue()}>
                  Process due emails
                </Button>
              )}
              <Button look="app" variant="ghost" size="sm" onClick={() => setShowAdminTools((v) => !v)}>
                {showAdminTools ? 'Hide templates & suppressions' : 'Templates & suppressions'}
              </Button>
            </div>
          )}
        </div>
        <AsyncBoundary state={history} reload={history.reload} label="Loading history…">
          {(records) => (
            <DataTable
              caption="Delivery history"
              rows={records}
              getRowId={(r) => r.id}
              pageSize={8}
              initialSort={{ key: 'date', dir: 'desc' }}
              empty={<p className={styles.muted}>Nothing sent or scheduled yet.</p>}
              columns={[
                {
                  key: 'date',
                  header: 'Date',
                  sortValue: (r) => r.createdAt,
                  render: (r) => (
                    <span>
                      {formatDateTime(r.createdAt, w.timeZone)}
                      {r.status === 'scheduled' && r.scheduledFor && (
                        <span className={styles.cellSub}>For {formatDateTime(r.scheduledFor, w.timeZone)}</span>
                      )}
                    </span>
                  ),
                },
                { key: 'subject', header: 'Subject', rowHeader: true, className: styles.wrap, render: (r) => r.subject },
                { key: 'type', header: 'Type', render: (r) => kindLabel(r.kind) },
                { key: 'count', header: 'Recipients', align: 'end', sortValue: (r) => r.recipientCount, render: (r) => r.recipientCount },
                { key: 'by', header: 'By', render: (r) => r.createdBy },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => {
                    const retryableDelivery = r.deliveries?.find(
                      (d) => d.status === 'permanently_failed' || d.status === 'temporarily_failed',
                    );
                    return (
                      <div className={s.inlineActions}>
                        {renderStatusBadge(r)}
                        {hasRealBackend && canSend && r.status === 'scheduled' && (
                          <Button
                            look="app"
                            variant="ghost"
                            size="sm"
                            loading={busyRowId === r.id}
                            onClick={() => void handleCancelBatch(r.id)}
                          >
                            Cancel
                          </Button>
                        )}
                        {hasRealBackend && canSend && retryableDelivery && (
                          <Button
                            look="app"
                            variant="ghost"
                            size="sm"
                            loading={busyRowId === retryableDelivery.id}
                            onClick={() => void handleRetryDelivery(retryableDelivery.id)}
                          >
                            Retry
                          </Button>
                        )}
                      </div>
                    );
                  },
                },
              ]}
            />
          )}
        </AsyncBoundary>
      </section>

      {hasRealBackend && showAdminTools && canSend && (
        <div className={s.templateGrid}>
          <section className={styles.card} aria-labelledby="template-editor-title">
            <h2 id="template-editor-title" className={styles.cardTitle}>
              Customize template ({REMINDER_LABELS[kind]})
            </h2>
            <p className={styles.cellSub}>
              Allowed placeholders: <code>{'{{salutation}}'}</code>, <code>{'{{coupleNames}}'}</code>,{' '}
              <code>{'{{weddingDate}}'}</code>, <code>{'{{weddingCity}}'}</code>, <code>{'{{rsvpDeadline}}'}</code>,{' '}
              <code>{'{{invitationLink}}'}</code>, <code>{'{{announcementNote}}'}</code>.
            </p>
            <TextField label="Subject template" value={tplSubject} onChange={(e) => setTplSubject(e.target.value)} />
            <TextArea label="Body template" value={tplBody} onChange={(e) => setTplBody(e.target.value)} rows={6} />
            <Button look="app" variant="secondary" loading={savingTpl} onClick={() => void handleSaveTemplate()}>
              Save template
            </Button>
          </section>

          <section className={styles.card} aria-labelledby="suppressions-title">
            <h2 id="suppressions-title" className={styles.cardTitle}>
              Suppressed recipients
            </h2>
            <p className={styles.cellSub}>
              Addresses that hard-bounced or reported a spam complaint are automatically skipped on future sends until
              corrected and lifted.
            </p>
            {suppressions.status === 'loading' ? (
              <LoadingState compact label="Loading suppressions…" />
            ) : (suppressions.data?.filter((item) => item.active).length ?? 0) === 0 ? (
              <p className={styles.muted}>No active email suppressions for this wedding.</p>
            ) : (
              <ul className={s.suppList}>
                {suppressions.data
                  ?.filter((item) => item.active)
                  .map((item) => (
                    <li key={item.id} className={s.suppItem}>
                      <span>
                        <span className={styles.cellPrimary}>{item.email}</span>
                        <span className={styles.cellSub}>{item.reason.replace(/_/g, ' ')}</span>
                      </span>
                      <Button look="app" variant="ghost" size="sm" onClick={() => void handleLiftSuppression(item.email)}>
                        Lift suppression
                      </Button>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        title={
          scheduleEnabled && hasRealBackend
            ? `Schedule “${REMINDER_LABELS[kind]}”?`
            : `Send “${REMINDER_LABELS[kind]}”?`
        }
        tone="primary"
        confirmLabel={
          __IS_DEMO_BUILD__ && appConfig.demoMode
            ? 'Record simulated send'
            : scheduleEnabled && hasRealBackend
              ? 'Schedule send'
              : isLocalMailpit
                ? 'Send to local Mailpit'
                : 'Send now'
        }
        onClose={() => setConfirming(false)}
        onConfirm={async () => {
          try {
            const scheduledIso =
              scheduleEnabled && hasRealBackend ? new Date(scheduledLocal).toISOString() : undefined;
            const record = await emailService.sendReminder(
              kind,
              { audience },
              {
                idempotencyKey: pendingIdemKey,
                ...(scheduledIso ? { scheduledFor: scheduledIso } : {}),
                ...(kind === 'announcement' && announcementNote.trim()
                  ? { announcementNote: announcementNote.trim() }
                  : {}),
              },
            );
            toast(
              __IS_DEMO_BUILD__ && appConfig.demoMode
                ? `Simulated send recorded for ${record.recipientCount} households. No email was delivered.`
                : scheduledIso
                  ? `Scheduled for ${record.recipientCount} ${record.recipientCount === 1 ? 'household' : 'households'}.`
                  : isLocalMailpit
                    ? `Captured in local Mailpit for ${record.recipientCount} ${record.recipientCount === 1 ? 'household' : 'households'} (not sent externally).`
                    : deliveryEnabled
                      ? `Email queued for ${record.recipientCount} households.`
                      : `Email request submitted for ${record.recipientCount} households.`,
              'info',
            );
            void history.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        This targets <strong>{recipients.length}</strong> {recipients.length === 1 ? 'household' : 'households'} (
        {AUDIENCE_LABELS[audience].toLowerCase()}).{' '}
        {__IS_DEMO_BUILD__ && appConfig.demoMode
          ? 'Because no email provider is connected, this only records the send in history. No guest will receive anything.'
          : scheduleEnabled && hasRealBackend
            ? `It will be held in the outbox until ${scheduledLocal} and can be cancelled any time beforehand.`
            : isLocalMailpit
              ? 'Local development mode: messages are captured strictly by local Mailpit and never leave your machine.'
              : 'Emails are queued in the transactional outbox with idempotency protection.'}
      </ConfirmDialog>
    </div>
  );
}
