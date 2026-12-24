import { cx } from '@/utils/cx';
import { ApprovedArt } from './ApprovedArt';
import styles from './ornaments.module.css';

/** Section separator: the approved tulip-leaf divider. (`tone` is kept for API compatibility.) */
export function Divider({ className, tone = 'gold' }: { className?: string; tone?: 'gold' | 'wine' | 'sage' }) {
  return (
    <div className={cx(styles.divider, className)} data-tone={tone} role="separator" aria-hidden="true">
      <ApprovedArt name="tulipFoliageDivider" className={styles.tulipDivider} />
    </div>
  );
}
