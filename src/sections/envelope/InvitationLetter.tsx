import { useEffect, useRef, type Ref } from 'react';
import { PhotoSlot } from '@/components/media/PhotoSlot';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { HandDrawnHeart, LaceGarland } from '@/components/ornaments/LineArt';
import st from '@/components/ornaments/stationery.module.css';
import { Button } from '@/components/ui/Button';
import { useWedding } from '@/context/WeddingContext';
import { greeting } from '@/domain/guestDisplay';
import { useParallax } from '@/hooks/useParallax';
import type { InvitationContext } from '@/types';
import { cx } from '@/utils/cx';
import { formatDate, formatStationeryDate } from '@/utils/format';
import styles from './InvitationLetter.module.css';

interface InvitationLetterProps {
  invitation: InvitationContext | null;
  onEnter: () => void;
  leaving: boolean;
}

/**
 * The personalised invitation revealed after the envelope opens: a
 * lace-bordered note and a striped photo card laid against an ivy-covered
 * wall, with the way into the website ("Enter our wedding") just beneath.
 *
 * Update 2: the formal invitation (flat-lay + names card) that used to follow
 * here is now the homepage hero of the website itself (sections/site/Hero).
 */
export function InvitationLetter({ invitation, onEnter, leaving }: InvitationLetterProps) {
  const sceneRef = useRef<HTMLElement>(null);

  useEffect(() => {
    sceneRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className={styles.suite} data-leaving={leaving || undefined}>
      <LetterScene sceneRef={sceneRef} invitation={invitation} onEnter={onEnter} />
    </div>
  );
}

/* ── Scene I · the letter ─────────────────────────────────────────────── */

function LetterScene({ sceneRef, invitation, onEnter }: { sceneRef: Ref<HTMLElement>; invitation: InvitationContext | null; onEnter: () => void }) {
  const w = useWedding();
  const backdropRef = useParallax<HTMLDivElement>(-0.06);

  return (
    <section ref={sceneRef} tabIndex={-1} className={styles.letterScene} aria-labelledby="letter-greeting">
      <div className={styles.backdrop} aria-hidden="true">
        <div ref={backdropRef} className={styles.backdropPhoto}>
          {/* On phones the letter is much taller than the photo is wide, so the
              photo is enlarged a lot: ask for the full-resolution file. */}
          <PhotoSlot slot="letterIvyFacade" sizes="(max-width: 55.99rem) 300vw, 135vw" fill alt="" priority objectPosition="42% 55%" />
        </div>
        <div className={styles.backdropScrim} />
      </div>

      <div className={styles.spread}>
        {/* The lace letter */}
        <article className={styles.laceCard}>
          <div className={cx(styles.laceCardPaper, st.scallop)}>
            <div className={cx(styles.lace, st.scallop)}>
              <LaceGarland className={styles.garland} />
              <div className={styles.note}>
                <p className={styles.noteEyebrow}>Please join us</p>
                <h1 id="letter-greeting" className={styles.greeting}>
                  {greeting(invitation)}
                </h1>
                <div className={styles.opening}>
                  {w.letter.opening.map((line, i) => (
                    <p key={i} style={{ ['--line' as string]: i }}>
                      {line}
                    </p>
                  ))}
                </div>
                <p className={styles.reply}>Kindly reply by {formatDate(w.rsvp.deadline, w.timeZone)}</p>
              </div>
              <LaceGarland className={cx(styles.garland, styles.garlandBottom)} />
            </div>
          </div>
          {/* Approved postal mark, struck over the corner of the letter (light paper only) */}
          <ApprovedArt name="postmark" className={styles.postmark} priority />
          {/* Approved curved tulip stem climbing the letter's left margin */}
          <ApprovedArt name="tulipStemCurved" className={styles.stem} priority />
        </article>

        {/* The striped photo card, tucked behind the letter */}
        <aside className={styles.photoCard} aria-label="A photograph of the couple">
          <div className={cx(styles.stripes, st.scallop)}>
            <figure className={cx(styles.booth, st.print)}>
              <PhotoSlot slot="letterPhotobooth" sizes="(min-width: 64rem) 15rem, 46vw" art="portrait" objectPosition="50% 35%" />
            </figure>
            <p className={styles.moreInfo}>
              <span aria-hidden="true">•</span> {formatStationeryDate(w.ceremony.start, w.timeZone)} <span aria-hidden="true">•</span>
            </p>
            <div className={styles.postage}>
              <ApprovedArt name="postageStamp" className={styles.stamp} priority />
            </div>
            <HandDrawnHeart className={styles.heart} />
          </div>
        </aside>
      </div>

      {/* The way into the website, set beneath the stationery like a reply
          card's ribbon so it never covers the letter or the photograph. */}
      <div className={styles.enterRow}>
        <Button size="lg" onClick={onEnter} iconAfter="arrowRight" className={styles.enter}>
          Enter our wedding
        </Button>
      </div>
    </section>
  );
}
