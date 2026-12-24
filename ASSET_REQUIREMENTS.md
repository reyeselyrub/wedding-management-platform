# Asset requirements — opening sections redesign

This file lists every photograph the redesigned opening sections (envelope → letter → welcome → countdown → our song → where & when) still need, and every illustration that already exists as code so you don't need to generate it.

## How to replace a placeholder

Each missing photograph has a **photo slot** in `src/config/assetSlots.ts`. A slot reserves the final position, aspect ratio and crop, so swapping the image never changes the layout.

1. Save the file under the **suggested filename** in `assets-source/`.
2. Run `npm run assets:optimize` (writes AVIF, WebP and JPEG sizes to `public/media/`).
3. In `src/config/assetSlots.ts`, set `ready: true` on that slot.

In the browser, each slot carries `data-asset-slot="<Asset ID>"` and `data-asset-state="final | interim | placeholder"`, so you can check which ones are still temporary.

**Status: all photo slots are filled.** A-01 (ivy façade), A-02 (photo-booth ring photo) and A-03 (Villa Serafina on its hillside) are the couple's own photographs and are installed (`ready: true`). The wedding-party portraits, love-story photos and dress-code inspiration images are installed too (see *Supplied by the couple*). No placeholders remain on the guest site.

**Consistency rule for every prompt.** Alexander: late 20s/early 30s, dark wavy hair, clean-shaven, warm smile. Isabelle: late 20s, long dark-brown hair, olive skin, soft features. Match the existing garden portrait (`assets-source/couple/garden-portrait.jpg`). If your tool supports reference images, attach that portrait and the photo strip in `assets-source/invitation/photo-strip-flatlay.jpg`. Never use photographs of a different couple.

---

## A-01 · Dark garden foliage (letter scene backdrop)

> **Done:** the couple's photograph (ivy-covered villa façade, 2752 × 1536) is installed as `assets-source/letter/ivy-facade.jpg` and the slot is `ready`. Because it is a bright daytime photo, the site deepens it with a soft wine-tinted dusk overlay (`.backdropPhoto` / `.backdropScrim` in `InvitationLetter.module.css`) so the stationery stays the brightest thing on screen. To swap it later, replace the file and run `npm run assets:optimize`.

| | |
| --- | --- |
| **Asset ID** | `A-01-letter-ivy-facade` |
| **Suggested filename** | `assets-source/letter/ivy-facade.jpg` |
| **Section** | Letter scene I (right after the envelope opens), full-bleed background |
| **Description** | A pale limestone Italian or Parisian townhouse façade almost completely covered in dense green ivy and climbing vines. Tall shuttered windows and a wrought-iron balcony are partly visible at the top; the lower two-thirds is a soft wall of leaves. No people, no signage, no cars. Overcast, even light. The centre must be calm, because two stationery cards sit on top of it. |
| **Aspect ratio** | 16:10 landscape (cropped with `object-fit: cover`, so it also works on portrait phones; keep the centre 60% free of strong detail) |
| **Pixel dimensions** | 2400 × 1500 minimum (optimised to 768 / 1280 / 1920 wide) |
| **Format** | JPEG (high quality); the pipeline creates AVIF and WebP |
| **Transparent background** | No |
| **Composition** | Architecture in the top 25%, ivy filling the rest. Slightly soft focus, like a background plate. |
| **Palette** | Deep ivy greens, warm stone grey, a hint of cream. No saturated flowers. |
| **Animated** | Yes, gentle scroll parallax (moves about 6% of scroll). Turned off under reduced motion. |
| **Essential?** | Optional (the interim hedge crop works) |
| **Replaces** | `<PhotoSlot slot="letterIvyFacade">` in `src/sections/envelope/InvitationLetter.tsx` |
| **Prompt** | *"Editorial photograph of an elegant old European stone townhouse façade overgrown with lush dark green ivy and climbing vines, tall wooden shuttered windows and a wrought-iron balcony at the top of the frame, the lower two-thirds a dense soft wall of ivy leaves, overcast diffused daylight, muted greens and warm limestone, shallow depth of field, calm empty centre, no people, no text, 16:10, high resolution, film photography look."* |

## A-02 · Couple photograph (striped photo card)

> **Installed.** The couple's photo-booth photograph (1792 × 2400) is at `assets-source/letter/photobooth-ring.jpg`; the optimiser crops it to 4:5 and writes 400/720 px AVIF/WebP/JPEG. To swap it, replace that file and run `npm run assets:optimize photobooth`.

