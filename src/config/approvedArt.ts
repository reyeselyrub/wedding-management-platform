/**
 * The approved decorative collection (asset-collection/svg), used exactly as
 * delivered: same files, same proportions, same colours. This is the single
 * place the site refers to them; components use <ApprovedArt name="…" />.
 *
 * Each entry keeps the file's own viewBox size so the browser reserves the
 * right space before the file arrives (no layout shift).
 */
import postageStamp from '@/assets/approved/postage-stamp-montalcino.svg';
import postalCancellation from '@/assets/approved/postal-cancellation-lines.svg';
import postalComposition from '@/assets/approved/postal-composition.svg';
import postmark from '@/assets/approved/postmark-circular.svg';
import tulipBouquet from '@/assets/approved/tulip-bouquet.svg';
import tulipBud from '@/assets/approved/tulip-bud.svg';
import tulipFoliageDivider from '@/assets/approved/tulip-foliage-divider.svg';
import tulipOpen from '@/assets/approved/tulip-open.svg';
import tulipStemCurved from '@/assets/approved/tulip-stem-curved.svg';

export interface ApprovedArtAsset {
  src: string;
  width: number;
  height: number;
}

const art = (src: string, width: number, height: number): ApprovedArtAsset => ({ src, width, height });

export const approvedArt = {
  tulipOpen: art(tulipOpen, 300, 460),
  tulipBud: art(tulipBud, 190, 420),
  tulipStemCurved: art(tulipStemCurved, 260, 580),
  tulipBouquet: art(tulipBouquet, 400, 560),
  /** Horizontal tulip-leaf ornament: section separator, 200–480 px wide. */
  tulipFoliageDivider: art(tulipFoliageDivider, 600, 92),
  /** Light paper only: the wine ink disappears on wine grounds. */
  postmark: art(postmark, 200, 200),
  postageStamp: art(postageStamp, 240, 300),
  postalCancellation: art(postalCancellation, 320, 80),
  /** Stamp + postmark + cancellation, for light paper. */
  postalComposition: art(postalComposition, 560, 360),
} satisfies Record<string, ApprovedArtAsset>;

export type ApprovedArtName = keyof typeof approvedArt;
