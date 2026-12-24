import { useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/States';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { dashboardService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { GuestMessage } from '@/types';
import { formatLongDate } from '@/utils/format';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { FilterChips, FilterSelect, SearchInput } from '../components/Toolbar';
import styles from '../dashboard.module.css';
import s from './MessagesPage.module.css';

type MessageFilter = 'all' | 'unread' | 'read' | 'archived';

export default function MessagesPage() {
  const w = useWedding();
  const { can } = useAuth();
  const toast = useToast();
  const canManage = can('guests.manage');

  const state = useAsync(() => dashboardService.listMessages({ includeArchived: true }));
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState<'newest' | 'oldest'>('newest');
  const [filter, setFilter] = useState<MessageFilter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<GuestMessage | null>(null);

  const allMessages = state.data ?? [];
  const activeMessages = useMemo(() => allMessages.filter((m) => !m.archivedAt), [allMessages]);
  const archivedMessages = useMemo(() => allMessages.filter((m) => Boolean(m.archivedAt)), [allMessages]);
  const unreadCount = useMemo(() => activeMessages.filter((m) => !m.readAt).length, [activeMessages]);
  const readCount = activeMessages.length - unreadCount;

  const rows = useMemo(() => {
    const base =
      filter === 'archived'
        ? archivedMessages
        : filter === 'unread'
          ? activeMessages.filter((m) => !m.readAt)
          : filter === 'read'
            ? activeMessages.filter((m) => Boolean(m.readAt))
            : activeMessages;
    const q = query.trim().toLowerCase();
    const list = base.filter((m) => !q || m.body.toLowerCase().includes(q) || m.authorName.toLowerCase().includes(q));
    return [...list].sort((a, b) =>
      order === 'newest' ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt),
    );
  }, [activeMessages, archivedMessages, filter, query, order]);

  const updateState = async (msg: GuestMessage, input: { read?: boolean; archived?: boolean }, successText: string) => {
    if (!dashboardService.updateMessageState) return;
    setBusyId(msg.id);
    try {
      await dashboardService.updateMessageState(msg.id, {
        ...input,
        ...(msg.version !== undefined ? { expectedVersion: msg.version } : {}),
      });
      toast(successText);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting || !dashboardService.deleteMessage) return;
    const target = deleting;
    setBusyId(target.id);
    try {
      await dashboardService.deleteMessage(target.id, { expectedVersion: target.version });
      toast('Message permanently deleted');
      setDeleting(null);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="Guest messages"
        intro="Private notes your guests left with their RSVP. Visible only to the couple and wedding planner; read status is shared across your planning team."
      />
      <FilterChips<MessageFilter>
        label="Filter messages"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: 'All active', count: activeMessages.length },
          { value: 'unread', label: 'Unread', count: unreadCount },
          { value: 'read', label: 'Read', count: readCount },
          { value: 'archived', label: 'Archived', count: archivedMessages.length },
        ]}
      />
      <div className={styles.toolbar}>
        <SearchInput value={query} onChange={setQuery} label="Search messages" placeholder="Search messages or names…" />
        <FilterSelect
          label="Order"
          value={order}
          onChange={setOrder}
          options={[
            { value: 'newest', label: 'Newest first' },
            { value: 'oldest', label: 'Oldest first' },
          ]}
        />
      </div>
      <AsyncBoundary state={state} reload={state.reload} label="Loading messages…">
        {() =>
          rows.length ? (
            <>
              <p className={styles.muted} aria-live="polite">
                {rows.length} of {activeMessages.length} active messages · {unreadCount} unread
              </p>
              <ul className={s.wall}>
                {rows.map((m) => {
                  const isRead = Boolean(m.readAt);
                  const isArchived = Boolean(m.archivedAt);
                  const disabled = busyId === m.id;
                  return (
                    <li
                      key={m.id}
                      className={s.note}
                      data-unread={(!isRead && !isArchived) || undefined}
                      data-archived={isArchived || undefined}
                    >
                      <blockquote className={s.body}>{m.body}</blockquote>
                      <p className={s.meta}>
                        <span className={s.author}>
                          {m.authorName}
                          {!isRead && !isArchived && <span className={s.unreadPill}> · Unread</span>}
                        </span>
                        <time dateTime={m.createdAt}>{formatLongDate(m.createdAt, w.timeZone)}</time>
                      </p>
                      {canManage && dashboardService.updateMessageState && (
                        <div className={s.noteActions}>
                          {!isArchived && (
                            <button
                              type="button"
                              className={s.noteBtn}
                              disabled={disabled}
                              onClick={() =>
                                void updateState(m, { read: !isRead }, isRead ? 'Marked unread' : 'Marked as read')
                              }
                            >
                              {isRead ? 'Mark unread' : 'Mark read'}
                            </button>
                          )}
                          <button
                            type="button"
                            className={s.noteBtn}
                            disabled={disabled}
                            onClick={() =>
                              void updateState(
                                m,
                                { archived: !isArchived },
                                isArchived ? 'Message restored' : 'Message archived',
                              )
                            }
                          >
                            {isArchived ? 'Restore' : 'Archive'}
                          </button>
                          {dashboardService.deleteMessage && (
                            <button
                              type="button"
                              className={`${s.noteBtn} ${s.noteBtnDanger}`}
                              disabled={disabled}
                              onClick={() => setDeleting(m)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <EmptyState
              icon="message"
              title={allMessages.length ? 'No messages match' : 'No messages yet'}
              description={allMessages.length ? 'Try a different filter or search.' : 'Messages appear here when guests RSVP.'}
            />
          )
        }
      </AsyncBoundary>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete this guest message?"
        confirmLabel="Delete permanently"
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      >
        This permanently removes the note from {deleting?.authorName ?? 'this household'}. The household, guests, and RSVP are not affected.
      </ConfirmDialog>
    </div>
  );
}
