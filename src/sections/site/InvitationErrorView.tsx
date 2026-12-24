import { ButtonLink } from '@/components/ui/Button';
import { Monogram } from '@/components/ornaments/Monogram';
import { useOptionalWedding } from '@/context/WeddingContext';
import { isServiceError } from '@/services/errors';
import styles from './InvitationErrorView.module.css';

const COPY = {
  NOT_FOUND: {
    title: 'We couldn’t find this invitation',
    body: 'The link may be incomplete — please check that you copied the whole address from your message.',
  },
  EXPIRED: {
    title: 'This invitation has expired',
    body: 'Invitation links close after the celebration. If you think this is a mistake, our coordinator can help.',
  },
  REVOKED: {
    title: 'This link is no longer active',
    body: 'A newer invitation may have been sent to you. Please use the most recent link, or contact our coordinator.',
  },
  NETWORK: {
    title: 'We couldn’t open your invitation',
    body: 'It looks like the connection dropped. Please check your signal and try again.',
  },
  RATE_LIMITED: {
    title: 'Too many attempts',
    body: 'Please wait a moment before trying your invitation link again.',
  },
  NOT_CONFIGURED: {
    title: 'Invitations are temporarily unavailable',
    body: 'The invitation service is not connected right now. Please try again later or contact our coordinator.',
  },
} as const;

/** Elegant, reassuring states for invalid / expired / revoked invitations. */
export function InvitationErrorView({ error }: { error: unknown }) {
  const w = useOptionalWedding();
  const code = isServiceError(error) && error.code in COPY ? (error.code as keyof typeof COPY) : 'NOT_FOUND';
  const copy = COPY[code];
  return (
    <main id="main" className={styles.page}>
      <div className={styles.card} role="alert">
        {w && <Monogram size={64} />}
        <h1 className={styles.title}>{copy.title}</h1>
        <p className={styles.body}>{copy.body}</p>
        {w && (
          <p className={styles.contact}>
            {w.contact.name}, {w.contact.role.toLowerCase()} ·{' '}
            <a href={`mailto:${w.contact.email}`}>{w.contact.email}</a>
          </p>
        )}
        <div className={styles.actions}>
          {code === 'NETWORK' ? (
            <ButtonLink to="." reloadDocument variant="primary" icon="refresh">
              Try again
            </ButtonLink>
          ) : w ? (
            <ButtonLink to="/" variant="secondary">
              Visit the wedding website
            </ButtonLink>
          ) : null}
        </div>
      </div>
    </main>
  );
}
