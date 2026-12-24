import { Icon, type IconName } from '@/components/ui/Icon';
import styles from '../dashboard.module.css';

export function StatCard({ label, value, hint, icon }: { label: string; value: number | string; hint?: string; icon?: IconName }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>
        {icon && <Icon name={icon} size={15} />}
        {label}
      </span>
      <span className={styles.statValue}>{value}</span>
      {hint && <span className={styles.statHint}>{hint}</span>}
    </div>
  );
}
