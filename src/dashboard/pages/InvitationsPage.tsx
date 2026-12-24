import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Dialog } from '@/components/ui/Dialog';
import { SelectField, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { INVITATION_STATUS_META, InvitationBadge } from '@/components/ui/StatusBadge';
import { EmptyState, LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { isDemoRuntime } from '@/demo/runtime';
import { useAsync } from '@/hooks/useAsync';
import { emailService, guestService, invitationService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { Household, InvitationRow, InvitationStatus } from '@/types';
import { formatDateTime, formatShortDate } from '@/utils/format';
import { Can } from '../components/Can';
import { DataTable, type Column } from '../components/DataTable';
import { HistoryTimeline } from '../components/HistoryTimeline';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { FilterChips, SearchInput } from '../components/Toolbar';
import { useCopy } from '../components/useCopy';
import styles from '../dashboard.module.css';

type StatusFilter = 'all' | 'follow_up' | InvitationStatus;
const STATUSES = Object.keys(INVITATION_STATUS_META) as InvitationStatus[];
const isStatusFilter = (v: string | null): v is StatusFilter =>
  v === 'all' || v === 'follow_up' || STATUSES.includes(v as InvitationStatus);

export default function InvitationsPage() {
  const [showInactive, setShowInactive] = useState(false);
  const state = useAsync(async () => {
    const [invitations, households] = await Promise.all([
      invitationService.listInvitations({ includeInactive: showInactive }),
      guestService.listHouseholds(),
    ]);
    return { invitations, households };
  }, [showInactive]);

  const w = useWedding();
  const { can } = useAuth();
  const toast = useToast();
  const copy = useCopy();
  const demoMode = isDemoRuntime && appConfig.demoMode;
  const canManage = can('guests.manage');
  const canCopyLink = can('guests.manage') || can('communications.send');
  const canSend = can('communications.send');

  const [params, setParams] = useSearchParams();
  const raw = params.get('status');
  const status: StatusFilter = isStatusFilter(raw) ? raw : 'all';
  const setStatus = (s: StatusFilter) => setParams(s === 'all' ? {} : { status: s }, { replace: true });

  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<InvitationRow | null>(null);
  const [resending, setResending] = useState<InvitationRow | null>(null);
  const [revoking, setRevoking] = useState<InvitationRow | null>(null);
  const [rotating, setRotating] = useState<InvitationRow | null>(null);
  const [reason, setReason] = useState('');
  const [generating, setGenerating] = useState(false);
  const [bulkGenerating, setBulkGenerating] = useState(false);
  const [selectedHouseholdId, setSelectedHouseholdId] = useState('');
  const [customExpiresDate, setCustomExpiresDate] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const all = state.data?.invitations ?? [];
  const households = state.data?.households ?? [];

  const activeHouseholdIds = useMemo(
    () => new Set(all.filter((r) => !r.invitation.revokedAt).map((r) => r.household.id)),
    [all],
  );

  const eligibleHouseholds = useMemo<Household[]>(
    () =>
      households
        .filter((h) => !activeHouseholdIds.has(h.id) && (h.activeGuestCount === undefined || h.activeGuestCount > 0))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [households, activeHouseholdIds],
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((r) => {
      if (status === 'follow_up' ? !r.needsFollowUp : status !== 'all' && r.invitation.status !== status) return false;
      if (!q) return true;
      return [r.household.name, r.household.salutation, r.primaryGuest.email ?? ''].some((v) =>
        v.toLowerCase().includes(q),
      );
    });
  }, [all, status, query]);

  const counts = (s: InvitationStatus) => all.filter((r) => r.invitation.status === s).length;

  const isRowActive = (r: InvitationRow) =>
    !r.invitation.revokedAt && Date.parse(r.invitation.expiresAt) > Date.now();

  const handleCopyStableLink = async (r: InvitationRow) => {
    try {
      if (demoMode && r.link) {
        copy(r.link, 'Invitation link copied');
        return;
      }
      const retrieved = await invitationService.retrieveInvitationLink(r.invitation.id);
      copy(retrieved.url, 'Stable invitation link copied');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const handlePreviewInvitation = async (r: InvitationRow) => {
    try {
      const url = demoMode && r.link ? r.link : (await invitationService.retrieveInvitationLink(r.invitation.id)).url;
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const handleGenerateOne = async () => {
    if (!selectedHouseholdId) {
      toast('Select an eligible household first.', 'error');
      return;
    }
    setBusyAction(true);
    try {
      const expiresAt = customExpiresDate ? new Date(`${customExpiresDate}T23:59:59Z`).toISOString() : undefined;
      await invitationService.createInvitation({ householdId: selectedHouseholdId, expiresAt });
      toast('Secure invitation generated.');
      setGenerating(false);
      setSelectedHouseholdId('');
      setCustomExpiresDate('');
      void state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleBulkGenerate = async () => {
    if (eligibleHouseholds.length === 0) return;
    setBusyAction(true);
    try {
      const batch = eligibleHouseholds.slice(0, 50).map((h) => h.id);
      const res = await invitationService.bulkCreateInvitations({ householdIds: batch });
      toast(
        `Generated ${res.createdCount} invitation${res.createdCount === 1 ? '' : 's'}${
          res.skippedCount ? ` (${res.skippedCount} skipped)` : ''
        }${res.failedCount ? ` (${res.failedCount} failed)` : ''}.`,
      );
      setBulkGenerating(false);
      void state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const columns: Column<InvitationRow>[] = [
    {
      key: 'household',
      header: 'Household',
      rowHeader: true,
      sortValue: (r) => r.household.name,
      render: (r) => (
        <span>
          <span className={styles.cellPrimary}>{r.household.name}</span>
          <span className={styles.cellSub}>
            {r.guestCount} {r.guestCount === 1 ? 'guest' : 'guests'} · {r.household.seatsAllocated} seats
            {r.household.plusOneAllowed ? ' incl. plus-one' : ''}
          </span>
        </span>
      ),
    },
    {
      key: 'contact',
      header: 'Primary contact',
      render: (r) => (
        <span className={styles.wrap}>{r.primaryGuest.email ?? <span className={styles.muted}>No email</span>}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortValue: (r) => STATUSES.indexOf(r.invitation.status),
      render: (r) => (
        <span style={{ display: 'inline-flex', gap: '0.35rem', flexWrap: 'wrap' }}>
          <InvitationBadge status={r.invitation.status} />
          {r.needsFollowUp && (
            <span className={styles.cellSub} style={{ color: 'var(--gold-ink)' }}>
              Needs follow-up
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'sent',
      header: 'Sent',
      sortValue: (r) => r.invitation.sentAt ?? '',
      render: (r) =>
        r.invitation.sentAt ? (
          <span>
            {formatShortDate(r.invitation.sentAt, w.timeZone)}
            {r.invitation.deliveryMode === 'local_mailpit' && (
              <span className={styles.cellSub}>Local Mailpit</span>
            )}
          </span>
        ) : (
          <span className={styles.muted}>Not sent</span>
        ),
    },
    {
      key: 'opened',
      header: 'Opened',
      sortValue: (r) => r.invitation.openedAt ?? '',
      render: (r) =>
        r.invitation.openedAt ? (
          formatShortDate(r.invitation.openedAt, w.timeZone)
        ) : (
          <span className={styles.muted}>Not yet</span>
        ),
    },
    {
      key: 'expires',
      header: 'Expires',
      sortValue: (r) => r.invitation.expiresAt,
      render: (r) => formatShortDate(r.invitation.expiresAt, w.timeZone),
    },
    {
      key: 'rsvp',
      header: 'RSVP',
      sortValue: (r) => r.rsvp?.updatedAt ?? '',
      render: (r) =>
        r.rsvp ? (
          <span>
            <span className={styles.cellPrimary}>
              {r.rsvp.responses.filter((x) => x.attending).length + (r.rsvp.plusOne ? 1 : 0)} attending
            </span>
            <span className={styles.cellSub}>{formatDateTime(r.rsvp.updatedAt, w.timeZone)}</span>
          </span>
        ) : (
          <span className={styles.muted}>No response</span>
        ),
    },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (r) => {
        const active = isRowActive(r);
        return (
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.actionButton}
              disabled={!active || !canCopyLink}
              onClick={() => void handleCopyStableLink(r)}
              aria-label={`Copy invitation link for ${r.household.name}`}
              title={
                !active
                  ? 'Inactive invitation cannot be copied'
                  : canCopyLink
                    ? 'Copy stable invitation link'
                    : 'Your role cannot retrieve usable invitation links'
              }
            >
              <Icon name="copy" size={17} />
            </button>
            <button
              type="button"
              className={styles.actionButton}
              disabled={!active || !canCopyLink}
              onClick={() => void handlePreviewInvitation(r)}
              aria-label={`Preview invitation for ${r.household.name}`}
              title={active && canCopyLink ? 'Preview invitation in new tab' : 'Unavailable'}
            >
              <Icon name="external" size={17} />
            </button>
            <button
              type="button"
              className={styles.actionButton}
              onClick={() => setHistory(r)}
              aria-label={`View history for ${r.household.name}`}
              title="Activity history"
            >
              <Icon name="history" size={17} />
            </button>
            <button
              type="button"
              className={styles.actionButton}
              onClick={() => setResending(r)}
              disabled={!active || !canSend}
              aria-label={`Send invitation to ${r.household.name}`}
              title={
                !active
                  ? 'Inactive invitation cannot be sent'
                  : canSend
                    ? demoMode
                      ? 'Resend (demo)'
                      : 'Send local test email (Mailpit)'
                    : 'Your role cannot send communications'
              }
            >
              <Icon name="send" size={17} />
            </button>
            {canManage && (
              <>
                <button
                  type="button"
                  className={styles.actionButton}
                  disabled={!active}
                  onClick={() => {
                    setReason('');
                    setRotating(r);
                  }}
                  aria-label={`Replace invitation link for ${r.household.name}`}
                  title={active ? 'Replace / rotate link' : 'Already inactive'}
                >
                  <Icon name="refresh" size={17} />
                </button>
                <button
                  type="button"
                  className={styles.actionButton}
                  disabled={!active}
                  onClick={() => {
                    setReason('');
                    setRevoking(r);
                  }}
                  aria-label={`Revoke invitation for ${r.household.name}`}
                  title={active ? 'Revoke invitation' : 'Already revoked'}
                >
                  <Icon name="close" size={17} />
                </button>
              </>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className={styles.page}>
      <PageHeader
        title="Invitations"
        intro="One active invitation per household. Links use 256-bit private credentials and are retrieved on demand without exposing personal details."
        actions={
          <Can permission="guests.manage">
            {eligibleHouseholds.length > 1 && (
              <Button look="app" variant="secondary" icon="sparkle" onClick={() => setBulkGenerating(true)}>
                Generate for all eligible ({Math.min(eligibleHouseholds.length, 50)})
              </Button>
            )}
            <Button
              look="app"
              icon="plus"
              disabled={eligibleHouseholds.length === 0}
              onClick={() => {
                setSelectedHouseholdId(eligibleHouseholds[0]?.id ?? '');
                setCustomExpiresDate('');
                setGenerating(true);
              }}
            >
              Generate invitation
            </Button>
          </Can>
        }
      />

      <AsyncBoundary state={state} reload={state.reload} label="Loading invitations…">
        {() => (
          <>
            <FilterChips
              label="Filter by status"
              value={status}
              onChange={setStatus}
              options={[
                { value: 'all', label: 'All', count: all.length },
                { value: 'follow_up', label: 'Needs follow-up', count: all.filter((r) => r.needsFollowUp).length },
                ...STATUSES.filter((s) => showInactive || (s !== 'revoked' && s !== 'replaced')).map((s) => ({
                  value: s,
                  label: INVITATION_STATUS_META[s].label,
                  count: counts(s),
                })),
              ]}
            />
            <div className={styles.toolbar}>
              <SearchInput
                value={query}
                onChange={setQuery}
                label="Search invitations"
                placeholder="Search household or email…"
              />
              <label style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.85rem' }}>
                <input
                  type="checkbox"
                  checked={showInactive}
                  onChange={(e) => setShowInactive(e.target.checked)}
                  style={{ accentColor: 'var(--wine)' }}
                />{' '}
                Show revoked / replaced
              </label>
            </div>
            <p className={styles.muted} aria-live="polite">
              {rows.length} of {all.length} invitations
              {eligibleHouseholds.length > 0 && ` · ${eligibleHouseholds.length} eligible household${eligibleHouseholds.length === 1 ? '' : 's'} without an active link`}
            </p>
            <DataTable
              caption="Invitations"
              rows={rows}
              columns={columns}
              getRowId={(r) => r.invitation.id}
              initialSort={{ key: 'household', dir: 'asc' }}
              empty={
                all.length === 0 ? (
                  <EmptyState
                    icon="mail"
                    title="No invitations generated yet"
                    description={
                      eligibleHouseholds.length > 0
                        ? 'Generate secure invitation links for your households individually or all at once.'
                        : 'Add guests and households on the Guest list first, then generate invitations here.'
                    }
                    action={
                      canManage && eligibleHouseholds.length > 0 ? (
                        <Button
                          look="app"
                          icon="plus"
                          onClick={() => {
                            setSelectedHouseholdId(eligibleHouseholds[0]?.id ?? '');
                            setGenerating(true);
                          }}
                        >
                          Generate invitation
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <EmptyState icon="mail" title="No invitations in this filter" description="Try another status or clear your search." />
                )
              }
            />
          </>
        )}
      </AsyncBoundary>

      {generating && (
        <Dialog
          open
          onClose={() => setGenerating(false)}
          title="Generate secure invitation"
          description="Issues a cryptographically random 256-bit invitation link for the selected household."
          footer={
            <>
              <Button look="app" variant="ghost" onClick={() => setGenerating(false)} disabled={busyAction}>
                Cancel
              </Button>
              <Button look="app" icon="plus" loading={busyAction} onClick={() => void handleGenerateOne()}>
                Generate invitation
              </Button>
            </>
          }
        >
          <div className={styles.formGrid}>
            <SelectField
              label="Eligible household"
              className={styles.full}
              value={selectedHouseholdId}
              placeholder="Choose a household…"
              options={eligibleHouseholds.map((h) => ({
                value: h.id,
                label: `${h.name} (“${h.salutation}”)`,
              }))}
              onChange={(e) => setSelectedHouseholdId(e.target.value)}
            />
            <TextField
              label="Custom expiration date"
              type="date"
              optional
              className={styles.full}
              hint="Leave blank to use the default post-wedding expiration window (independent of the RSVP deadline)."
              value={customExpiresDate}
              onChange={(e) => setCustomExpiresDate(e.target.value)}
            />
          </div>
        </Dialog>
      )}

      <ConfirmDialog
        open={bulkGenerating}
        title={`Generate invitations for ${Math.min(eligibleHouseholds.length, 50)} households?`}
        tone="primary"
        confirmLabel="Generate invitations"
        onClose={() => setBulkGenerating(false)}
        onConfirm={handleBulkGenerate}
      >
        Creates one secure 256-bit invitation for each eligible household without an active link (up to 50 per batch). Existing active invitations are left untouched.
      </ConfirmDialog>

      <ConfirmDialog
        open={!!revoking}
        title={`Revoke invitation for ${revoking?.household.name ?? ''}?`}
        confirmLabel="Revoke invitation"
        onClose={() => setRevoking(null)}
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await invitationService.revokeInvitation(revoking.invitation.id, reason || undefined);
            toast(`Invitation for ${revoking.household.name} revoked.`);
            setRevoking(null);
            void state.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        <p style={{ marginBottom: '0.75rem' }}>
          Revoking immediately disables the invitation link and ends any active guest access sessions for{' '}
          <strong>{revoking?.household.name}</strong>. Revoked invitations cannot be reactivated; generate a new invitation instead.
        </p>
        <TextField
          label="Reason"
          optional
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          hint="Recorded in the audit log (max 200 characters)."
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={!!rotating}
        title={`Replace invitation link for ${rotating?.household.name ?? ''}?`}
        tone="primary"
        confirmLabel="Replace link"
        onClose={() => setRotating(null)}
        onConfirm={async () => {
          if (!rotating) return;
          try {
            await invitationService.rotateInvitation(rotating.invitation.id, { reason: reason || undefined });
            toast(`Issued a new invitation link for ${rotating.household.name}. The previous link is now unusable.`);
            setRotating(null);
            void state.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        <p style={{ marginBottom: '0.75rem' }}>
          Replacing generates a brand-new 256-bit link for <strong>{rotating?.household.name}</strong> and immediately invalidates the previous link and any open guest sessions.
        </p>
        <TextField
          label="Reason"
          optional
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          hint="e.g. Link forwarded unintentionally or household updated."
        />
      </ConfirmDialog>

      {history && <InvitationHistoryDrawer row={history} onClose={() => setHistory(null)} />}

      <ConfirmDialog
        open={!!resending}
        title={demoMode ? 'Resend invitation?' : 'Send local test invitation email?'}
        tone="primary"
        confirmLabel={
          demoMode && !emailService.isDeliveryConfigured()
            ? 'Resend (simulated)'
            : 'Send local test email'
        }
        onClose={() => setResending(null)}
        onConfirm={async () => {
          if (!resending) return;
          try {
            const evt = await invitationService.resendInvitation(resending.invitation.id);
            toast(evt.summary || 'Invitation delivery recorded.', 'info');
            setResending(null);
            void state.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        This sends the invitation for <strong>{resending?.household.name}</strong> to{' '}
        {resending?.primaryGuest.email ?? 'no email on file'}.
        {demoMode
          ? ' Demo mode: recorded in history, no email leaves the browser.'
          : ' Local development mode captures emails in local Mailpit only — no external emails are sent (production Resend delivery is Phase 7).'}
      </ConfirmDialog>
    </div>
  );
}

function InvitationHistoryDrawer({ row, onClose }: { row: InvitationRow; onClose: () => void }) {
  const events = useAsync(() => invitationService.getInvitationHistory(row.invitation.id), [row.invitation.id]);
  return (
    <Dialog open onClose={onClose} title={row.household.name} description="Invitation activity history" variant="drawer">
      {events.status === 'success' ? (
        <HistoryTimeline events={events.data} />
      ) : events.status === 'error' ? (
        <p>{errorMessage(events.error)}</p>
      ) : (
        <LoadingState compact />
      )}
    </Dialog>
  );
}
