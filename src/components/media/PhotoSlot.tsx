import type { CSSProperties } from 'react';
import { assetSlots, interimAsset, type AssetSlotKey } from '@/config/assetSlots';
import { useWedding } from '@/context/WeddingContext';
import { cx } from '@/utils/cx';
import { ResponsiveImage } from './ResponsiveImage';
import styles from './PhotoSlot.module.css';

interface PhotoSlotProps {
  slot: AssetSlotKey;
  /** Rendered width, for srcset selection. */
  sizes: string;
  className?: string;
  /** Fill the parent instead of reserving the slot's aspect ratio. */
  fill?: boolean;
  objectPosition?: string;
  priority?: boolean;
  /** Override alt text (empty string = decorative). */
  alt?: string;
  /** Placeholder artwork while no image exists. */
  art?: 'landscape' | 'portrait';
  style?: CSSProperties;
}

/**
 * A reserved position for a photograph (see `config/assetSlots.ts`).
 * Shows the final image when ready, otherwise an interim project image, and
 * otherwise a sepia placeholder that keeps the exact aspect ratio and crop.
 */
export function PhotoSlot({ slot: key, sizes, className, fill, objectPosition, priority, alt, art = 'landscape', style }: PhotoSlotProps) {
  const slot = assetSlots[key];
  const interim = interimAsset(slot);
  const asset = slot.ready ? slot.asset : interim;
  const state = slot.ready ? 'final' : interim ? 'interim' : 'placeholder';
  const ratio = { aspectRatio: String(slot.asset.aspectRatio) };

  if (!asset) {
    return (
      <div
        className={cx(styles.placeholder, fill && styles.fill, className)}
        style={{ ...(!fill && ratio), ...style }}
        role="img"
        aria-label={`${slot.label} (placeholder, photograph to be supplied)`}
        data-asset-slot={slot.id}
        data-asset-state={state}
      >
        {art === 'landscape' ? <LandscapeArt /> : <PortraitArt />}
        <span className={styles.label}>
          <span>{slot.label}</span>
          <span className={styles.id}>{slot.id}</span>
        </span>
      </div>
    );
  }

  return (
    <div className={cx(styles.frame, fill && styles.fill, className)} style={{ ...(!fill && ratio), ...style }} data-asset-slot={slot.id} data-asset-state={state}>
      <ResponsiveImage asset={asset} mediaKey={undefined} sizes={sizes} fill priority={priority} alt={alt ?? (slot.ready ? slot.asset.alt : asset.alt)} objectPosition={objectPosition} placeholderLabel={slot.label} />
    </div>
  );
}

/** Engraved Tuscan hillside: rolling hills, cypresses, a villa roofline. */
function LandscapeArt() {
  return (
    <svg className={styles.art} viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round">
        <path d="M0 112c40-14 70-20 110-12s70 4 100-10 70-14 110 2" opacity="0.5" />
        <path d="M0 140c50-16 90-12 130-2s90 8 130-10 50-6 60-4" />
        <path d="M0 172c60-10 120-4 170 4s100 4 150-6" />
        <path d="M118 118h64v-16l-6-6h-52l-6 6Z M124 96v-6h12v6M150 118v-10h10v10M128 104h6M140 104h6M166 104h6" />
        {[92, 104, 196, 208, 222].map((x, i) => (
          <path key={x} d={`M${x} ${132 - i}c-5-14-4-34 0-${46 + (i % 2) * 10}c4 ${12 + (i % 2) * 10} 5 32 0 ${46 + (i % 2) * 10}`} />
        ))}
        {Array.from({ length: 9 }).map((_, i) => (
          <path key={i} d={`M${20 + i * 34} ${180 - (i % 3) * 6}q6-8 12 0`} opacity="0.6" />
        ))}
      </g>
    </svg>
  );
}

/** A cameo oval with two silhouettes facing each other. */
function PortraitArt() {
  const { couple } = useWedding();
  return (
    <svg className={styles.art} viewBox="0 0 200 250" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="0.9">
        <ellipse cx="100" cy="118" rx="62" ry="80" opacity="0.6" />
        <path d="M70 168c-6-20 2-36 10-44-6-10-6-26 6-34 12-6 24 2 24 14 0 8-4 14-10 18 10 8 14 26 10 46" />
        <path d="M130 168c6-20-2-36-10-44 6-10 6-26-6-34-12-6-24 2-24 14 0 8 4 14 10 18" opacity="0.7" />
      </g>
      <text x="100" y="232" textAnchor="middle" fill="currentColor" fontFamily="var(--font-script)" fontSize="22">
        {couple.monogram[0]} &amp; {couple.monogram[1]}
      </text>
    </svg>
  );
}
