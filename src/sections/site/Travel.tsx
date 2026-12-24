import { LaceEdge } from '@/components/ornaments/LaceTrim';
import { ButtonAnchor } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import type { Accommodation } from '@/types';
import { formatCalendarDate, formatTime } from '@/utils/format';
import { SectionHeading } from './SectionHeading';
import styles from './Travel.module.css';

const MODE: Record<Accommodation['travelMode'], { icon: IconName; label: string }> = {
  car: { icon: 'car', label: 'by car' },
  walk: { icon: 'walk', label: 'on foot' },
  shuttle: { icon: 'bus', label: 'by shuttle' },
};

function HotelCard({ hotel }: { hotel: Accommodation }) {
  const mode = MODE[hotel.travelMode];
  return (
    <Reveal as="li" className={styles.hotel} data-featured={hotel.featured || undefined}>
      {hotel.featured && <span className={styles.ribbonTag}>Wedding block</span>}
      <h4 className={styles.hotelName}>{hotel.name}</h4>
      <p className={styles.hotelDesc}>{hotel.description}</p>
      <dl className={styles.facts}>
        <div>
          <dt>Distance</dt>
          <dd>{hotel.distanceKm} km from the villa</dd>
        </div>
        <div>
          <dt>Travel time</dt>
          <dd>
            <Icon name={mode.icon} size={16} /> ≈ {hotel.travelMinutes} min {mode.label}
          </dd>
        </div>
        {hotel.blockRate && (
          <div>
            <dt>Rate</dt>
            <dd>{hotel.blockRate}</dd>
          </div>
        )}
        {hotel.bookingCode && (
          <div>
            <dt>Booking code</dt>
            <dd>
              <code className={styles.code}>{hotel.bookingCode}</code>
            </dd>
          </div>
        )}
        <div>
          <dt>Book by</dt>
          <dd>{formatCalendarDate(hotel.bookingDeadline)}</dd>
        </div>
      </dl>
      <p className={styles.hotelAddress}>{hotel.address}</p>
      <div className={styles.hotelActions}>
        <ButtonAnchor href={hotel.bookingUrl} size="sm">
          Book a room
        </ButtonAnchor>
        {hotel.phone && (
          <a className={styles.phone} href={`tel:${hotel.phone.replace(/\s/g, '')}`}>
            <Icon name="phone" size={16} /> {hotel.phone}
          </a>
        )}
      </div>
    </Reveal>
  );
}

export function Travel() {
  const w = useWedding();
  const t = w.transportation;
  return (
    <section id="travel" className={styles.section} aria-labelledby="travel-title">
      {/* Lace where the lighter Dress code section hands over to this parchment one. */}
      <LaceEdge edge="top" />
      <div className="container">
        <SectionHeading id="travel-title" eyebrow="Travel & stay" title="Getting here" accent="and somewhere to rest" stamp={{ label: 'Par avion', value: '✈', tone: 'rose' }} />

        <h3 className={styles.subhead}>Where to stay</h3>
        <ul className={styles.hotels} role="list">
          {w.accommodations.map((h) => (
            <HotelCard key={h.id} hotel={h} />
          ))}
        </ul>

        <h3 className={styles.subhead} id="transport">
          Getting around
        </h3>
        <div className={styles.transport}>
          <Reveal className={styles.shuttles}>
            <h4 className={styles.blockTitle}>
              <Icon name="bus" size={20} /> Shuttle
            </h4>
            <table className={styles.table}>
              <caption className="visually-hidden">Shuttle pickup and return times</caption>
              <thead>
                <tr>
                  <th scope="col">Pickup</th>
                  <th scope="col">Departs</th>
                  <th scope="col">Returns</th>
                </tr>
              </thead>
              <tbody>
                {t.shuttles.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">
                      {s.pickupLocation}
                      {s.note && <span className={styles.note}>{s.note}</span>}
                    </th>
                    <td>{formatTime(s.pickupTime, w.timeZone)}</td>
                    <td>{formatTime(s.returnTime, w.timeZone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Reveal>
          <ul className={styles.tips} role="list">
            <Reveal as="li" className={styles.tip}>
              <h4 className={styles.blockTitle}>
                <Icon name="parking" size={20} /> Parking
              </h4>
              <p>{t.parking}</p>
            </Reveal>
            {t.valet && (
              <Reveal as="li" className={styles.tip} delay={60}>
                <h4 className={styles.blockTitle}>
                  <Icon name="key" size={20} /> Valet
                </h4>
                <p>{t.valet}</p>
              </Reveal>
            )}
            <Reveal as="li" className={styles.tip} delay={120}>
              <h4 className={styles.blockTitle}>
                <Icon name="car" size={20} /> Rideshare &amp; taxis
              </h4>
              <p>{t.rideshare}</p>
            </Reveal>
            {t.accessibility && (
              <Reveal as="li" className={styles.tip} delay={180}>
                <h4 className={styles.blockTitle}>
                  <Icon name="info" size={20} /> Accessibility
                </h4>
                <p>{t.accessibility}</p>
              </Reveal>
            )}
          </ul>
        </div>
      </div>
    </section>
  );
}
