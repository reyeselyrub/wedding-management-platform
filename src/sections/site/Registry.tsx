import { ButtonAnchor } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import type { RegistryKind } from '@/types';
import { SectionHeading } from './SectionHeading';
import styles from './Registry.module.css';

const KIND: Record<RegistryKind, { icon: IconName; label: string; cta: string }> = {
  store: { icon: 'gift', label: 'Registry', cta: 'View registry' },
  honeymoon: { icon: 'plane', label: 'Honeymoon', cta: 'Contribute' },
  charity: { icon: 'heart', label: 'Charity', cta: 'Learn more' },
};

export function Registry() {
  const w = useWedding();
  return (
    <section id="registry" className={styles.section} aria-labelledby="registry-title">
      <div className="container">
        <SectionHeading id="registry-title" eyebrow="Gifts" title="Registry" accent="with gratitude" intro={w.registryNote} />
        <ul className={styles.cards} role="list">
          {w.registry.map((r, i) => {
            const k = KIND[r.kind];
            return (
              <Reveal as="li" key={r.id} delay={i * 90} className={styles.card}>
                <span className={styles.icon} aria-hidden="true">
                  <Icon name={k.icon} size={26} strokeWidth={1.2} />
                </span>
                <p className="eyebrow">{k.label}</p>
                <h3 className={styles.name}>{r.name}</h3>
                <p className={styles.desc}>{r.description}</p>
                <ButtonAnchor href={r.url} variant="secondary" size="sm">
                  {k.cta}
                </ButtonAnchor>
              </Reveal>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
