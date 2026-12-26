import { media, type MediaKey, type ResponsiveImageAsset } from './media';

/**
 * Photo slots for the redesigned opening sections.
 *
 * A slot reserves the final position, aspect ratio and crop for a photograph
 * that has not been supplied yet. Until it is `ready`, the slot shows its
 * `interim` image (an existing project asset) or, if it has none, a labelled
 * placeholder. Layout never depends on which of the three is showing.
 *
 * To supply a photograph (details in ASSET_REQUIREMENTS.md):
 *   1. save it as `assets-source/<source>`
 *   2. run `npm run assets:optimize`
 *   3. set `ready: true` below
 */
export interface AssetSlot {
  /** Stable identifier, also rendered as `data-asset-slot` in the DOM. */
  id: string;
  /** Original file expected in /assets-source. */
  source: string;
  /** Optimised derivative (once `ready`). */
  asset: ResponsiveImageAsset;
  ready: boolean;
  /** Existing project image shown until the final photograph exists. */
  interim?: MediaKey;
  /** Short label shown on the placeholder. */
  label: string;
}

const slot = (id: string, source: string, base: string, widths: number[], aspectRatio: number, alt: string, label: string, extra: Partial<AssetSlot> = {}): AssetSlot => ({
  id,
  source,
  asset: { base: `/media/${base}`, widths, aspectRatio, alt, formats: ['avif', 'webp', 'jpg'] },
  ready: false,
  label,
  ...extra,
});

export const assetSlots = {
  /** A-01 · Letter scene backdrop: ivy-covered stone façade. */
  letterIvyFacade: slot('A-01-letter-ivy-facade', 'letter/ivy-facade.jpg', 'letter/ivy-facade', [768, 1280, 1920, 2752], 2752 / 1536, '', 'Ivy façade backdrop', {
    interim: 'ivyHedge',
    // Supplied by the couple (ivy-covered villa façade, 2752 × 1536).
    ready: true,
  }),
  /**
   * A-02 · The couple's photograph in the vintage ivory Polaroid frame on the
   * invitation reveal screen (square 1:1 crop of the garden portrait).
   */
  letterPhotobooth: slot(
    'A-02-letter-couple-photo',
    'letter/garden-couple-polaroid.jpg',
    'letter/garden-couple-polaroid',
    [400, 720],
    1,
    'Alexander and Isabelle laughing together on a gravel path in front of an ivy-covered villa garden.',
    'Couple photo',
    { ready: true },
  ),
  /** A-03 · Where & when: black-and-white photograph of Villa Serafina on its hill. */
  venueVillaPhoto: slot(
    'A-03-venue-villa-hillside',
    'venue/villa-hillside.jpg',
    'venue/villa-hillside',
    [640, 1024, 1600],
    16 / 10,
    'Villa Serafina on its hillside above Montalcino, framed by cypress trees, in black and white.',
    'Villa Serafina photograph',
    // Supplied by the couple (2752 × 1536, colour); shown in black and white by the section's styling.
    { ready: true },
  ),
} satisfies Record<string, AssetSlot>;

export type AssetSlotKey = keyof typeof assetSlots;

/** The interim asset for a slot, if one is configured. */
export const interimAsset = (s: AssetSlot) => (s.interim ? media[s.interim] : undefined);
