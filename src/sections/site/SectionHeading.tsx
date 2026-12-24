import type { ReactNode } from 'react';
import { PostageStamp } from '@/components/ornaments/PostageStamp';
import { Reveal } from '@/components/ui/Reveal';
import { cx } from '@/utils/cx';
import styles from './SectionHeading.module.css';

interface SectionHeadingProps {
  id: string;
  eyebrow: string;
  title: ReactNode;
  accent?: string;
  intro?: ReactNode;
  stamp?: { label: string; value?: string; tone?: 'wine' | 'sage' | 'rose' };
  align?: 'center' | 'start';
  tone?: 'default' | 'onDark';
}

/** Editorial section header: stamp/eyebrow → serif title → script accent → short intro. */
export function SectionHeading({ id, eyebrow, title, accent, intro, stamp, align = 'center', tone = 'default' }: SectionHeadingProps) {
  return (
    <header className={cx(styles.heading, styles[align], tone === 'onDark' && styles.onDark)}>
      {stamp ? (
        <Reveal variant="settle">
          <PostageStamp tone={stamp.tone} value={stamp.value}>
            {stamp.label}
          </PostageStamp>
        </Reveal>
      ) : (
        <p className="eyebrow">{eyebrow}</p>
      )}
      {stamp && <p className="visually-hidden">{eyebrow}</p>}
      <Reveal>
        <h2 id={id} className={styles.title}>
          {title}
          {accent && <span className={styles.accent}> {accent}</span>}
        </h2>
      </Reveal>
      {intro && (
        <Reveal delay={120}>
          <p className={styles.intro}>{intro}</p>
        </Reveal>
      )}
    </header>
  );
}
