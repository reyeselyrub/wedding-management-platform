import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { Icon } from '@/components/ui/Icon';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import { formatTime } from '@/utils/format';
import { SectionHeading } from './SectionHeading';
import styles from './Schedule.module.css';

export function Schedule() {
  const w = useWedding();
  return (
    <section id="schedule" className={styles.section} aria-labelledby="schedule-title">
      <div className="container-narrow">
        <SectionHeading id="schedule-title" eyebrow="The day" title="Order of the day" accent="from first toast to last dance" intro={`All times are in ${w.timeZoneLabel}.`} />
        <ol className={styles.timeline} role="list">
          {w.timeline.map((item, i) => (
            <Reveal as="li" key={item.id} className={styles.item} delay={i * 60}>
              <time className={styles.time} dateTime={item.time}>
                {formatTime(item.time, w.timeZone)}
              </time>
              <span className={styles.marker} aria-hidden="true">
                <Icon name={item.icon} size={22} strokeWidth={1.3} />
              </span>
              <div className={styles.body}>
                <h3 className={styles.title}>{item.title}</h3>
                {item.description && <p className={styles.description}>{item.description}</p>}
              </div>
            </Reveal>
          ))}
        </ol>
        <ApprovedArt name="tulipFoliageDivider" className={styles.flourish} />
      </div>
    </section>
  );
}
