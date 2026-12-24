import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { HandDrawnHeart } from '@/components/ornaments/LineArt';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import { useNow } from '@/hooks/useNow';
import { computeCountdown } from '@/utils/countdown';
import { formatLongDate } from '@/utils/format';
import styles from './Countdown.module.css';

const UNITS = [
  { key: 'days', label: 'Days' },
  { key: 'hours', label: 'Hours' },
  { key: 'minutes', label: 'Minutes' },
  { key: 'seconds', label: 'Seconds' },
] as const;

/**
 * Live countdown derived from `wedding.ceremony.start` in the wedding's time zone.
 * Presented as a parchment card on the same deep-wine spread as the welcome
 * note, with the units as small tear-off calendar leaves.
 */
export function Countdown() {
  const w = useWedding();
  const now = useNow(1000);
  const { phase, parts } = computeCountdown(w.ceremony.start, now, w.timeZone);
  const dateLabel = formatLongDate(w.ceremony.start, w.timeZone);

  return (
    <section className={styles.section} aria-labelledby="countdown-title">
      <div className={styles.card}>
        <ApprovedArt name="tulipStemCurved" className={styles.fernLeft} />
        <HandDrawnHeart className={styles.heart} />
        <Reveal className={styles.inner}>
          <p className="eyebrow">{dateLabel}</p>
          {phase === 'upcoming' && (
            <>
              <h2 id="countdown-title" className={styles.title}>
                Counting down <span className="script">to forever</span>
              </h2>
              {/* Visual ticker is hidden from screen readers; a calm summary is announced instead. */}
              <div className={styles.units} aria-hidden="true">
                {UNITS.map((u) => (
                  <div key={u.key} className={styles.unit}>
                    <span className={styles.value}>{String(parts[u.key]).padStart(u.key === 'days' ? 1 : 2, '0')}</span>
                    <span className={styles.label}>{u.label}</span>
                  </div>
                ))}
              </div>
              <p className="visually-hidden">
                {parts.days} days and {parts.hours} hours until the wedding.
              </p>
            </>
          )}
          {phase === 'today' && (
            <>
              <h2 id="countdown-title" className={styles.title}>
                Today is <span className="script">the day</span>
              </h2>
              <p className={styles.message}>
                {parts.hours + parts.minutes > 0
                  ? `The ceremony begins in ${parts.hours ? `${parts.hours} h ` : ''}${parts.minutes} min. We can’t wait to see you.`
                  : 'We’re getting married — thank you for being here.'}
              </p>
            </>
          )}
          {phase === 'past' && (
            <>
              <h2 id="countdown-title" className={styles.title}>
                Happily <span className="script">ever after</span>
              </h2>
              <p className={styles.message}>We were married {parts.days === 0 ? 'yesterday' : `${parts.days} days ago`}. Thank you for celebrating with us.</p>
            </>
          )}
        </Reveal>
      </div>
    </section>
  );
}
