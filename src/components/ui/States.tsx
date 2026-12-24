import type { ReactNode } from 'react';
import { errorMessage, isServiceError } from '@/services/errors';
import { cx } from '@/utils/cx';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import styles from './States.module.css';

export function LoadingState({ label = 'Loading…', className, compact }: { label?: string; className?: string; compact?: boolean }) {
  return (
    <div className={cx(styles.state, compact && styles.compact, className)} role="status" aria-live="polite">
      <span className={styles.loader} aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <p className={styles.label}>{label}</p>
    </div>
  );
}

export function Skeleton({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cx(styles.skeleton, className)} aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <span key={i} style={{ width: `${92 - i * 14}%` }} />
      ))}
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  icon?: IconName;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ title, description, icon = 'leaf', action, className }: EmptyStateProps) {
  return (
    <div className={cx(styles.state, className)}>
      <span className={styles.iconWrap} aria-hidden="true">
        <Icon name={icon} size={26} />
      </span>
      <p className={styles.title}>{title}</p>
      {description && <p className={styles.description}>{description}</p>}
      {action && <div className={styles.action}>{action}</div>}
    </div>
  );
}

export function ErrorState({ error, title, onRetry, className, look = 'app' }: { error: unknown; title?: string; onRetry?: () => void; className?: string; look?: 'app' | 'stationery' }) {
  const network = isServiceError(error) && error.code === 'NETWORK';
  return (
    <div className={cx(styles.state, className)} role="alert">
      <span className={cx(styles.iconWrap, styles.iconError)} aria-hidden="true">
        <Icon name={network ? 'globe' : 'alert'} size={26} />
      </span>
      <p className={styles.title}>{title ?? (network ? 'Connection problem' : 'Something went wrong')}</p>
      <p className={styles.description}>{errorMessage(error)}</p>
      {onRetry && (
        <div className={styles.action}>
          <Button variant="secondary" look={look} icon="refresh" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
