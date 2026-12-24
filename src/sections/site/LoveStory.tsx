import { Divider } from '@/components/ornaments/Divider';
import { ResponsiveImage } from '@/components/media/ResponsiveImage';
import { PostageStamp } from '@/components/ornaments/PostageStamp';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import { useParallax } from '@/hooks/useParallax';
import type { StoryChapter } from '@/types';
import { SectionHeading } from './SectionHeading';
import styles from './LoveStory.module.css';

const STAMP_TONES = ['wine', 'sage', 'rose', 'wine'] as const;

function Chapter({ chapter, index }: { chapter: StoryChapter; index: number }) {
  const photoRef = useParallax<HTMLDivElement>(0.035);
  const oval = chapter.imageKey === 'gardenOval';
  return (
    <li className={styles.chapter} data-side={index % 2 ? 'right' : 'left'}>
      <Reveal variant="uncover" className={styles.media}>
        <div ref={photoRef} className={oval ? styles.oval : styles.polaroid} style={{ ['--tilt' as string]: `${index % 2 ? 2.5 : -2}deg` }}>
          <ResponsiveImage mediaKey={chapter.imageKey} sizes="(min-width: 52rem) 22rem, 70vw" className={styles.photo} placeholderLabel={chapter.title} />
          {!oval && <span className={styles.caption}>{chapter.stamp}</span>}
        </div>
        {index === 1 && <ApprovedArt name="tulipBud" className={styles.tucked} />}
      </Reveal>
      <div className={styles.text}>
        <Reveal variant="settle" delay={150} className={styles.stampWrap}>
          <PostageStamp tone={STAMP_TONES[index % STAMP_TONES.length]} value={chapter.dateLabel.split(' ').pop()} tilt={index % 2 ? 4 : -4}>
            {chapter.stamp}
          </PostageStamp>
        </Reveal>
        <Reveal delay={80}>
          <p className={styles.date}>{chapter.dateLabel}</p>
          <h3 className={styles.title}>{chapter.title}</h3>
          <p className={styles.body}>{chapter.body}</p>
        </Reveal>
      </div>
    </li>
  );
}

export function LoveStory() {
  const w = useWedding();
  return (
    <section id="story" className={styles.section} aria-labelledby="story-title">
      {/* The tulip-leaf divider introduces the story: centred between the
          striped music section above and the "Our story" heading. */}
      <Divider className={styles.leadDivider} />
      <div className="container">
        <SectionHeading id="story-title" eyebrow="Our story" title="How we got here" accent="a few chapters" intro="The short version — the long version involves a lot more laughing." />
        <ol className={styles.chapters} role="list">
          {w.story.map((chapter, i) => (
            <Chapter key={chapter.id} chapter={chapter} index={i} />
          ))}
        </ol>
      </div>
    </section>
  );
}
