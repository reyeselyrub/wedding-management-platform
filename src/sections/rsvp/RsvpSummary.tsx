import { useWedding } from '@/context/WeddingContext';
import type { InvitationContext, RsvpSubmission } from '@/types';
import { Icon } from '@/components/ui/Icon';
import styles from './Rsvp.module.css';

type Editable = 'attendance' | 'details' | 'extras';

interface RsvpSummaryProps {
  invitation: InvitationContext;
  rsvp: Pick<RsvpSubmission, 'responses' | 'plusOne' | 'song' | 'message'>;
  onEditStep?: (step: Editable) => void;
}

/** Read-only summary used on the review step, the confirmation screen and the "already replied" view. */
export function RsvpSummary({ invitation, rsvp, onEditStep }: RsvpSummaryProps) {
  const w = useWedding();
  const meal = (id?: string) => w.meals.find((m) => m.id === id)?.label;
  const name = (id: string) => {
    const m = invitation.members.find((x) => x.guestId === id);
    return m ? `${m.firstName} ${m.lastName}` : 'Guest';
  };

  return (
    <div className={styles.summary}>
      <div className={styles.summaryHead}>
        <h3>Guests</h3>
        {onEditStep && (
          <button type="button" className={styles.editLink} onClick={() => onEditStep('attendance')}>
            Change
          </button>
        )}
      </div>
      <ul className={styles.summaryList} role="list">
        {rsvp.responses.map((r) => (
          <li key={r.guestId}>
            <span className={styles.summaryName}>{name(r.guestId)}</span>
            <span className={styles.summaryStatus} data-attending={r.attending}>
              <Icon name={r.attending ? 'check' : 'close'} size={14} strokeWidth={2} /> {r.attending ? 'Attending' : 'Not attending'}
            </span>
            {r.attending && (meal(r.mealOptionId) || r.dietaryRestrictions || w.meals.length > 0) && (
              <span className={styles.summaryDetail}>
                {w.meals.length > 0 ? (meal(r.mealOptionId) ?? 'No meal selected') : null}
                {w.meals.length > 0 && r.dietaryRestrictions ? ' · ' : null}
                {r.dietaryRestrictions}
              </span>
            )}
          </li>
        ))}
        {rsvp.plusOne && (
          <li>
            <span className={styles.summaryName}>
              {rsvp.plusOne.fullName} <span className={styles.tag}>Guest</span>
            </span>
            <span className={styles.summaryStatus} data-attending="true">
              <Icon name="check" size={14} strokeWidth={2} /> Attending
            </span>
            {(meal(rsvp.plusOne.mealOptionId) || rsvp.plusOne.dietaryRestrictions) && (
              <span className={styles.summaryDetail}>
                {meal(rsvp.plusOne.mealOptionId)}
                {meal(rsvp.plusOne.mealOptionId) && rsvp.plusOne.dietaryRestrictions ? ' · ' : null}
                {rsvp.plusOne.dietaryRestrictions}
              </span>
            )}
          </li>
        )}
      </ul>
      {(rsvp.song || rsvp.message) && (
        <>
          <div className={styles.summaryHead}>
            <h3>Notes</h3>
            {onEditStep && (
              <button type="button" className={styles.editLink} onClick={() => onEditStep('extras')}>
                Change
              </button>
            )}
          </div>
          <dl className={styles.summaryNotes}>
            {rsvp.song && (
              <div>
                <dt>Song</dt>
                <dd>
                  {rsvp.song.title}
                  {rsvp.song.artist && ` — ${rsvp.song.artist}`}
                </dd>
              </div>
            )}
            {rsvp.message && (
              <div>
                <dt>Message</dt>
                <dd className={styles.messageText}>“{rsvp.message}”</dd>
              </div>
            )}
          </dl>
        </>
      )}
    </div>
  );
}