| | |
| --- | --- |
| **Asset ID** | `A-02-letter-couple-photo` |
| **Suggested filename** | `assets-source/letter/photobooth-ring.jpg` |
| **Section** | Letter scene I, the striped scalloped card, shown as a white-bordered print |
| **Description** | A playful black-and-white photo-booth picture of Alexander and Isabelle just after the engagement. Alexander hugs Isabelle from behind with an exaggerated, delighted open-mouthed expression; Isabelle laughs and holds her left hand up to the camera to show her engagement ring. Plain pleated photo-booth curtain behind them. |
| **Aspect ratio** | 4:5 portrait |
| **Pixel dimensions** | 1200 × 1500 (optimised to 400 / 720 wide) |
| **Format** | JPEG, shown as supplied (colour or black-and-white). |
| **Transparent background** | No |
| **Composition** | Both faces in the upper 60%; the ring hand clearly visible, centre-right; tight framing like a real booth strip frame. |
| **Palette** | Black and white with slightly lifted blacks and soft grain (vintage booth print). |
| **Animated** | Yes. The card slides out from behind the lace letter when the scene opens. |
| **Essential?** | Essential · **installed** |
| **Replaces** | `<PhotoSlot slot="letterPhotobooth">` in `InvitationLetter.tsx` |
| **Prompt** | *"Vintage black-and-white photo booth photograph of a happy engaged couple, the man (dark wavy hair, clean-shaven) hugging the woman (long dark brown hair) from behind with a comically surprised open-mouthed expression, the woman laughing and holding her left hand up to the camera to show her engagement ring, pleated photo booth curtain background, flash lighting, film grain, 4:5 portrait, authentic 1960s photo-booth print look."* Use the garden portrait as a face reference. |

## A-03 · Villa Serafina on its hillside (Where & when)

| | |
| --- | --- |
| **Asset ID** | `A-03-venue-villa-hillside` |
| **Suggested filename** | `assets-source/venue/villa-hillside.jpg` |
| **Section** | Where & when, the photograph inside the lace band, beside the address card |
| **Description** | A wide photograph of a large Tuscan stone villa with terracotta roofs on a gentle hill, framed by tall cypress trees and olive groves, rolling hills behind. It should be recognisably the same villa as the pen-and-ink illustration (`assets-source/venue/villa-illustration.jpg`): a long three-storey main house with a smaller wing on the right and a cypress-lined approach. |
| **Aspect ratio** | 16:10 landscape |
| **Pixel dimensions** | 2400 × 1500 (optimised to 640 / 1024 / 1600 wide) |
| **Format** | JPEG. The site renders it in black and white, so colour is fine. |
| **Transparent background** | No |
| **Composition** | Villa in the left-centre third, cypresses on both sides, hillside foreground in the bottom quarter. Keep the right 15% simple, because the address card overlaps it on desktop. |
| **Palette** | Shown in grayscale; the original can be warm golden-hour Tuscan tones. |
| **Animated** | Yes. It is uncovered top to bottom (clip reveal) as it scrolls into view. |
| **Essential?** | Essential · **installed** (`assets-source/venue/villa-hillside.jpg`, 2752 × 1536, colour; the section shows it in black and white) |
| **Replaces** | `<PhotoSlot slot="venueVillaPhoto">` in `src/sections/site/Celebration.tsx` |
| **Prompt** | *"Wide landscape photograph of a grand historic Tuscan stone villa with terracotta tile roofs on a gentle hillside near Montalcino, a long three-storey main house with a smaller wing to the right, tall slender cypress trees lining the approach, olive groves and rolling hills in the background, soft late-afternoon light, timeless fine-art wedding venue photography, no people, no cars, 16:10, high resolution."* (The site converts it to black and white.) |

---

## Supplied by the couple

