import { useWedding } from '@/context/WeddingContext';
import type { AuditEvent } from '@/types';
import { formatDateTime } from '@/utils/format';
import styles from '../dashboard.module.css';

/** Renders append-only audit events (Phase 2: served from the immutable audit log). */
export function HistoryTimeline({ events }: { events: AuditEvent[] }) {
  const w = useWedding();
  if (!events.length) return <p className={styles.muted}>No activity recorded yet.</p>;
  return (
    <ol className={styles.history}>
      {events.map((e) => (
        <li key={e.id} className={styles.historyItem}>
          <time className={styles.historyDate} dateTime={e.at}>
            {formatDateTime(e.at, w.timeZone)}
          </time>
          <p>{e.summary}</p>
          <p className={styles.historyMeta}>
            by {e.actor.name} · {e.actor.kind === 'guest' ? 'guest' : e.actor.kind === 'user' ? 'team member' : 'system'}
          </p>
        </li>
      ))}
    </ol>
  );
}
