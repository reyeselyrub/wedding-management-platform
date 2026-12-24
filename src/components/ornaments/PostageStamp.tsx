import type { ReactNode } from 'react';
import { cx } from '@/utils/cx';
import styles from './ornaments.module.css';

interface PostageStampProps {
  children: ReactNode;
  value?: string;
  className?: string;
  tone?: 'wine' | 'sage' | 'rose';
  tilt?: number;
}

/** Perforated postage stamp, used as a section label or story date. */
export function PostageStamp({ children, value, className, tone = 'wine', tilt = -3 }: PostageStampProps) {
  return (
    <span className={cx(styles.stamp, className)} data-tone={tone} style={{ ['--tilt' as string]: `${tilt}deg` }}>
      <span className={styles.stampInner}>
        {value && <span className={styles.stampValue}>{value}</span>}
        <span className={styles.stampLabel}>{children}</span>
      </span>
    </span>
  );
}
