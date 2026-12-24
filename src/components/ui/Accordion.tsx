import { useId, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import styles from './Accordion.module.css';

export interface AccordionItem {
  id: string;
  title: ReactNode;
  content: ReactNode;
}

/**
 * WAI-ARIA accordion: real <button>s with aria-expanded/aria-controls,
 * Arrow/Home/End keys move focus between headers.
 */
export function Accordion({ items, headingLevel = 3 }: { items: AccordionItem[]; headingLevel?: 2 | 3 | 4 }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const baseId = useId();
  const Heading = `h${headingLevel}` as 'h3';

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const buttons = Array.from(e.currentTarget.closest('[data-accordion]')?.querySelectorAll<HTMLButtonElement>('[data-accordion-trigger]') ?? []);
    let target: number | null = null;
    if (e.key === 'ArrowDown') target = (index + 1) % buttons.length;
    if (e.key === 'ArrowUp') target = (index - 1 + buttons.length) % buttons.length;
    if (e.key === 'Home') target = 0;
    if (e.key === 'End') target = buttons.length - 1;
    if (target !== null) {
      e.preventDefault();
      buttons[target]?.focus();
    }
  };

  return (
    <div className={styles.accordion} data-accordion>
      {items.map((item, index) => {
        const expanded = open.has(item.id);
        const triggerId = `${baseId}-t-${item.id}`;
        const panelId = `${baseId}-p-${item.id}`;
        return (
          <div key={item.id} className={styles.item} data-open={expanded}>
            <Heading className={styles.heading}>
              <button
                type="button"
                id={triggerId}
                className={styles.trigger}
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={() => toggle(item.id)}
                onKeyDown={(e) => onKeyDown(e, index)}
                data-accordion-trigger
              >
                <span>{item.title}</span>
                <Icon name="plus" size={18} className={styles.icon} />
              </button>
            </Heading>
            <div id={panelId} role="region" aria-labelledby={triggerId} className={styles.panel} hidden={!expanded}>
              <div className={styles.content}>{item.content}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
