import { ResponsiveImage } from '@/components/media/ResponsiveImage';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { LaceTrim } from '@/components/ornaments/LaceTrim';
import { WaxSealImage } from '@/components/ornaments/WaxSealImage';
import st from '@/components/ornaments/stationery.module.css';
import { useWedding } from '@/context/WeddingContext';
import { cx } from '@/utils/cx';
import { formatLongDate, formatTime } from '@/utils/format';
import styles from './Hero.module.css';

/**
 * Homepage hero: the editorial stationery composition (the flat-lay of the
 * physical invitation suite beside the formal invitation card). It used to be
 * the last scene of the invitation letter; since Update 2 it is the first
 * thing guests see once they have entered the wedding website. The way in
 * ("Enter our wedding") now lives on the letter, so there is no button here.
 */
export function Hero() {
  const w = useWedding();
  return (
    <section className={styles.hero} id="top" aria-labelledby="hero-title">
      <div className={styles.layout}>
        <div className={styles.flatlayWrap}>
          <LaceTrim className={styles.flatlayLace} color="#f6efe4" />
          {/* The landscape photograph fills a near-square print (object-fit: cover),
              so `sizes` describes the cropped image's full width, not the print's. */}
          <figure className={cx(styles.flatlay, st.print, st.corners)}>
            <div className={styles.flatlayImage}>
              <ResponsiveImage mediaKey="invitationFlatlay" sizes="(min-width: 60rem) 1100px, (min-width: 48rem) 110vw, 160vw" fill priority objectPosition="50% 50%" />
            </div>
          </figure>
          <span className={cx(st.tape, styles.flatlayTape)} />
        </div>

        <article className={styles.formal}>
          <div className={cx(styles.formalPaper, st.deckle)}>
            <h1 id="hero-title" className={styles.names}>
              <span>{w.couple.partnerOne.firstName}</span>
              <span className={styles.amp}>
                <span aria-hidden="true">&amp;</span>
                <span className="visually-hidden">and</span>
              </span>
              <span>{w.couple.partnerTwo.firstName}</span>
            </h1>

            <p className={styles.host}>{w.letter.hostLine}</p>

            <div className={styles.when}>
              <p className={styles.date}>
                <time dateTime={w.ceremony.start}>{formatLongDate(w.ceremony.start, w.timeZone)}</time>
              </p>
              <p className={styles.time}>
                at {formatTime(w.ceremony.start, w.timeZone)} · {w.venues[0]?.name}, {w.location.city}, {w.location.region}
              </p>
            </div>

            {/* The couple's own photographed wax seal, shown large enough to be appreciated. */}
            <div className={styles.seal}>
              <WaxSealImage width={168} sizes="(min-width: 48rem) 168px, 128px" priority className={styles.sealImage} />
            </div>
          </div>
          <ApprovedArt name="tulipOpen" className={styles.formalTulip} priority />
        </article>
      </div>
    </section>
  );
}
