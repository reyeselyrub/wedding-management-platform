import { waxSealImage } from '@/config/media';
import { cx } from '@/utils/cx';
import styles from './stationery.module.css';

interface WaxSealImageProps {
  /** Rendered width in CSS pixels (height follows the seal's proportions). */
  width?: number;
  className?: string;
  /** Load immediately (above the fold) instead of lazily. */
  priority?: boolean;
  /** CSS size hint for srcset; defaults to the rendered width. */
  sizes?: string;
}

const srcSet = (ext: string) => waxSealImage.widths.map((w) => `${waxSealImage.base}-${w}.${ext} ${w}w`).join(', ');

/**
 * The couple's own ivory wax seal (a photographed seal on a transparent background),
 * served as AVIF → WebP → PNG. Decorative: the names it carries are already in the text.
 */
export function WaxSealImage({ width = 104, className, priority, sizes = `${width}px` }: WaxSealImageProps) {
  return (
    <picture className={cx(styles.waxSeal, className)} style={{ width }}>
      <source type="image/avif" srcSet={srcSet('avif')} sizes={sizes} />
      <source type="image/webp" srcSet={srcSet('webp')} sizes={sizes} />
      <img src={`${waxSealImage.base}-320.png`} srcSet={srcSet('png')} sizes={sizes} alt="" width={width} height={Math.round(width / waxSealImage.aspectRatio)} loading={priority ? 'eager' : 'lazy'} decoding={priority ? 'sync' : 'async'} fetchPriority={priority ? 'high' : undefined} />
    </picture>
  );
}
