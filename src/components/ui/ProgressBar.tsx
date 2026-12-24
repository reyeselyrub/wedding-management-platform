import styles from './ProgressBar.module.css';

/** Accessible progress meter with a visible text value. */
export function ProgressBar({ value, max = 1, label, showValue = true }: { value: number; max?: number; label: string; showValue?: boolean }) {
  const pct = max ? Math.round((value / max) * 100) : 0;
  return (
    <div className={styles.wrap}>
      <div className={styles.top}>
        <span className={styles.label}>{label}</span>
        {showValue && <span className={styles.value}>{pct}%</span>}
      </div>
      <div className={styles.track} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span className={styles.fill} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  );
}
