import { useEffect, useRef, type Ref } from 'react';
import { PhotoSlot } from '@/components/media/PhotoSlot';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { LaceGarland } from '@/components/ornaments/LineArt';
import st from '@/components/ornaments/stationery.module.css';
import { Button } from '@/components/ui/Button';
import { useWedding } from '@/context/WeddingContext';
import { greeting } from '@/domain/guestDisplay';
import { useParallax } from '@/hooks/useParallax';
import type { InvitationContext } from '@/types';
import { cx } from '@/utils/cx';
import { formatDate } from '@/utils/format';
import styles from './InvitationLetter.module.css';

interface InvitationLetterProps {
  invitation: InvitationContext | null;
  onEnter: () => void;
  leaving: boolean;
}

/**
 * The personalised invitation revealed after the envelope opens: a vintage
 * ivory Polaroid couple portrait layered on the left, the original lace-
 * bordered burgundy invitation letter tilted gently on the right, and the
 * Montalcino postage stamp anchoring the bottom edge against a sunlit
 * ivy-covered Italian villa façade, with "Enter our wedding" centred beneath.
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
        {/* Vintage ivory Polaroid frame on the left, overlapping the letter's left margin */}
        <aside className={styles.polaroidWrap} aria-label="A photograph of the couple">
          <figure className={styles.polaroid}>
            <div className={styles.polaroidPhoto}>
              <PhotoSlot slot="letterPhotobooth" sizes="(min-width: 56rem) 20rem, (min-width: 40rem) 42vw, 68vw" art="portrait" objectPosition="50% 30%" priority />
            </div>
          </figure>
        </aside>

        {/* The original lace-bordered invitation letter, tilted gently counterclockwise on the right */}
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
          {/* Approved postal mark, struck over the top-right corner of the letter */}
          <ApprovedArt name="postmark" className={styles.postmark} priority />
          {/* Approved curved tulip stem climbing the letter's outer lower margin */}
          <ApprovedArt name="tulipStemCurved" className={styles.stem} priority />
        </article>

        {/* Existing Montalcino postage stamp anchoring the bottom edge of the Polaroid & letter */}
        <div className={styles.postage} aria-hidden="true">
          <ApprovedArt name="postageStamp" className={styles.stamp} priority />
        </div>
      </div>

      {/* The way into the website, centred beneath the stationery composition */}
      <div className={styles.enterRow}>
        <Button size="lg" onClick={onEnter} iconAfter="arrowRight" className={styles.enter}>
          Enter our wedding
        </Button>
      </div>
    </section>
  );
}
