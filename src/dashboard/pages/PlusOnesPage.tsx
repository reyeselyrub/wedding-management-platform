import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/StatusBadge';
import { EmptyState } from '@/components/ui/States';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useAsync } from '@/hooks/useAsync';
import { guestService, invitationService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { GuestRow, InvitationRow } from '@/types';
import { PermissionNotice } from '../components/Can';
import { DataTable, type Column } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { StatCard } from '../components/StatCard';
import { FilterChips } from '../components/Toolbar';
import styles from '../dashboard.module.css';

interface PlusOneRow {
  inv: InvitationRow;
  host: string;
  plusOne?: GuestRow;
}

type Filter = 'all' | 'allowed' | 'named' | 'not_allowed';

export default function PlusOnesPage() {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('allowed');
  const state = useAsync(async () => {
    const [invitations, guests] = await Promise.all([invitationService.listInvitations(), guestService.listGuestRows()]);
    return invitations.map<PlusOneRow>((inv) => ({
      inv,
      host: `${inv.primaryGuest.firstName} ${inv.primaryGuest.lastName}`,
      plusOne: guests.find((g) => g.household.id === inv.household.id && g.guest.plusOneOf && !g.guest.archived),
    }));
  });

  const all = state.data ?? [];
  const named = (r: PlusOneRow) => !!(r.inv.rsvp?.plusOne || r.plusOne);
  const rows = useMemo(
    () =>
      all.filter((r) =>
        filter === 'allowed' ? r.inv.household.plusOneAllowed : filter === 'named' ? named(r) : filter === 'not_allowed' ? !r.inv.household.plusOneAllowed : true,
      ),
    [all, filter],
  );

  const toggle = async (r: PlusOneRow, allowed: boolean) => {
    setBusy(r.inv.household.id);
    try {
      await guestService.setPlusOneAllowed(r.inv.household.id, allowed);
      toast(allowed ? `${r.inv.household.name} may now bring a plus-one` : `Plus-one removed from ${r.inv.household.name}`);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const columns: Column<PlusOneRow>[] = [
    {
      key: 'household',
      header: 'Household',
      rowHeader: true,
      sortValue: (r) => r.inv.household.name,
      render: (r) => (
        <span>
          <span className={styles.cellPrimary}>{r.inv.household.name}</span>
          <span className={styles.cellSub}>Host: {r.host}</span>
        </span>
      ),
    },
    {
      key: 'allowed',
      header: 'Plus-one allowed',
      sortValue: (r) => (r.inv.household.plusOneAllowed ? 0 : 1),
      render: (r) => (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.85rem' }}>
          <input
            type="checkbox"
            role="switch"
            checked={r.inv.household.plusOneAllowed}
            aria-checked={r.inv.household.plusOneAllowed}
            disabled={!can('guests.manage') || busy === r.inv.household.id}
            onChange={(e) => void toggle(r, e.target.checked)}
            style={{ accentColor: 'var(--wine)', width: '1.05rem', height: '1.05rem' }}
          />
          {busy === r.inv.household.id ? 'Saving…' : r.inv.household.plusOneAllowed ? 'Allowed' : 'Not allowed'}
          <span className="visually-hidden"> for {r.inv.household.name}</span>
        </label>
      ),
    },
    {
      key: 'name',
      header: 'Plus-one name',
      sortValue: (r) => r.inv.rsvp?.plusOne?.fullName ?? '~',
      render: (r) =>
        r.inv.rsvp?.plusOne?.fullName ?? (r.plusOne ? `${r.plusOne.guest.firstName} ${r.plusOne.guest.lastName}` : <span className={styles.muted}>{r.inv.household.plusOneAllowed ? 'Not named yet' : '—'}</span>),
    },
    {
      key: 'rsvp',
      header: 'RSVP',
      render: (r) =>
        !r.inv.household.plusOneAllowed ? (
          <span className={styles.muted}>—</span>
        ) : r.inv.rsvp?.plusOne ? (
          <Badge label="Bringing" tone="success" icon="check" />
        ) : r.inv.rsvp ? (
          <Badge label="Not bringing" tone="neutral" icon="minus" />
        ) : (
          <Badge label="Pending" tone="warning" icon="clock" />
        ),
    },
    { key: 'meal', header: 'Meal', render: (r) => r.plusOne?.mealLabel ?? <span className={styles.muted}>—</span> },
    { key: 'dietary', header: 'Dietary', className: styles.wrap, render: (r) => r.inv.rsvp?.plusOne?.dietaryRestrictions || <span className={styles.muted}>—</span> },
    { key: 'table', header: 'Table', render: (r) => r.plusOne?.tableName ?? <span className={styles.muted}>{r.inv.rsvp?.plusOne ? 'Unassigned' : '—'}</span> },
  ];

  return (
    <div className={styles.page}>
      <PageHeader title="Plus-ones" intro="Decide which households may bring a guest, and see who has been named." />
      {!can('guests.manage') && <PermissionNotice permission="guests.manage" />}
      <AsyncBoundary state={state} reload={state.reload} label="Loading plus-ones…">
        {() => (
          <>
            <div className={styles.statGrid}>
              <StatCard label="Plus-ones offered" value={all.filter((r) => r.inv.household.plusOneAllowed).length} icon="plus" />
              <StatCard label="Named & attending" value={all.filter((r) => r.inv.rsvp?.plusOne).length} icon="check" />
              <StatCard label="Awaiting a name" value={all.filter((r) => r.inv.household.plusOneAllowed && !r.inv.rsvp).length} icon="clock" />
            </div>
            <FilterChips
              label="Filter households"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'allowed', label: 'Plus-one allowed', count: all.filter((r) => r.inv.household.plusOneAllowed).length },
                { value: 'named', label: 'Named', count: all.filter(named).length },
                { value: 'not_allowed', label: 'Not allowed', count: all.filter((r) => !r.inv.household.plusOneAllowed).length },
                { value: 'all', label: 'All', count: all.length },
              ]}
            />
            <DataTable
              caption="Plus-ones by household"
              rows={rows}
              columns={columns}
              getRowId={(r) => r.inv.household.id}
              initialSort={{ key: 'household', dir: 'asc' }}
              empty={<EmptyState icon="plus" title="Nothing here" description="No households match this filter." />}
            />
            <p className={styles.muted}>
              Removing a plus-one that a guest has already confirmed is blocked. Ask the guest to update their RSVP first, so nobody is uninvited by surprise.
            </p>
          </>
        )}
      </AsyncBoundary>
    </div>
  );
}
