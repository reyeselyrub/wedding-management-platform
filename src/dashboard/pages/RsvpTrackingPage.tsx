import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Badge } from '@/components/ui/StatusBadge';
import { EmptyState, LoadingState } from '@/components/ui/States';
import { useWedding } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { dashboardService, guestService, invitationService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { GuestRow, InvitationRow } from '@/types';
import { clock } from '@/utils/clock';
import { formatDateTime, formatLongDate } from '@/utils/format';
import { DataTable, type Column } from '../components/DataTable';
import { HistoryTimeline } from '../components/HistoryTimeline';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { StatCard } from '../components/StatCard';
import { FilterChips, SearchInput } from '../components/Toolbar';
import styles from '../dashboard.module.css';

type Filter = 'all' | 'attending' | 'declined' | 'pending' | 'follow_up';
const FILTERS: Filter[] = ['all', 'attending', 'declined', 'pending', 'follow_up'];

interface HouseholdRsvp {
  row: InvitationRow;
  members: GuestRow[];
  attending: number;
  declined: number;
  state: 'attending' | 'declined' | 'pending';
}

function summarize(row: InvitationRow, guests: GuestRow[]): HouseholdRsvp {
  const members = guests.filter((g) => g.household.id === row.household.id && !g.guest.archived && !g.guest.plusOneOf);
  const attending = row.rsvp ? row.rsvp.responses.filter((r) => r.attending).length + (row.rsvp.plusOne ? 1 : 0) : 0;
  const declined = row.rsvp ? row.rsvp.responses.filter((r) => !r.attending).length : 0;
  return { row, members, attending, declined, state: !row.rsvp ? 'pending' : attending > 0 ? 'attending' : 'declined' };
}

export default function RsvpTrackingPage() {
  const w = useWedding();
  const state = useAsync(async () => {
    const [invitations, guests] = await Promise.all([invitationService.listInvitations(), guestService.listGuestRows()]);
    return invitations.map((inv) => summarize(inv, guests));
  });
  const [params, setParams] = useSearchParams();
  const raw = params.get('filter') as Filter | null;
  const filter: Filter = raw && FILTERS.includes(raw) ? raw : 'all';
  const setFilter = (f: Filter) => setParams(f === 'all' ? {} : { filter: f }, { replace: true });
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<HouseholdRsvp | null>(null);

  const all = state.data ?? [];
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((h) => {
      if (filter === 'follow_up' ? !h.row.needsFollowUp : filter !== 'all' && h.state !== filter) return false;
      return !q || h.row.household.name.toLowerCase().includes(q) || h.members.some((m) => `${m.guest.firstName} ${m.guest.lastName}`.toLowerCase().includes(q));
    });
  }, [all, filter, query]);

  const responded = all.filter((h) => h.row.rsvp).length;
  const guestsAttending = all.reduce((n, h) => n + h.attending, 0);
  const guestsDeclined = all.reduce((n, h) => n + h.declined, 0);
  const deadlinePassed = new Date(w.rsvp.deadline).getTime() < clock.now();

  const columns: Column<HouseholdRsvp>[] = [
    {
      key: 'household',
      header: 'Household',
      rowHeader: true,
      sortValue: (h) => h.row.household.name,
      render: (h) => (
        <span>
          <span className={styles.cellPrimary}>{h.row.household.name}</span>
          <span className={styles.cellSub}>{h.members.map((m) => m.guest.firstName).join(', ')}</span>
        </span>
      ),
    },
    {
      key: 'state',
      header: 'Response',
      sortValue: (h) => h.state,
      render: (h) => (
        <span style={{ display: 'inline-flex', gap: '0.35rem', flexWrap: 'wrap' }}>
          {h.state === 'attending' ? (
            <Badge label={h.declined ? 'Partly attending' : 'Attending'} tone="success" icon="check" />
          ) : h.state === 'declined' ? (
            <Badge label="Declined" tone="danger" icon="close" />
          ) : (
            <Badge label="Awaiting reply" tone="warning" icon="clock" />
          )}
          {h.row.needsFollowUp && <Badge label="Follow up" tone="accent" icon="alert" />}
        </span>
      ),
    },
    { key: 'attending', header: 'Attending', align: 'end', sortValue: (h) => h.attending, render: (h) => `${h.attending} / ${h.row.household.seatsAllocated}` },
    { key: 'plusone', header: 'Plus-one', render: (h) => h.row.rsvp?.plusOne?.fullName ?? <span className={styles.muted}>{h.row.household.plusOneAllowed ? 'None named' : '—'}</span> },
    { key: 'updated', header: 'Last updated', sortValue: (h) => h.row.rsvp?.updatedAt ?? '', render: (h) => (h.row.rsvp ? formatDateTime(h.row.rsvp.updatedAt, w.timeZone) : <span className={styles.muted}>—</span>) },
    { key: 'revisions', header: 'Edits', align: 'end', sortValue: (h) => h.row.rsvp?.revision ?? 0, render: (h) => (h.row.rsvp ? Math.max(0, h.row.rsvp.revision - 1) : '—') },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (h) => (
        <div className={styles.rowActions}>
          <button type="button" className={styles.actionButton} onClick={() => setOpen(h)} aria-label={`Open response details for ${h.row.household.name}`} title="Details & history">
            <Icon name="eye" size={17} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className={styles.page}>
      <PageHeader
        title="RSVP tracking"
        intro={
          <>
            Responses close {formatLongDate(w.rsvp.deadline, w.timeZone)}
            {deadlinePassed ? ' (deadline passed)' : ''}. Guests can edit their reply until then.
          </>
        }
      />
      <AsyncBoundary state={state} reload={state.reload} label="Loading responses…">
        {() => (
          <>
            <div className={styles.statGrid}>
              <StatCard label="Households replied" value={`${responded} / ${all.length}`} icon="envelope" />
              <StatCard label="Guests attending" value={guestsAttending} icon="check" />
              <StatCard label="Guests declined" value={guestsDeclined} icon="close" />
              <StatCard label="Awaiting reply" value={all.length - responded} icon="clock" />
            </div>
            <section className={styles.card} aria-label="Response rate">
              <ProgressBar value={responded} max={all.length || 1} label={`Response rate · ${responded} of ${all.length} households`} />
            </section>
            <FilterChips
              label="Filter responses"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All', count: all.length },
                { value: 'attending', label: 'Attending', count: all.filter((h) => h.state === 'attending').length },
                { value: 'declined', label: 'Declined', count: all.filter((h) => h.state === 'declined').length },
                { value: 'pending', label: 'Pending', count: all.filter((h) => h.state === 'pending').length },
                { value: 'follow_up', label: 'Needs follow-up', count: all.filter((h) => h.row.needsFollowUp).length },
              ]}
            />
            <div className={styles.toolbar}>
              <SearchInput value={query} onChange={setQuery} label="Search responses" placeholder="Search household or guest…" />
            </div>
            <DataTable
              caption="RSVP responses by household"
              rows={rows}
              columns={columns}
              getRowId={(h) => h.row.invitation.id}
              initialSort={{ key: 'updated', dir: 'desc' }}
              empty={<EmptyState icon="check" title="No responses match" description="Try another filter." />}
            />
            {filter === 'follow_up' && (
              <p className={styles.muted}>
                “Needs follow-up” means the invitation was sent more than two weeks ago with no reply, or its delivery failed.
              </p>
            )}
          </>
        )}
      </AsyncBoundary>
      {open && <ResponseDrawer item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ResponseDrawer({ item, onClose }: { item: HouseholdRsvp; onClose: () => void }) {
  const w = useWedding();
  const history = useAsync(() => dashboardService.getHistory(item.row.household.id), [item.row.household.id]);
  const meal = (id?: string) => w.meals.find((m) => m.id === id)?.label;
  const rsvp = item.row.rsvp;
  return (
    <Dialog
      open
      onClose={onClose}
      title={item.row.household.name}
      description={
        rsvp
          ? `Revision ${rsvp.revision}${rsvp.source === 'team' ? ' · Recorded by team' : ' · Submitted by guest'}`
          : 'No response yet'
      }
      variant="drawer"
    >
      <div style={{ display: 'grid', gap: '1.25rem', fontFamily: 'var(--font-ui)', fontSize: '0.9rem' }}>
        {rsvp ? (
          <>
            <ul className={styles.list}>
              {item.members.map((m) => {
                const r = rsvp.responses.find((x) => x.guestId === m.guest.id);
                return (
                  <li key={m.guest.id} className={styles.listItem}>
                    <span>
                      <span className={styles.cellPrimary}>
                        {m.guest.firstName} {m.guest.lastName}
                      </span>
                      <span className={styles.cellSub}>
                        {r ? (r.attending ? meal(r.mealOptionId) ?? 'No meal chosen' : 'Not attending') : 'No answer'}
                        {r?.dietaryRestrictions ? ` · ${r.dietaryRestrictions}` : ''}
                      </span>
                    </span>
                    {r?.attending ? <Badge label="Yes" tone="success" icon="check" /> : <Badge label="No" tone="danger" icon="close" />}
                  </li>
                );
              })}
              {rsvp.plusOne && (
                <li className={styles.listItem}>
                  <span>
                    <span className={styles.cellPrimary}>{rsvp.plusOne.fullName}</span>
                    <span className={styles.cellSub}>
                      Plus-one · {meal(rsvp.plusOne.mealOptionId) ?? 'No meal chosen'}
                      {rsvp.plusOne.dietaryRestrictions ? ` · ${rsvp.plusOne.dietaryRestrictions}` : ''}
                    </span>
                  </span>
                  <Badge label="Yes" tone="success" icon="check" />
                </li>
              )}
            </ul>
            <dl className={styles.kv}>
              <dt>Song</dt>
              <dd>{rsvp.song ? `${rsvp.song.title} — ${rsvp.song.artist}` : '—'}</dd>
              <dt>Message</dt>
              <dd>{rsvp.message || '—'}</dd>
              <dt>First submitted</dt>
              <dd>{formatDateTime(rsvp.submittedAt, w.timeZone)}</dd>
              <dt>Last updated</dt>
              <dd>{formatDateTime(rsvp.updatedAt, w.timeZone)}</dd>
            </dl>
          </>
        ) : (
          <p className={styles.muted}>This household hasn’t replied yet.</p>
        )}
        <div>
          <h3 style={{ fontSize: '1.2rem', marginBottom: '0.75rem' }}>History</h3>
          {history.status === 'success' ? <HistoryTimeline events={history.data} /> : history.status === 'error' ? <p role="alert">{errorMessage(history.error)}</p> : <LoadingState compact />}
        </div>
      </div>
    </Dialog>
  );
}