| Asset | Source | Used in | Notes |
| --- | --- | --- | --- |
| Ivory wax seal ("I & A" with a rose, oval frame) | `assets-source/envelope/wax-seal.png` (transparent PNG, trimmed to 1312 × 1588) | Letter scene II, on the formal invitation card, above *Enter our wedding* | Served as AVIF/WebP with a compressed PNG fallback at 160/320/480 px (`public/media/envelope/wax-seal-*`) through `components/ornaments/WaxSealImage.tsx`. A soft drop shadow lets the ivory wax stand out on ivory paper. To change it, replace the PNG and run `npm run assets:optimize`. |
| Ivy-covered villa façade | `assets-source/letter/ivy-facade.jpg` (2752 × 1536) | Letter scene backdrop (A-01) | Shown dimmed with a wine dusk overlay so the cards stay the focus. |
| Photo-booth ring photo | `assets-source/letter/photobooth-ring.jpg` | Striped photo card (A-02) | See A-02. |
| Villa Serafina on its hillside | `assets-source/venue/villa-hillside.jpg` | Where & when (A-03) | See A-03. |
| Love-story photos: Lisbon café at night, Porto street, Siena road with the convertible | `assets-source/couple/story-kiss.jpg`, `story-walk.jpg`, `story-villa.jpg` (1792 × 2400) | Our story, chapters 1–3 (polaroid prints) | Cropped to 4:5 at 400/720 px. These replace the crops that used to be cut from the photo-strip flat-lay. Chapter 4 (The Proposal) keeps the garden oval. |
| Dress-code inspiration: soft florals, summer tailoring, evening layers | `assets-source/dress-code/*.jpg` (1792 × 2400) | Dress code, the three inspiration cards | Cropped to 4:5 at 400/720 px; keys `dressSoftFlorals`, `dressSummerTailoring`, `dressEveningLayers` in `src/config/media.ts`, set as `imageKey` in `wedding.config.ts`. |
| Wedding-party portraits (15 people) | `assets-source/wedding-party/<first-last>.jpg` (2048 × 2048) | Wedding party, every card | Cropped to a 4:5 head-and-shoulders frame at 320/480 px (`portrait<FirstName>` keys). Each member's `portraitKey` is set in `wedding.config.ts`. The two parents cards name a couple, so they use `portraitKeys` (two portraits, in name order) and show two overlapping cameo ovals. To replace one, overwrite the file with the same name and run `npm run assets:optimize wedding-party`. |

---

## Optional future assets

These are drawn in SVG or CSS today and look finished. Supply them only if you want a photographic version later; no slot exists for them yet.

| Idea | Where | Notes |
| --- | --- | --- |
| Scanned antique lace (ivory, transparent PNG) | Letter scene I lace border | The current lace is an SVG eyelet pattern plus an embossed garland. |
| Pressed gypsophila / rose scans (transparent PNG) | Letter, welcome, cards | Currently `PressedFlower` SVGs. |

---

## Original illustrations already in the project (don't generate these)

All of these are code: transparent, resolution-independent, themeable, and animatable on their own.

| Illustration | Component | Used in |
| --- | --- | --- |
| Fan-lace trim (scallops, spokes, eyelets, picots), any colour, repeats at any width | `components/ornaments/LaceTrim.tsx` | Where & when lace band (dark); lace peeking from behind the flat-lay (ivory) |
| Eyelet lace field with rosettes (CSS + inline SVG tile) | `sections/envelope/InvitationLetter.module.css` (`.lace`) | Letter scene I lace border |
| Embossed lace garland (rosette + scrolling leaves) | `LineArt.tsx` → `LaceGarland` | Top and bottom of the lace letter |
| Scalloped edge on all four sides (CSS mask utility) | `ornaments/stationery.module.css` → `.scallop` | Wine letter card, ivory lace, striped photo card |
| Deckled (torn) paper edge | `stationery.module.css` → `.deckle` | Formal invitation card, welcome note |
| Photographic print border, photo corners, washi tape | `stationery.module.css` → `.print`, `.corners`, `.tape` | Photo-booth print, flat-lay |
| Illustrated postage stamp (perforated, engraved cypress vignette) with circular postmark and wavy cancel lines | `ornaments/IllustratedStamp.tsx` | Striped photo card; desk beside the envelope |
| Long-stemmed rose line drawing (two blooms, leaves, thorns), draws itself in | `LineArt.tsx` → `RoseLineArt` | Where & when |
| Interlocking wedding bands with solitaire | `LineArt.tsx` → `WeddingRings` | "The vows" card |
| Champagne coupes in a toast | `LineArt.tsx` → `ChampagneCoupes` | "The party" card |
| Calligraphic flourish with heart | `LineArt.tsx` → `Flourish` | Envelope header, Our Song card |
| Hand-drawn heart | `LineArt.tsx` → `HandDrawnHeart` | Photo card, welcome caption, countdown card |
| Striped stationery / record-sleeve wallpaper (CSS) | `MusicPlayer.module.css`, `InvitationLetter.module.css` | Our Song background, photo card |
| Record sleeve | `MusicPlayer.tsx` (`.sleeve`) | Behind the turntable |
| Tear-off calendar leaves with punched holes | `Countdown.module.css` | Countdown units |
| Sepia placeholder art (engraved hillside, cameo silhouettes) | `components/media/PhotoSlot.tsx` | Any slot without an image |
| *Existing before the redesign:* wax seal SVG (now only on the approved RSVP section and the RSVP page; the opening uses the couple's photographed seal), monogram, botanical sprigs (olive, cypress, fern), pressed rose and gypsophila, silk ribbon, postage-stamp label, divider | `components/ornaments/*` | Reused throughout |
