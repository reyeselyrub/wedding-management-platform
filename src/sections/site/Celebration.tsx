import { PhotoSlot } from '@/components/media/PhotoSlot';
import { LaceEdge, LaceTrim } from '@/components/ornaments/LaceTrim';
import { ChampagneCoupes, WeddingRings } from '@/components/ornaments/LineArt';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { ButtonAnchor } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import type { Venue, WeddingEvent } from '@/types';
import { cx } from '@/utils/cx';
import { formatLongDate, formatTime } from '@/utils/format';
import { SectionHeading } from './SectionHeading';
import styles from './Celebration.module.css';

function Address({ venue }: { venue: Venue }) {
  return (
    <address className={styles.address}>
      <strong>{venue.name}</strong>
      {venue.space && <span>{venue.space}</span>}
      <span>{venue.street}</span>
      <span>
        {venue.postalCode} {venue.city}, {venue.region}
      </span>
      <span>{venue.country}</span>
    </address>
  );
}

/**
 * Directions: two identical, full-size buttons that share one row when there
 * is room and stack when there is not (see .mapButtons).
 */
function MapButtons({ venue }: { venue: Venue }) {
  return (
    <div className={styles.mapButtons} role="group" aria-label={`Directions to ${venue.name}`}>
      <ButtonAnchor href={venue.mapLinks.google} variant="secondary" icon="map" block className={styles.mapButton}>
        Google Maps
      </ButtonAnchor>
      <ButtonAnchor href={venue.mapLinks.apple} variant="secondary" icon="map" block className={styles.mapButton}>
        Apple Maps
      </ButtonAnchor>
    </div>
  );
}

function EventCard({ event, venue, showVenue, label, numeral, motif }: { event: WeddingEvent; venue: Venue; showVenue: boolean; label: string; numeral: string; motif: 'rings' | 'coupes' }) {
  const w = useWedding();
  const tz = w.timeZone;
  const Motif = motif === 'rings' ? WeddingRings : ChampagneCoupes;
  return (
    <Reveal variant="unfold" as="article" className={cx(styles.card, styles[motif])} aria-labelledby={`${event.id}-title`}>
      <span className={styles.numeral} aria-hidden="true">
        {numeral}
      </span>
      <Motif className={styles.motif} draw />
      <p className="eyebrow">{label}</p>
      <h3 id={`${event.id}-title`} className={styles.cardTitle}>
        {event.title}
      </h3>
      <p className={styles.date}>{formatLongDate(event.start, tz)}</p>
      <dl className={styles.times}>
        {event.arrivalTime && (
          <div>
            <dt>Guest arrival</dt>
            <dd>{formatTime(event.arrivalTime, tz)}</dd>
          </div>
        )}
        {event.moments.length === 0 && (
          <div>
            <dt>Begins</dt>
            <dd>{formatTime(event.start, tz)}</dd>
          </div>
        )}
        {event.moments.map((m) => (
          <div key={m.label}>
            <dt>{m.label}</dt>
            <dd>{formatTime(m.time, tz)}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.description}>{event.description}</p>
      {showVenue && (
        <>
          <Address venue={venue} />
          <MapButtons venue={venue} />
        </>
      )}
      {event.photographyNote && (
        <aside className={styles.notice} aria-label="Photography">
          <Icon name="eye" size={18} />
          <p>{event.photographyNote}</p>
        </aside>
      )}
      {event.notes.length > 0 && (
        <ul className={styles.notes}>
          {event.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </Reveal>
  );
}

/**
 * Ceremony + reception ("Where & when"). When both share a venue, the address
 * is shown once, as a card (with the directions buttons) laid beside a
 * photograph of the villa inside a band of fan lace. The two events follow as a pair of stationery cards.
 */
export function Celebration() {
  const w = useWedding();
  const ceremonyVenue = w.venues.find((v) => v.id === w.ceremony.venueId);
  const receptionVenue = w.venues.find((v) => v.id === w.reception.venueId);
  if (!ceremonyVenue || !receptionVenue) return null;
  const sameVenue = ceremonyVenue.id === receptionVenue.id;

  return (
    <section id="celebration" className={styles.section} aria-labelledby="celebration-title">
      {/* Lace on both edges of the parchment heading panel (top: Update 2), and
          where the section hands over to the lighter Order of the day. */}
      <LaceEdge edge="top" />
      <div className={styles.head}>
        <div className="container">
          <SectionHeading
            id="celebration-title"
            eyebrow="The celebration"
            title="Where & when"
            stamp={{ label: w.location.city, value: String(new Date(w.ceremony.start).getFullYear()), tone: 'sage' }}
            intro={sameVenue ? `Everything happens at ${ceremonyVenue.name} — no driving between the ceremony and the party.` : undefined}
          />
        </div>
      </div>

      {sameVenue && (
        <div className={styles.laceBand}>
          <LaceTrim className={styles.laceTop} />
          <div className={styles.venue}>
            <Reveal variant="uncover" className={styles.photoWrap}>
              <figure className={styles.photo}>
                <PhotoSlot slot="venueVillaPhoto" sizes="(min-width: 60rem) 38rem, 92vw" art="landscape" />
              </figure>
            </Reveal>
            <Reveal variant="unfold" delay={160} className={styles.addressCard}>
              <Address venue={ceremonyVenue} />
              {/* Directions live on the address card itself */}
              <div className={styles.directions}>
                <p className={styles.directionsLabel}>Directions</p>
                <MapButtons venue={ceremonyVenue} />
              </div>
            </Reveal>
            {/* The approved curved tulip stem (replaces the thin rose line drawing,
                which disappeared against the dark photograph). */}
            <ApprovedArt name="tulipStemCurved" className={styles.tulip} />
          </div>
          <LaceTrim className={styles.laceBottom} direction="up" />
        </div>
      )}

      <div className={cx('container', styles.cardsWrap)}>
        <ApprovedArt name="tulipBud" className={styles.cardsFlower} />
        <div className={styles.cards}>
          <EventCard event={w.ceremony} venue={ceremonyVenue} showVenue={!sameVenue} label="I · The vows" numeral="I" motif="rings" />
          <EventCard event={w.reception} venue={receptionVenue} showVenue={!sameVenue} label="II · The party" numeral="II" motif="coupes" />
        </div>
      </div>
      <LaceEdge edge="bottom" />
    </section>
  );
}
