import { WaxSealImage } from '@/components/ornaments/WaxSealImage';
import { ButtonLink } from '@/components/ui/Button';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import { useNow } from '@/hooks/useNow';
import type { InvitationContext } from '@/types';
import { formatDate } from '@/utils/format';
import styles from './RsvpCallout.module.css';

export function RsvpCallout({ invitation, rsvpHref }: { invitation: InvitationContext | null; rsvpHref: string }) {
  const w = useWedding();
  const now = useNow(60_000);
  const closed = now > new Date(w.rsvp.deadline).getTime();
  const responded = !!invitation?.rsvp;

  return (
    <section id="rsvp" className={styles.section} aria-labelledby="rsvp-title">
      <Reveal variant="unfold" className={styles.card}>
        <WaxSealImage width={66} className={styles.seal} />
        <p className="eyebrow">Répondez s’il vous plaît</p>
        <h2 id="rsvp-title" className={styles.title}>
          {responded ? 'Thank you for your reply' : closed ? 'RSVPs are closed' : 'Will you join us?'}
        </h2>
        <p className={styles.body}>
          {responded
            ? invitation?.canEdit
              ? `You can review or change your response until ${formatDate(w.rsvp.editableUntil, w.timeZone)}.`
              : 'Online changes are closed. Please contact our coordinator if your plans change.'
            : closed
              ? `Our RSVP deadline was ${formatDate(w.rsvp.deadline, w.timeZone)}. If you still need to reply, please contact ${w.contact.name}.`
              : `Kindly reply by ${formatDate(w.rsvp.deadline, w.timeZone)} so we can save your place at the table.`}
        </p>
        {invitation ? (
          (!closed || responded) && (
            <ButtonLink to={rsvpHref} size="lg" variant="quiet" className={styles.cta}>
              {responded ? 'View your RSVP' : 'Reply now'}
            </ButtonLink>
          )
        ) : (
          <p className={styles.body}>Please use the personal link from your invitation message to reply.</p>
        )}
      </Reveal>
    </section>
  );
}
