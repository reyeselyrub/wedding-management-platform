import { ImagePlaceholder } from '@/components/media/ImagePlaceholder';
import { ResponsiveImage } from '@/components/media/ResponsiveImage';
import { Icon } from '@/components/ui/Icon';
import { Reveal } from '@/components/ui/Reveal';
import { isMediaKey } from '@/config/media';
import { useWedding } from '@/context/WeddingContext';
import { SectionHeading } from './SectionHeading';
import styles from './DressCode.module.css';

export function DressCode() {
  const { dressCode } = useWedding();
  const details = Array.isArray(dressCode?.details) ? dressCode.details : [];
  const palette = Array.isArray(dressCode?.palette) ? dressCode.palette : [];
  const inspiration = Array.isArray(dressCode?.inspiration) ? dressCode.inspiration : [];
  return (
    <section id="dress-code" className={styles.section} aria-labelledby="dress-title">
      <div className={`container ${styles.wide}`}>
        <SectionHeading id="dress-title" eyebrow="What to wear" title={dressCode.name} intro={dressCode.summary} />
        <div className={styles.grid}>
          <Reveal className={styles.details}>
            <ul className={styles.list}>
              {details.map((d) => (
                <li key={d}>
                  <Icon name="leaf" size={18} />
                  <span>{d}</span>
                </li>
              ))}
            </ul>
            <div>
              <h3 className={styles.subhead}>Our palette</h3>
              <ul className={styles.swatches} role="list">
                {palette.map((c) => (
                  <li key={c.hex} className={styles.swatch}>
                    <span className={styles.chip} style={{ background: c.hex }} aria-hidden="true" />
                    <span className={styles.swatchName}>{c.name}</span>
                  </li>
                ))}
              </ul>
              <p className={styles.disclaimer}>
                <Icon name="info" size={18} />
                <span>{dressCode.paletteNote}</span>
              </p>
            </div>
          </Reveal>
          <ul className={styles.inspiration} role="list" aria-label="Outfit inspiration">
            {inspiration.map((card, i) => (
              <Reveal as="li" key={card.id} delay={i * 100} className={styles.inspoCard}>
                {isMediaKey(card.imageKey) ? (
                  <ResponsiveImage mediaKey={card.imageKey} sizes="(min-width: 75rem) 15rem, (min-width: 40rem) 31vw, 46vw" />
                ) : (
                  <ImagePlaceholder label="Inspiration image" className={styles.inspoPlaceholder} />
                )}
                <div className={styles.inspoText}>
                  <h3>{card.title}</h3>
                  <p>{card.description}</p>
                </div>
              </Reveal>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
