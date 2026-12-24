import type { CSSProperties } from 'react';
import { cx } from '@/utils/cx';
import styles from './media.module.css';

/**
 * Elegant placeholder for assets the couple hasn't supplied yet.
 * Clearly labelled so it is never mistaken for final artwork.
 */
export function ImagePlaceholder({ label, className, fill, initials, style }: { label: string; className?: string; fill?: boolean; initials?: string; style?: CSSProperties }) {
  return (
    <div className={cx(styles.placeholder, fill && styles.fill, className)} role="img" aria-label={`${label} — placeholder, final image to be supplied`} style={style}>
      <svg viewBox="0 0 100 100" className={styles.placeholderArt} aria-hidden="true">
        <path d="M50 88V40M50 60c-10-4-16-12-18-22 10 2 16 10 18 22ZM50 50c8-6 16-8 24-6-4 8-14 10-24 6ZM50 72c-8 0-14-4-18-10 8-2 14 2 18 10Z" fill="none" stroke="currentColor" strokeWidth="1" />
      </svg>
      {initials && <span className={styles.placeholderInitials}>{initials}</span>}
      <span className={styles.placeholderLabel}>{label}</span>
    </div>
  );
}
