/**
 * Media manifest — every photograph/video the site uses, with its intrinsic
 * aspect ratio (prevents layout shift) and alt text.
 *
 * Files are generated into /public/media by `npm run assets:optimize` from the
 * originals in /assets-source. Missing keys render a labelled placeholder.
 */
export interface ResponsiveImageAsset {
  /** Root-relative path without width/extension, e.g. `/media/couple/garden-portrait`. */
  base: string;
  widths: number[];
  /** width / height */
  aspectRatio: number;
  alt: string;
  formats: Array<'avif' | 'webp' | 'jpg'>;
}

const image = (base: string, widths: number[], aspectRatio: number, alt: string): ResponsiveImageAsset => ({
  base: `/media/${base}`,
  widths,
  aspectRatio,
  alt,
  formats: ['avif', 'webp', 'jpg'],
});

export const media = {
  heroPortrait: image(
    'couple/garden-portrait',
    [640, 960, 1440, 2048],
    2752 / 1536,
    'Alexander and Isabelle embracing beneath a hedge archway, surrounded by summer wildflowers.',
  ),
  gardenOval: image('couple/garden-oval', [480, 800], 0.22 * 2752 / (0.62 * 1536), 'Isabelle in a pale yellow dress smiling up at Alexander in the garden.'),
  storyKiss: image('couple/story-kiss', [400, 720], 4 / 5, 'A lamplit café terrace on a cobbled street in Lisbon at night.'),
  storyWalk: image('couple/story-walk', [400, 720], 4 / 5, 'Alexander and Isabelle arm in arm on a busy cobbled street in Porto.'),
  storyVilla: image('couple/story-villa', [400, 720], 4 / 5, 'Alexander and Isabelle leaning on a vintage convertible on a cypress-lined Tuscan road.'),
  villaIllustration: image('venue/villa-illustration', [640, 1024, 1600], 2752 / 1536, 'Pen-and-ink illustration of Villa Serafina among cypress trees and olive groves.'),
  invitationFlatlay: image('invitation/photo-strip-flatlay', [640, 1024, 1600, 2400], 2752 / 1536, 'A burgundy envelope, photo strip, dried flowers and a handwritten note sealed with ivory wax.'),
  // Dress-code inspiration (4:5).
  dressSoftFlorals: image('dress-code/soft-florals', [400, 720], 4 / 5, 'Two guests in flowing floral midi dresses on a garden path.'),
  dressSummerTailoring: image('dress-code/summer-tailoring', [400, 720], 4 / 5, 'Two guests in linen suits in olive and stone.'),
  dressEveningLayers: image('dress-code/evening-layers', [400, 720], 4 / 5, 'A couple at an evening terrace, she in a wine dress with a light wrap.'),
  // Wedding-party portraits (4:5; alt text is set per card from the member's name).
  portraitGiulia: image('wedding-party/giulia-rossi', [320, 480], 4 / 5, ''),
  portraitRafael: image('wedding-party/rafael-duarte', [320, 480], 4 / 5, ''),
  portraitFiona: image('wedding-party/fiona-oconnell', [320, 480], 4 / 5, ''),
  portraitMeera: image('wedding-party/meera-patel', [320, 480], 4 / 5, ''),
  portraitFreja: image('wedding-party/freja-sorensen', [320, 480], 4 / 5, ''),
  portraitKenji: image('wedding-party/kenji-nakamura', [320, 480], 4 / 5, ''),
  portraitJulien: image('wedding-party/julien-moreau', [320, 480], 4 / 5, ''),
  portraitArjun: image('wedding-party/arjun-patel', [320, 480], 4 / 5, ''),
  portraitLucia: image('wedding-party/lucia-castellano', [320, 480], 4 / 5, ''),
  portraitMateo: image('wedding-party/mateo-castellano', [320, 480], 4 / 5, ''),
  portraitMargaret: image('wedding-party/margaret-hartley', [320, 480], 4 / 5, ''),
  portraitRichard: image('wedding-party/richard-hartley', [320, 480], 4 / 5, ''),
  portraitClara: image('wedding-party/clara-whitmore', [320, 480], 4 / 5, ''),
  portraitAstrid: image('wedding-party/astrid-sorensen', [320, 480], 4 / 5, ''),
  portraitTobi: image('wedding-party/tobi-okafor', [320, 480], 4 / 5, ''),
  ivyHedge: image('letter/ivy-hedge', [480, 800], 793 / 1014, ''),
} satisfies Record<string, ResponsiveImageAsset>;

export type MediaKey = keyof typeof media;

export const isMediaKey = (key: string | undefined): key is MediaKey => !!key && key in media;

export const envelopeVideo = {
  mp4: '/media/envelope/envelope-opening.mp4',
  /** Playing time of the web video (retimed by scripts/optimize-assets.mjs). */
  durationSeconds: 6,
  /** Playing time of the original animation in assets-source. */
  sourceDurationSeconds: 190 / 24,
  posterStart: { webp: '/media/envelope/envelope-opening-start.webp', jpg: '/media/envelope/envelope-opening-start.jpg' },
  posterEnd: { webp: '/media/envelope/envelope-opening-end.webp', jpg: '/media/envelope/envelope-opening-end.jpg' },
  /** Cropped video frame size (see scripts/optimize-assets.mjs). */
  aspectRatio: 1000 / 900,
  /** Background colour of the video set, so the stage blends seamlessly. */
  backdrop: '#E4E2D8',
} as const;

/** The couple's ivory wax seal (transparent). See scripts/optimize-assets.mjs. */
export const waxSealImage = {
  base: '/media/envelope/wax-seal',
  widths: [160, 320, 480],
  aspectRatio: 1312 / 1588,
} as const;
