import type { CSSProperties, ElementType, ReactNode } from 'react';
import { useInView } from '@/hooks/useInView';
import { cx } from '@/utils/cx';

export type RevealVariant = 'rise' | 'unfold' | 'settle' | 'uncover' | 'fade';

interface RevealProps {
  children: ReactNode;
  variant?: RevealVariant;
  delay?: number;
  as?: ElementType;
  className?: string;
  style?: CSSProperties;
}

/**
 * Reveals content once as it scrolls into view. Variants map to physical
 * stationery motions (see styles/motion.css). Content is always in the DOM and
 * readable by assistive tech; reduced motion shows it immediately.
 */
export function Reveal({ children, variant = 'rise', delay = 0, as: Tag = 'div', className, style }: RevealProps) {
  const [ref, inView] = useInView<HTMLElement>();
  return (
    <Tag
      ref={ref}
      className={cx('reveal', inView && 'is-visible', className)}
      data-variant={variant}
      style={{ ...style, ['--reveal-delay' as string]: `${delay}ms` }}
    >
      {children}
    </Tag>
  );
}
