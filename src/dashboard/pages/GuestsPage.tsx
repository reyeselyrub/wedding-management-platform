import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, ButtonLink } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Dialog } from '@/components/ui/Dialog';
import { Checkbox, SelectField, TextArea, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { InvitationBadge, RsvpBadge } from '@/components/ui/StatusBadge';
import { EmptyState, LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { dashboardService, emailService, guestService, invitationService } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { AgeGroup, GuestRow, GuestRsvpStatus, Household } from '@/types';
import { AddGuestDialog } from '../guests/AddGuestDialog';
import { HouseholdsDialog } from '../guests/HouseholdsDialog';
import { mealChoicesFor } from '../meals/GuestMealDialog';
import { Can } from '../components/Can';
import { DataTable, type Column } from '../components/DataTable';
import { HistoryTimeline } from '../components/HistoryTimeline';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { FilterSelect, SearchInput } from '../components/Toolbar';
import { useCopy } from '../components/useCopy';
import styles from '../dashboard.module.css';

type RsvpFilter = 'all' | 'attending' | 'declined' | 'pending';
type SeatFilter = 'all' | 'seated' | 'unseated';

const fullName = (r: GuestRow) => `${r.guest.firstName} ${r.guest.lastName}`;

export default function GuestsPage() {
  const state = useAsync(async () => {
    const [guestRows, households] = await Promise.all([guestService.listGuestRows(), guestService.listHouseholds()]);
    return { rows: guestRows, households };
  });
  const { can } = useAuth();
  const toast = useToast();
  const copy = useCopy();
  const [query, setQuery] = useState('');
  const [rsvp, setRsvp] = useState<RsvpFilter>('all');
  const [seat, setSeat] = useState<SeatFilter>('all');
  const [householdFilter, setHouseholdFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('all');
  const [showArchived, setShowArchived] = useState(false);
  const [viewing, setViewing] = useState<GuestRow | null>(null);
  const [editing, setEditing] = useState<GuestRow | null>(null);
  const [archiving, setArchiving] = useState<GuestRow | null>(null);
  const [resending, setResending] = useState<GuestRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [managingHouseholds, setManagingHouseholds] = useState(false);

  const allRows = state.data?.rows ?? [];
  const allHouseholds = state.data?.households ?? [];

  const availableTags = useMemo(() => {
    const set = new Set<string>();
    for (const h of allHouseholds) {
      for (const t of h.tags) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allHouseholds]);

  const sortedHouseholds = useMemo(
    () => [...allHouseholds].sort((a, b) => a.name.localeCompare(b.name)),
    [allHouseholds],
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter((r) => {
      if (r.guest.archived !== showArchived) return false;
      if (rsvp !== 'all' && r.rsvpStatus !== rsvp) return false;
      if (seat === 'seated' && !r.tableId) return false;
      if (seat === 'unseated' && (r.tableId || r.rsvpStatus !== 'attending')) return false;
      if (householdFilter !== 'all' && r.household.id !== householdFilter) return false;
      if (tagFilter !== 'all' && !r.household.tags.includes(tagFilter)) return false;
      if (!q) return true;
      return [
        fullName(r),
        r.household.name,
        r.guest.email ?? '',
        r.guest.phone ?? '',
        r.tableName ?? '',
        r.dietary ?? '',
        r.guest.notes ?? '',
        ...r.household.tags,
      ].some((v) => v.toLowerCase().includes(q));
    });
  }, [allRows, query, rsvp, seat, householdFilter, tagFilter, showArchived]);

  const columns: Column<GuestRow>[] = [
    {
      key: 'name',
      header: 'Guest',
      rowHeader: true,
      sortValue: (r) => fullName(r),
      render: (r) => (
        <span>
          <span className={styles.cellPrimary}>{fullName(r)}</span>
          <span className={styles.cellSub}>{r.guest.plusOneOf ? 'Plus-one' : r.guest.ageGroup === 'child' ? 'Child' : r.guest.isPrimary ? 'Primary contact' : 'Guest'}</span>
        </span>
      ),
    },
    { key: 'household', header: 'Household', sortValue: (r) => r.household.name, render: (r) => r.household.name },
    { key: 'email', header: 'Email', render: (r) => r.guest.email ?? <span className={styles.muted}>—</span> },
    { key: 'phone', header: 'Phone', render: (r) => r.guest.phone ?? <span className={styles.muted}>—</span> },
    { key: 'invitation', header: 'Invitation', sortValue: (r) => r.invitation.status, render: (r) => <InvitationBadge status={r.invitation.status} /> },
    { key: 'rsvp', header: 'RSVP', sortValue: (r) => r.rsvpStatus, render: (r) => <RsvpBadge status={r.rsvpStatus} /> },
    {
      key: 'seats',
      header: 'Seats',
      sortValue: (r) => r.household.seatsAllocated,
      render: (r) => (
        <span title="Confirmed / allocated for the household">
          {r.householdSeatsConfirmed} / {r.household.seatsAllocated}
        </span>
      ),
    },
    { key: 'plusone', header: 'Plus-one', render: (r) => (r.household.plusOneAllowed ? 'Allowed' : <span className={styles.muted}>No</span>) },
    { key: 'meal', header: 'Meal', sortValue: (r) => r.mealLabel ?? '', render: (r) => r.mealLabel ?? <span className={styles.muted}>—</span> },
    { key: 'table', header: 'Table', sortValue: (r) => r.tableName ?? '~', render: (r) => r.tableName ?? <span className={styles.muted}>Unassigned</span> },
    { key: 'notes', header: 'Notes', className: styles.wrap, render: (r) => r.guest.notes ?? r.dietary ?? <span className={styles.muted}>—</span> },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (r) => (
        <div className={styles.rowActions}>
          <button type="button" className={styles.actionButton} onClick={() => setViewing(r)} aria-label={`View ${fullName(r)}`} title="View">
            <Icon name="eye" size={17} />
          </button>
          <button
            type="button"
            className={styles.actionButton}
            onClick={() => setEditing(r)}
            disabled={!can('guests.manage') && !can('rsvps.manage')}
            aria-label={`Edit ${fullName(r)}`}
            title="Edit"
          >
            <Icon name="edit" size={17} />
          </button>
          <button
            type="button"
            className={styles.actionButton}
            onClick={async () => {
              try {
                if (r.invitation.token) {
                  copy(invitationService.invitationUrl(r.invitation.token), 'Invitation link copied');
                  return;
                }
                const retrieved = await invitationService.retrieveInvitationLink(r.invitation.id);
                copy(retrieved.url, 'Stable invitation link copied');
              } catch (e) {
                toast(errorMessage(e), 'error');
              }
            }}
            disabled={
              (!r.invitation.token && (!r.invitation.id || r.invitation.id === 'none' || !!r.invitation.revokedAt)) ||
              (!r.invitation.token && !can('guests.manage') && !can('communications.send'))
            }
            aria-label={`Copy invitation link for ${r.household.name}`}
            title={
              r.invitation.token || (r.invitation.id && r.invitation.id !== 'none' && !r.invitation.revokedAt)
                ? can('guests.manage') || can('communications.send') || !!r.invitation.token
                  ? 'Copy stable invitation link'
                  : 'Your role cannot retrieve usable invitation links'
                : 'Generate an invitation under Invitations first'
            }
          >
            <Icon name="copy" size={17} />
          </button>
          <button
            type="button"
            className={styles.actionButton}
            onClick={() => setResending(r)}
            disabled={
              !can('communications.send') ||
              (!r.invitation.token && (!r.invitation.id || r.invitation.id === 'none' || !!r.invitation.revokedAt))
            }
            aria-label={`Resend invitation to ${r.household.name}`}
            title={
              r.invitation.token || (r.invitation.id && r.invitation.id !== 'none' && !r.invitation.revokedAt)
                ? 'Send / resend invitation'
                : 'Generate an invitation under Invitations first'
            }
          >
            <Icon name="send" size={17} />
          </button>
          {r.guest.archived ? (
            <button
              type="button"
              className={styles.actionButton}
              disabled={!can('guests.manage')}
              onClick={async () => {
                try {
                  await guestService.restoreGuest(r.guest.id);
                  toast(`${fullName(r)} restored`);
                  void state.reload();
                } catch (e) {
                  toast(errorMessage(e), 'error');
                }
              }}
              aria-label={`Restore ${fullName(r)}`}
              title="Restore"
            >
              <Icon name="refresh" size={17} />
            </button>
          ) : (
            <button type="button" className={styles.actionButton} onClick={() => setArchiving(r)} disabled={!can('guests.manage')} aria-label={`Archive ${fullName(r)}`} title="Archive">
              <Icon name="archive" size={17} />
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className={styles.page}>
      <PageHeader
        title="Guest list"
        intro="Everyone you’ve invited, with their household, invitation and RSVP status."
        actions={
          <Can permission="guests.manage">
            <Button look="app" variant="secondary" icon="users" onClick={() => setManagingHouseholds(true)}>
              Manage households
            </Button>
            <ButtonLink to="/dashboard/guests/import" look="app" variant="secondary" icon="upload">
              Import spreadsheet
            </ButtonLink>
            <Button look="app" icon="plus" onClick={() => setAdding(true)}>
              Add guest
            </Button>
          </Can>
        }
      />
      <div className={styles.toolbar}>
        <SearchInput value={query} onChange={setQuery} label="Search guests" placeholder="Search name, household, email, dietary…" />
        <FilterSelect
          label="RSVP"
          value={rsvp}
          onChange={setRsvp}
          options={[
            { value: 'all', label: 'All' },
            { value: 'attending', label: 'Attending' },
            { value: 'declined', label: 'Declined' },
            { value: 'pending', label: 'Pending' },
          ]}
        />
        <FilterSelect
          label="Seating"
          value={seat}
          onChange={setSeat}
          options={[
            { value: 'all', label: 'All' },
            { value: 'seated', label: 'Seated' },
            { value: 'unseated', label: 'Attending, unseated' },
          ]}
        />
        {sortedHouseholds.length > 0 && (
          <FilterSelect
            label="Household"
            value={householdFilter}
            onChange={setHouseholdFilter}
            options={[{ value: 'all', label: 'All households' }, ...sortedHouseholds.map((h) => ({ value: h.id, label: h.name }))]}
          />
        )}
        {availableTags.length > 0 && (
          <FilterSelect
            label="Tag"
            value={tagFilter}
            onChange={setTagFilter}
            options={[{ value: 'all', label: 'All tags' }, ...availableTags.map((t) => ({ value: t, label: t }))]}
          />
        )}
        <label style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.85rem' }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} style={{ accentColor: 'var(--wine)' }} /> Show archived
        </label>
      </div>

      <AsyncBoundary state={state} reload={state.reload} label="Loading guests…">
        {(loaded) => (
          <>
            <p className={styles.muted} aria-live="polite">
              {rows.length} of {loaded.rows.filter((r) => r.guest.archived === showArchived).length} {showArchived ? 'archived ' : ''}guests · {loaded.households.length}{' '}
              {loaded.households.length === 1 ? 'household' : 'households'}
            </p>
            <DataTable
              caption="Guest list"
              rows={rows}
              columns={columns}
              getRowId={(r) => r.guest.id}
              initialSort={{ key: 'name', dir: 'asc' }}
              empty={
                loaded.rows.length === 0 ? (
                  <EmptyState
                    icon="users"
                    title="Your guest list is empty"
                    description="Add guests one by one, create households first, or import a spreadsheet when available."
                    action={
                      <span style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                        <Button look="app" icon="plus" onClick={() => setAdding(true)} disabled={!can('guests.manage')}>
                          Add guest
                        </Button>
                        <Button look="app" variant="secondary" icon="users" onClick={() => setManagingHouseholds(true)} disabled={!can('guests.manage')}>
                          Manage households
                        </Button>
                      </span>
                    }
                  />
                ) : (
                  <EmptyState
                    icon="search"
                    title="No guests match"
                    description="Try a different search or clear the filters."
                    action={
                      <Button
                        look="app"
                        variant="secondary"
                        onClick={() => {
                          setQuery('');
                          setRsvp('all');
                          setSeat('all');
                          setHouseholdFilter('all');
                          setTagFilter('all');
                          setShowArchived(false);
                        }}
                      >
                        Clear filters
                      </Button>
                    }
                  />
                )
              }
            />
          </>
        )}
      </AsyncBoundary>

      {managingHouseholds && (
        <HouseholdsDialog
          households={allHouseholds}
          rows={allRows}
          onClose={() => setManagingHouseholds(false)}
          onChanged={() => void state.reload()}
        />
      )}
      {adding && (
        <AddGuestDialog
          households={allHouseholds}
          onClose={() => setAdding(false)}
          onSaved={({ guests, household }) => {
            setAdding(false);
            setShowArchived(false);
            toast(guests.length === 1 ? `${guests[0]!.firstName} ${guests[0]!.lastName} added to ${household.name}` : `${guests.length} guests added to ${household.name}`);
            void state.reload();
          }}
        />
      )}
      {viewing && <GuestDrawer row={viewing} onClose={() => setViewing(null)} />}
      {editing && (
        <EditGuestDialog
          row={editing}
          households={allHouseholds}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast('Guest updated');
            void state.reload();
          }}
        />
      )}
      <ConfirmDialog
        open={!!archiving}
        title={`Archive ${archiving ? fullName(archiving) : ''}?`}
        confirmLabel="Archive guest"
        onClose={() => setArchiving(null)}
        onConfirm={async () => {
          if (!archiving) return;
          try {
            await guestService.archiveGuest(archiving.guest.id);
            toast(`${fullName(archiving)} archived. You can restore them from “Show archived”.`);
            void state.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        Archived guests are hidden from counts, seating and exports. Their RSVP history is kept and they can be restored at any time.
      </ConfirmDialog>
      <ConfirmDialog
        open={!!resending}
        title="Resend invitation?"
        tone="primary"
        confirmLabel={__IS_DEMO_BUILD__ && appConfig.demoMode && !emailService.isDeliveryConfigured() ? 'Resend (simulated)' : 'Resend invitation'}
        onClose={() => setResending(null)}
        onConfirm={async () => {
          if (!resending) return;
          try {
            await invitationService.resendInvitation(resending.invitation.id);
            toast(
              __IS_DEMO_BUILD__ && appConfig.demoMode && !emailService.isDeliveryConfigured()
                ? 'Resend recorded. Demo mode: no email was actually sent.'
                : emailService.isDeliveryConfigured()
                  ? 'Invitation resend queued.'
                  : 'Invitation resend requested.',
              'info',
            );
            void state.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        This will resend the invitation for <strong>{resending?.household.name}</strong> to {resending?.guest.email ?? 'the primary contact'}.
        {__IS_DEMO_BUILD__ && appConfig.demoMode && !emailService.isDeliveryConfigured()
          ? ' In this demo the action is recorded in the history, but no email leaves the browser.'
          : ''}
      </ConfirmDialog>
    </div>
  );
}

function GuestDrawer({ row, onClose }: { row: GuestRow; onClose: () => void }) {
  const history = useAsync(() => dashboardService.getHistory(row.household.id), [row.household.id]);
  return (
    <Dialog open onClose={onClose} title={fullName(row)} description={`${row.household.name} · “${row.household.salutation}”`} variant="drawer">
      <div style={{ display: 'grid', gap: '1.25rem', fontFamily: 'var(--font-ui)', fontSize: '0.9rem' }}>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <RsvpBadge status={row.rsvpStatus} />
          <InvitationBadge status={row.invitation.status} />
        </div>
        <dl className={styles.kv}>
          <dt>Email</dt>
          <dd>{row.guest.email ?? '—'}</dd>
          <dt>Phone</dt>
          <dd>{row.guest.phone ?? '—'}</dd>
          <dt>Age group</dt>
          <dd>{row.guest.ageGroup === 'child' ? 'Child' : 'Adult'}</dd>
          <dt>Role in household</dt>
          <dd>{row.guest.plusOneOf ? 'Plus-one' : row.guest.isPrimary ? 'Primary contact' : 'Member'}</dd>
          <dt>Seats</dt>
          <dd>
            {row.householdSeatsConfirmed} confirmed of {row.household.seatsAllocated}
          </dd>
          <dt>Plus-one</dt>
          <dd>{row.household.plusOneAllowed ? 'Allowed' : 'Not included'}</dd>
          <dt>Tags</dt>
          <dd>{row.household.tags.length ? row.household.tags.join(', ') : '—'}</dd>
          <dt>Meal</dt>
          <dd>{row.mealLabel ?? '—'}</dd>
          <dt>Dietary</dt>
          <dd>{row.dietary ?? row.guest.dietaryNotes ?? '—'}</dd>
          <dt>Table</dt>
          <dd>{row.tableName ?? 'Unassigned'}</dd>
          <dt>Notes</dt>
          <dd>{row.guest.notes ?? '—'}</dd>
        </dl>
        <div>
          <h3 style={{ fontSize: '1.2rem', marginBottom: '0.75rem' }}>Household activity</h3>
          {history.status === 'success' ? <HistoryTimeline events={history.data} /> : history.status === 'error' ? <p>{errorMessage(history.error)}</p> : <LoadingState compact />}
        </div>
        <Link to="/dashboard/rsvps" className={styles.cardLink}>
          Open RSVP tracking →
        </Link>
      </div>
    </Dialog>
  );
}

const SPLIT_HOUSEHOLD_VALUE = '__split__';

function EditGuestDialog({
  row,
  households,
  onClose,
  onSaved,
}: {
  row: GuestRow;
  households: Household[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const w = useWedding();
  const { can } = useAuth();
  const canGuest = can('guests.manage');
  const canRsvp = can('rsvps.manage');
  const [reply, setReply] = useState({ rsvpStatus: row.rsvpStatus as GuestRsvpStatus, mealOptionId: row.mealOptionId ?? '', dietary: row.dietary ?? '' });
  const replyChanged = reply.rsvpStatus !== row.rsvpStatus || reply.mealOptionId !== (row.mealOptionId ?? '') || reply.dietary !== (row.dietary ?? '');
  const [form, setForm] = useState({
    firstName: row.guest.firstName,
    lastName: row.guest.lastName,
    email: row.guest.email ?? '',
    phone: row.guest.phone ?? '',
    ageGroup: row.guest.ageGroup as AgeGroup,
    dietaryNotes: row.guest.dietaryNotes ?? row.dietary ?? '',
    notes: row.guest.notes ?? '',
  });
  const [targetHouseholdId, setTargetHouseholdId] = useState(row.household.id);
  const [makePrimaryOnMove, setMakePrimaryOnMove] = useState(false);
  const [splitName, setSplitName] = useState('');
  const [splitSalutation, setSplitSalutation] = useState('');

  const detailsChanged =
    form.firstName !== row.guest.firstName ||
    form.lastName !== row.guest.lastName ||
    form.email !== (row.guest.email ?? '') ||
    form.phone !== (row.guest.phone ?? '') ||
    form.ageGroup !== row.guest.ageGroup ||
    form.dietaryNotes !== (row.guest.dietaryNotes ?? row.dietary ?? '') ||
    form.notes !== (row.guest.notes ?? '');

  const householdChanged = targetHouseholdId !== row.household.id;

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const set = (k: 'firstName' | 'lastName' | 'email' | 'phone' | 'dietaryNotes' | 'notes') =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const sortedHouseholds = useMemo(
    () => [...households].sort((a, b) => a.name.localeCompare(b.name)),
    [households],
  );

  const save = async () => {
    setBusy(true);
    setFormError(null);
    setErrors({});
    try {
      if (canGuest && (detailsChanged || (!householdChanged && !replyChanged))) {
        await guestService.updateGuest(row.guest.id, {
          firstName: form.firstName,
          lastName: form.lastName,
          email: form.email,
          phone: form.phone,
          ageGroup: form.ageGroup,
          dietaryNotes: form.dietaryNotes,
          notes: form.notes,
        });
      }
      if (canGuest && householdChanged) {
        if (targetHouseholdId === SPLIT_HOUSEHOLD_VALUE) {
          if (!splitName.trim()) {
            setErrors({ splitName: 'Enter a name for the new household.' });
            setBusy(false);
            return;
          }
          await guestService.moveGuestHousehold(row.guest.id, {
            splitToNewHousehold: {
              name: splitName.trim(),
              salutation: splitSalutation.trim() || undefined,
            },
          });
        } else {
          await guestService.moveGuestHousehold(row.guest.id, {
            targetHouseholdId,
            makePrimary: makePrimaryOnMove,
          });
        }
      }
      if (canRsvp && replyChanged) {
        await guestService.updateGuestResponse(row.guest.id, {
          rsvpStatus: reply.rsvpStatus,
          mealOptionId: reply.rsvpStatus === 'attending' ? reply.mealOptionId || null : null,
          dietaryRestrictions: reply.rsvpStatus === 'attending' ? reply.dietary : '',
        });
      }
      onSaved();
    } catch (e) {
      if (isServiceError(e) && (e.code === 'VALIDATION' || e.code === 'CONFLICT')) {
        setErrors(e.fieldErrors);
        setFormError(Object.keys(e.fieldErrors).length ? null : e.message);
      } else {
        setFormError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${row.guest.firstName}`}
      description={row.household.name}
      footer={
        <>
          <Button look="app" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button look="app" loading={busy} onClick={save}>
            Save changes
          </Button>
        </>
      }
    >
      <form
        className={styles.formGrid}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <TextField label="First name" value={form.firstName} onChange={set('firstName')} error={errors.firstName} disabled={!canGuest} />
        <TextField label="Last name" value={form.lastName} onChange={set('lastName')} error={errors.lastName} disabled={!canGuest} />
        <TextField label="Email" type="email" optional value={form.email} onChange={set('email')} error={errors.email} disabled={!canGuest} />
        <TextField label="Phone" type="tel" optional value={form.phone} onChange={set('phone')} disabled={!canGuest} />
        <SelectField
          label="Adult or child"
          options={[
            { value: 'adult', label: 'Adult' },
            { value: 'child', label: 'Child' },
          ]}
          value={form.ageGroup}
          disabled={!canGuest}
          onChange={(e) => setForm((f) => ({ ...f, ageGroup: e.target.value as AgeGroup }))}
        />
        <TextField
          label="Dietary notes"
          optional
          value={form.dietaryNotes}
          maxLength={w.rsvp.limits.dietary}
          onChange={set('dietaryNotes')}
          error={errors.dietaryNotes}
          disabled={!canGuest}
        />
        <TextArea label="Private notes" optional className={styles.full} value={form.notes} onChange={set('notes')} limit={500} error={errors.notes} hint="Only visible to your team." disabled={!canGuest} />

        {canGuest && !row.guest.plusOneOf && !row.guest.archived && (
          <>
            <h3 className={styles.full} style={{ fontSize: '1.15rem', marginTop: '0.5rem' }}>
              Household membership
            </h3>
            <SelectField
              label="Assigned household"
              className={styles.full}
              value={targetHouseholdId}
              hint="Move this guest into another invitation group, or split them into their own household."
              options={[
                ...sortedHouseholds.map((h) => ({
                  value: h.id,
                  label: h.id === row.household.id ? `${h.name} (current)` : `${h.name} (${h.salutation})`,
                })),
                { value: SPLIT_HOUSEHOLD_VALUE, label: '+ Split into a new household…' },
              ]}
              onChange={(e) => setTargetHouseholdId(e.target.value)}
            />
            {targetHouseholdId === SPLIT_HOUSEHOLD_VALUE ? (
              <>
                <TextField
                  label="New household name"
                  value={splitName}
                  onChange={(e) => setSplitName(e.target.value)}
                  error={errors.splitName}
                  hint="e.g. “Jordan family”"
                />
                <TextField
                  label="New invitation greeting"
                  optional
                  value={splitSalutation}
                  onChange={(e) => setSplitSalutation(e.target.value)}
                  hint="Leave blank to use this guest’s first name."
                />
              </>
            ) : householdChanged ? (
              <div className={styles.full}>
                <Checkbox
                  label="Make primary contact in the target household"
                  checked={makePrimaryOnMove}
                  onChange={(e) => setMakePrimaryOnMove(e.target.checked)}
                />
              </div>
            ) : null}
          </>
        )}

        {canRsvp && (
          <>
            <h3 className={styles.full} style={{ fontSize: '1.15rem', marginTop: '0.5rem' }}>
              Reply and meal
            </h3>
            <SelectField
              label="RSVP status"
              hint="Use when the guest replied by phone or in person."
              disabled={!!row.guest.plusOneOf}
              options={[
                { value: 'pending', label: 'Pending (awaiting reply)' },
                { value: 'attending', label: 'Attending' },
                { value: 'declined', label: 'Declined' },
              ]}
              value={reply.rsvpStatus}
              onChange={(e) => setReply((r) => ({ ...r, rsvpStatus: e.target.value as GuestRsvpStatus }))}
              error={errors.rsvpStatus}
            />
            {reply.rsvpStatus === 'attending' ? (
              <>
                <SelectField
                  label="Meal"
                  optional
                  placeholder="Not chosen yet"
                  options={mealChoicesFor(w.meals, form.ageGroup, row.mealOptionId)}
                  value={reply.mealOptionId}
                  onChange={(e) => setReply((r) => ({ ...r, mealOptionId: e.target.value }))}
                  error={errors.meal}
                />
                <TextField
                  label="Dietary restrictions"
                  optional
                  className={styles.full}
                  value={reply.dietary}
                  maxLength={w.rsvp.limits.dietary}
                  onChange={(e) => setReply((r) => ({ ...r, dietary: e.target.value }))}
                  error={errors.dietary}
                />
              </>
            ) : (
              <span />
            )}
          </>
        )}
        {formError && (
          <p role="alert" className={styles.full} style={{ color: 'var(--color-danger)' }}>
            {formError}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
