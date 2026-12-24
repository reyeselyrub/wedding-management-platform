import { Link } from 'react-router-dom';
import { ResponsiveImage } from '@/components/media/ResponsiveImage';
import { HandDrawnHeart } from '@/components/ornaments/LineArt';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import st from '@/components/ornaments/stationery.module.css';
import { ButtonLink } from '@/components/ui/Button';
import { Reveal } from '@/components/ui/Reveal';
import { Skeleton } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { isDemoRuntime } from '@/demo/runtime';
import { useWedding } from '@/context/WeddingContext';
import { greeting, seatsSentence } from '@/domain/guestDisplay';
import type { InvitationContext } from '@/types';
import { cx } from '@/utils/cx';
import { formatDate } from '@/utils/format';
import styles from './Welcome.module.css';

interface WelcomeProps {
  invitation: InvitationContext | null;
  loading: boolean;
  rsvpHref: string;
}

/**
 * A stationery spread on deep wine: the pen-and-ink sketch of the venue with
 * the household's personal note laid over it (greeting, reserved seats and
 * RSVP status), with an open tulip from the approved collection on its corner.
 */
export function Welcome({ invitation, loading, rsvpHref }: WelcomeProps) {
  const w = useWedding();
  const rsvp = invitation?.rsvp;
  const attendingCount = rsvp ? rsvp.responses.filter((r) => r.attending).length + (rsvp.plusOne ? 1 : 0) : 0;

  return (
    <section id="welcome" className={styles.section} aria-labelledby="welcome-title">
      <div className={styles.spread}>
        <Reveal variant="uncover" className={styles.sketchWrap}>
          <figure className={styles.sketch}>
            <ResponsiveImage mediaKey="villaIllustration" sizes="(min-width: 64rem) 46rem, 96vw" className={styles.illustration} />
            <figcaption className={styles.caption}>
              {w.venues[0]?.name}, {w.location.city}
              <HandDrawnHeart className={styles.captionHeart} />
            </figcaption>
          </figure>
        </Reveal>
        <Reveal variant="unfold" delay={180} className={styles.cardWrap}>
          <div className={cx(styles.card, st.deckle)}>
            {loading ? (
              <Skeleton lines={4} />
            ) : (
              <>
                <h2 id="welcome-title" className={styles.greeting}>
                  {greeting(invitation)}
                </h2>
                <p className={styles.statement}>{w.hero.statement}</p>
                {invitation ? (
                  <>
                    <p className={styles.seats}>{seatsSentence(invitation)}</p>
                    {invitation.household.plusOneAllowed && !rsvp && <p className={styles.note}>Your invitation includes a guest of your choosing — you can add their name when you reply.</p>}
                    <div className={styles.status}>
                      {rsvp ? (
                        <p>
                          <strong>Thank you for replying.</strong>{' '}
                          {attendingCount > 0 ? `We have you down for ${attendingCount} ${attendingCount === 1 ? 'seat' : 'seats'}.` : 'We’ll miss you, and we’re grateful you let us know.'}
                        </p>
                      ) : (
                        <p>
                          Kindly reply by <strong>{formatDate(w.rsvp.deadline, w.timeZone)}</strong>.
                        </p>
                      )}
                      <ButtonLink to={rsvpHref} variant={rsvp ? 'secondary' : 'primary'}>
                        {rsvp ? (invitation.canEdit ? 'View or edit your RSVP' : 'View your RSVP') : 'RSVP now'}
                      </ButtonLink>
                    </div>
                  </>
                ) : (
                  <p className={styles.note}>
                    Received an invitation? Please open the personal link from your message to RSVP.
                    {isDemoRuntime && appConfig.demoMode && (
                      <>
                        {' '}
                        <Link to="/demo">Exploring the demo?</Link>
                      </>
                    )}
                  </p>
                )}
                <p className={styles.signoff}>
                  With love, {w.couple.partnerOne.firstName} &amp; {w.couple.partnerTwo.firstName}
                </p>
              </>
            )}
          </div>
          <ApprovedArt name="tulipOpen" className={styles.flower} />
        </Reveal>
      </div>
    </section>
  );
}
