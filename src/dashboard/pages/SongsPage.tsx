import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Badge } from '@/components/ui/StatusBadge';
import { EmptyState } from '@/components/ui/States';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { groupSongs, normalizeSongText as norm, type SongGroup } from '@/domain/songs';
import { dashboardService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { SongModerationStatus, SongRequest } from '@/types';
import { toCsv } from '@/utils/csv';
import { downloadText } from '@/utils/download';
import { formatShortDate } from '@/utils/format';
import { PermissionNotice } from '../components/Can';
import { DataTable, type Column } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { FilterChips, SearchInput } from '../components/Toolbar';
import styles from '../dashboard.module.css';

type SongFilter = 'all' | 'approved' | 'pending' | 'rejected' | 'archived';

export default function SongsPage() {
  const w = useWedding();
  const { can } = useAuth();
  const toast = useToast();
  const canModerate = can('rsvps.manage');
  const canDelete = can('guests.manage');

  const state = useAsync(() => dashboardService.listSongRequests({ includeArchived: true }));
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SongFilter>('all');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<SongGroup | null>(null);

  const allSongs = state.data ?? [];
  const activeSongs = useMemo(() => allSongs.filter((s) => !s.archivedAt), [allSongs]);
  const archivedSongs = useMemo(() => allSongs.filter((s) => Boolean(s.archivedAt)), [allSongs]);

  const filteredSongs = useMemo(() => {
    if (filter === 'archived') return archivedSongs;
    if (filter === 'all') return activeSongs;
    return activeSongs.filter((s) => (s.moderationStatus ?? 'pending') === filter);
  }, [activeSongs, archivedSongs, filter]);

  const allActiveGroups = useMemo(() => groupSongs(activeSongs), [activeSongs]);
  const approvedPlaylistGroups = useMemo(
    () => allActiveGroups.filter((g) => g.approvedVotes > 0),
    [allActiveGroups],
  );
  const groups = useMemo(() => groupSongs(filteredSongs), [filteredSongs]);

  const rows = useMemo(() => {
    const q = norm(query);
    return q ? groups.filter((g) => norm(`${g.title} ${g.artist} ${g.requestedBy.join(' ')}`).includes(q)) : groups;
  }, [groups, query]);

  const exportCsv = () => {
    if (filter === 'approved') {
      downloadText(
        toCsv(
          ['Title', 'Artist', 'Approved votes'],
          approvedPlaylistGroups.map((g) => [g.title, g.artist, g.approvedVotes]),
        ),
        'approved-playlist.csv',
        'text/csv',
      );
      toast('Approved DJ playlist exported');
      return;
    }
    downloadText(
      toCsv(
        ['Title', 'Artist', 'Votes', 'Requested by'],
        allActiveGroups.map((g) => [g.title, g.artist, g.votes, g.requestedBy.join('; ')]),
      ),
      'song-requests.csv',
      'text/csv',
    );
    toast('Song requests exported');
  };

  const applyModeration = async (group: SongGroup, input: { moderationStatus?: SongModerationStatus; archived?: boolean }, successMsg: string) => {
    if (!dashboardService.moderateSongRequest) return;
    setBusyKey(group.key);
    try {
      for (const req of group.requests) {
        await dashboardService.moderateSongRequest(req.id, {
          ...input,
          ...(req.version !== undefined ? { expectedVersion: req.version } : {}),
        });
      }
      toast(successMsg);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const confirmDeleteGroup = async () => {
    if (!deletingGroup || !dashboardService.deleteSongRequest) return;
    const target = deletingGroup;
    setBusyKey(target.key);
    try {
      for (const req of target.requests) {
        await dashboardService.deleteSongRequest(req.id, { expectedVersion: req.version });
      }
      toast(`Deleted "${target.title}"`);
      setDeletingGroup(null);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const groupStatusBadge = (g: SongGroup) => {
    if (filter === 'archived') return <Badge tone="neutral" label="Archived" />;
    if (g.approvedVotes > 0) return <Badge tone="success" icon="check" label="Approved" />;
    if (g.rejectedVotes === g.votes) return <Badge tone="danger" icon="close" label="Declined" />;
    return <Badge tone="warning" icon="clock" label="Suggestion" />;
  };

  const columns: Column<SongGroup>[] = [
    {
      key: 'title',
      header: 'Song',
      rowHeader: true,
      sortValue: (g) => g.title,
      render: (g) => (
        <span>
          <span className={styles.cellPrimary}>{g.title}</span>
          <span className={styles.cellSub}>{g.artist || 'Artist not specified'}</span>
        </span>
      ),
    },
    { key: 'votes', header: 'Votes', align: 'end', sortValue: (g) => g.votes, render: (g) => <strong>{g.votes}</strong> },
    { key: 'status', header: 'Status', render: (g) => groupStatusBadge(g) },
    { key: 'by', header: 'Requested by', className: styles.wrap, render: (g) => g.requestedBy.join(', ') },
    { key: 'latest', header: 'Latest request', sortValue: (g) => g.latest, render: (g) => formatShortDate(g.latest, w.timeZone) },
  ];

  if (canModerate && dashboardService.moderateSongRequest) {
    columns.push({
      key: 'actions',
      header: 'Actions',
      render: (g) => {
        const disabled = busyKey === g.key;
        const isArchived = filter === 'archived';
        const isApproved = g.approvedVotes === g.votes && g.votes > 0;
        const isRejected = g.rejectedVotes === g.votes && g.votes > 0;
        return (
          <div className={styles.rowActions}>
            {!isArchived && !isApproved && (
              <Button
                look="app"
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={() => void applyModeration(g, { moderationStatus: 'approved' }, `Approved "${g.title}" for playlist`)}
              >
                Approve
              </Button>
            )}
            {!isArchived && !isRejected && (
              <Button
                look="app"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => void applyModeration(g, { moderationStatus: 'rejected' }, `Declined "${g.title}"`)}
              >
                Decline
              </Button>
            )}
            <Button
              look="app"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() =>
                void applyModeration(
                  g,
                  { archived: !isArchived },
                  isArchived ? `Restored "${g.title}"` : `Archived "${g.title}"`,
                )
              }
            >
              {isArchived ? 'Restore' : 'Archive'}
            </Button>
            {canDelete && dashboardService.deleteSongRequest && (
              <Button
                look="app"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => setDeletingGroup(g)}
              >
                Delete
              </Button>
            )}
          </div>
        );
      },
    });
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Song requests"
        intro="Collected from RSVPs. Repeated requests are grouped as votes. Approve suggestions to build your DJ playlist — guest suggestions are not automatically scheduled."
        actions={
          can('data.export') && (
            <Button
              look="app"
              variant="secondary"
              icon="download"
              onClick={exportCsv}
              disabled={filter === 'approved' ? !approvedPlaylistGroups.length : !allActiveGroups.length}
            >
              {filter === 'approved' ? 'Export DJ playlist' : 'Export CSV'}
            </Button>
          )
        }
      />
      {!canModerate && <PermissionNotice permission="rsvps.manage" />}
      <AsyncBoundary state={state} reload={state.reload} label="Loading song requests…">
        {() => (
          <>
            <FilterChips<SongFilter>
              label="Filter song requests"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All active', count: activeSongs.length },
                { value: 'approved', label: 'Approved playlist', count: activeSongs.filter((s: SongRequest) => s.moderationStatus === 'approved').length },
                { value: 'pending', label: 'Suggestions', count: activeSongs.filter((s: SongRequest) => (s.moderationStatus ?? 'pending') === 'pending').length },
                { value: 'rejected', label: 'Declined', count: activeSongs.filter((s: SongRequest) => s.moderationStatus === 'rejected').length },
                { value: 'archived', label: 'Archived', count: archivedSongs.length },
              ]}
            />
            <div className={styles.toolbar}>
              <SearchInput value={query} onChange={setQuery} label="Search songs" placeholder="Search title, artist or guest…" />
              <span className={styles.muted}>
                {activeSongs.length} requests · {allActiveGroups.length} unique songs · {approvedPlaylistGroups.length} approved
              </span>
            </div>
            <DataTable
              caption="Song requests"
              rows={rows}
              getRowId={(g) => g.key}
              initialSort={{ key: 'votes', dir: 'desc' }}
              empty={
                <EmptyState
                  icon="music"
                  title={allSongs.length ? 'No songs match' : 'No requests yet'}
                  description={allSongs.length ? 'Try another filter or search.' : 'Guests can suggest a song when they RSVP.'}
                />
              }
              columns={columns}
            />
          </>
        )}
      </AsyncBoundary>

      <ConfirmDialog
        open={Boolean(deletingGroup)}
        title={`Delete "${deletingGroup?.title ?? 'song request'}"?`}
        confirmLabel="Delete permanently"
        onClose={() => setDeletingGroup(null)}
        onConfirm={() => void confirmDeleteGroup()}
      >
        This permanently deletes {deletingGroup?.votes ?? 1} song request record{(deletingGroup?.votes ?? 1) === 1 ? '' : 's'}. Guest records and RSVPs are not affected.
      </ConfirmDialog>
    </div>
  );
}
