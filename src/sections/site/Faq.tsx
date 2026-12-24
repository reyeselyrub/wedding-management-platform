import { Accordion } from '@/components/ui/Accordion';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import { SectionHeading } from './SectionHeading';
import styles from './Faq.module.css';

export function Faq() {
  const { faq } = useWedding();
  return (
    <section id="faq" className={styles.section} aria-labelledby="faq-title">
      <div className="container-narrow">
        <SectionHeading id="faq-title" eyebrow="Good to know" title="Questions & answers" />
        <Reveal>
          <Accordion items={faq.map((f) => ({ id: f.id, title: f.question, content: <p>{f.answer}</p> }))} />
        </Reveal>
      </div>
    </section>
  );
}
