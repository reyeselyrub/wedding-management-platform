import { Link } from 'react-router-dom';
import { Icon } from '@/components/ui/Icon';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Badge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';
import { useWedding } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { useNow } from '@/hooks/useNow';
import { dashboardService } from '@/services';
import { formatRelative, formatShortDate, pluralize } from '@/utils/format';
import { HistoryTimeline } from '../components/HistoryTimeline';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { StatCard } from '../components/StatCard';
import styles from '../dashboard.module.css';
import local from './OverviewPage.module.css';

export default function OverviewPage() {
  const { session } = useAuth();
  const w = useWedding();
  const now = useNow(60_000);
  const state = useAsync(() => dashboardService.getOverview());
  const firstName = session?.user.name.split(' ')[0];

  return (
    <div className={styles.page}>
      <PageHeader title={`Good to see you, ${firstName}`} intro="Here’s where your guest list stands today. Every number is calculated from live RSVP data." />
      <AsyncBoundary state={state} reload={state.reload} label="Gathering your numbers…">
        {({ stats, tasks, recentResponses, activity, analytics }) => {
          const total = stats.attending + stats.declined + stats.pending || 1;
          return (
            <>
              <section aria-label="Summary" className={styles.statGrid}>
                <StatCard label="Invited" value={stats.invited} hint={`${stats.householdsInvited} households`} icon="users" />
                <StatCard label="Confirmed" value={stats.confirmedHouseholds} hint="households attending" icon="check" />
                <StatCard label="Attending" value={stats.attending} hint="guests incl. plus-ones" icon="heart" />
                <StatCard label="Declined" value={stats.declined} icon="close" />
                <StatCard label="Pending" value={stats.pending} hint="awaiting reply" icon="clock" />
                <StatCard label="Plus-ones" value={stats.plusOnes} icon="plus" />
                <StatCard label="Meals selected" value={stats.mealsSelected} hint={`of ${stats.attending} attending`} icon="utensils" />
                <StatCard label="Dietary notes" value={stats.dietaryRestrictions} icon="leaf" />
              </section>

              <div className={styles.grid2}>
                <section className={styles.card} aria-labelledby="progress-title">
                  <div className={styles.cardHeader}>
                    <h2 id="progress-title" className={styles.cardTitle}>
                      RSVP progress
                    </h2>
                    <Link to="/dashboard/rsvps" className={styles.cardLink}>
                      Track RSVPs →
                    </Link>
                  </div>
                  <ProgressBar value={stats.householdsResponded} max={stats.householdsInvited || 1} label={`${stats.householdsResponded} of ${stats.householdsInvited} households have replied`} />
                  <div className={local.breakdown} aria-hidden="true">
                    <span style={{ flexGrow: stats.attending / total }} className={local.attending} />
                    <span style={{ flexGrow: stats.declined / total }} className={local.declined} />
                    <span style={{ flexGrow: stats.pending / total }} className={local.pending} />
                  </div>
                  <ul className={local.legend} role="list">
                    <li>
                      <span className={local.swatch} data-k="attending" /> Attending <strong>{stats.attending}</strong>
                    </li>
                    <li>
                      <span className={local.swatch} data-k="declined" /> Declined <strong>{stats.declined}</strong>
                    </li>
                    <li>
                      <span className={local.swatch} data-k="pending" /> Pending <strong>{stats.pending}</strong>
                    </li>
                  </ul>

                  <h3 className={local.subhead}>Recent responses</h3>
                  {recentResponses.length === 0 ? (
                    <p className={styles.muted}>No responses recorded yet.</p>
                  ) : (
                    <ul className={styles.list}>
                      {recentResponses.map((r) => (
                        <li key={r.householdId} className={styles.listItem}>
                          <span>
                            <span className={styles.cellPrimary}>{r.householdName}</span>
                            <span className={styles.cellSub}>{formatRelative(r.at, now)}</span>
                          </span>
                          {r.attending > 0 ? (
                            <Badge tone="success" icon="check" label={`${r.attending} attending${r.declined ? `, ${r.declined} declined` : ''}`} />
                          ) : (
                            <Badge tone="danger" icon="close" label="Declined" />
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className={styles.card} aria-labelledby="tasks-title">
                  <div className={styles.cardHeader}>
                    <h2 id="tasks-title" className={styles.cardTitle}>
                      Up next
                    </h2>
                    <span className={styles.muted}>{pluralize(tasks.length, 'item')}</span>
                  </div>
                  <ul className={styles.list}>
                    {tasks.map((t) => (
                      <li key={t.id} className={local.task} data-tone={t.tone}>
                        <Icon name={t.tone === 'urgent' ? 'alert' : t.tone === 'soon' ? 'clock' : 'info'} size={18} />
                        <span>
                          <Link to={t.href} className={local.taskTitle}>
                            {t.title}
                          </Link>
                          <span className={styles.cellSub}>{t.detail}</span>
                        </span>
                        {t.due && <span className={local.due}>{formatShortDate(t.due, w.timeZone)}</span>}
                      </li>
                    ))}
                  </ul>
                </section>
              </div>

              {analytics && (
                <section className={styles.card} aria-labelledby="planning-progress-title">
                  <div className={styles.cardHeader}>
                    <h2 id="planning-progress-title" className={styles.cardTitle}>
                      Planning progress
                    </h2>
                    <span className={styles.muted}>
                      {analytics.songsAndMessages.approvedPlaylistCount} approved DJ{' '}
                      {analytics.songsAndMessages.approvedPlaylistCount === 1 ? 'track' : 'tracks'}
                      {analytics.songsAndMessages.privateMessagesAuthorized && analytics.songsAndMessages.unreadMessageCount !== null
                        ? ` · ${analytics.songsAndMessages.unreadMessageCount} unread ${analytics.songsAndMessages.unreadMessageCount === 1 ? 'message' : 'messages'}`
                        : ''}
                    </span>
                  </div>
                  <div className={styles.grid2}>
                    <ProgressBar
                      value={analytics.invitations.generated}
                      max={analytics.invitations.eligibleHouseholds || 1}
                      label={`Invitations prepared · ${analytics.invitations.generated} of ${analytics.invitations.eligibleHouseholds} households (${analytics.progress.invitationsPreparedPct}%)`}
                    />
                    <ProgressBar
                      value={analytics.meals.selected}
                      max={analytics.meals.confirmedAttendees || 1}
                      label={`Meal selections · ${analytics.meals.selected} of ${analytics.meals.confirmedAttendees} attending (${analytics.progress.mealsSelectedPct}%)`}
                    />
                    <ProgressBar
                      value={analytics.seating.seatedAttendees}
                      max={analytics.seating.confirmedAttendees || 1}
                      label={`Seating assigned · ${analytics.seating.seatedAttendees} of ${analytics.seating.confirmedAttendees} attending across ${pluralize(analytics.seating.tableCount, 'table')} (${analytics.progress.seatingAssignedPct}%)`}
                    />
                    <ProgressBar
                      value={analytics.seating.occupiedSeats}
                      max={analytics.seating.totalCapacity || 1}
                      label={`Table capacity used · ${analytics.seating.occupiedSeats} of ${analytics.seating.totalCapacity} seats (${analytics.seating.remainingSeats} open)`}
                    />
                  </div>
                </section>
              )}

              <section className={styles.card} aria-labelledby="activity-title">
                <div className={styles.cardHeader}>
                  <h2 id="activity-title" className={styles.cardTitle}>
                    Guest activity
                  </h2>
                </div>
                <HistoryTimeline events={activity} />
              </section>
            </>
          );
        }}
      </AsyncBoundary>
    </div>
  );
}
