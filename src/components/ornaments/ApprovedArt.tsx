import type { CSSProperties } from 'react';
import { approvedArt, type ApprovedArtName } from '@/config/approvedArt';

interface ApprovedArtProps {
  name: ApprovedArtName;
  className?: string;
  style?: CSSProperties;
  /** Mirror horizontally (e.g. the curved stem in a right-hand margin). */
  flip?: boolean;
  /** Load immediately (above the fold). Otherwise the browser loads it lazily. */
  priority?: boolean;
}

/**
 * One of the approved illustrations, drawn from its original SVG file.
 * Decorative: always hidden from assistive technology. Size it with CSS
 * (width or height); the other dimension follows the file's proportions.
 */
export function ApprovedArt({ name, className, style, flip, priority }: ApprovedArtProps) {
  const a = approvedArt[name];
  return (
    <img
      src={a.src}
      width={a.width}
      height={a.height}
      alt=""
      aria-hidden="true"
      className={className}
      style={{ ...(flip ? { scale: '-1 1' } : null), ...style }}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
    />
  );
}
