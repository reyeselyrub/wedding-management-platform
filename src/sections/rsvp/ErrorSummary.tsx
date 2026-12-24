import { useEffect, useRef } from 'react';
import styles from './Rsvp.module.css';

/** GOV.UK-style error summary: focused on appear, links jump to each field. */
export function ErrorSummary({ errors, labels }: { errors: Record<string, string>; labels: Record<string, string> }) {
  const ref = useRef<HTMLDivElement>(null);
  const entries = Object.entries(errors).filter(([k]) => k !== 'form' || errors.form);
  useEffect(() => {
    if (entries.length) ref.current?.focus();
  }, [entries.length]);
  if (!entries.length) return null;
  return (
    <div ref={ref} className={styles.errorSummary} role="alert" tabIndex={-1} aria-labelledby="error-summary-title">
      <h3 id="error-summary-title">Please check {entries.length === 1 ? 'one detail' : `${entries.length} details`}</h3>
      <ul>
        {entries.map(([key, message]) => (
          <li key={key}>
            {key === 'form' ? (
              message
            ) : (
              <a
                href={`#field-${key}`}
                onClick={(e) => {
                  e.preventDefault();
                  const el = document.getElementById(`field-${key}`);
                  el?.scrollIntoView({ block: 'center' });
                  (el?.querySelector('input, select, textarea') as HTMLElement | null)?.focus();
                }}
              >
                {labels[key] ? `${labels[key]}: ` : ''}
                {message}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
