# Redesign report: opening sections (envelope → Where & when)

## Scope and boundary

The guest page renders in this order: **Envelope → Letter → Hero → Welcome → Countdown → Our Song → Divider → Our Story → Where & when (Vows and Reception)** → Order of the day → Dress code → Travel → Registry → Divider → Wedding party → RSVP → FAQ → Contact/Calendar → Footer.

- **Redesigned:** Envelope (lightly), Letter (rebuilt as two scenes), Welcome, Countdown, Our Song, Where & when (the ceremony and reception section, `Celebration.tsx`).
- **Kept as is on purpose:** Hero (the sketch shows it unchanged), and Our Story ("perfect, keep it").
- **Frozen (approved):** everything from *Order of the day* (`#schedule`) to the footer.

## How each composition in the sketch was interpreted

| Sketch | Implementation |
| --- | --- |
| Envelope with "A love letter from" header and Open Invitation button | Video, crop, timings and fallbacks are untouched. Added a calligraphic flourish under the names. On wide screens, a postage stamp with postmark, a pressed sprig and a fern lie on the "desk" around the envelope, clear of the video frame. |
| Lace-bordered "Dear friends" card + striped scalloped photo card on an ivy façade | **Letter scene I.** A wine card with scalloped edges holds an ivory eyelet-lace layer (SVG rosette net and embossed garlands) and a white note: personal greeting, the three opening lines written in ink, and the RSVP deadline from config. The striped photo card holds a photo-booth print. It starts tucked behind the letter and slides out. The whole spread sits on an ivy backdrop with gentle parallax. |
| QR code + "For more info" on the striped card | **Changed:** a QR code on a website the guest is already reading has no job to do, so that space holds the wedding date in tracked caps and an illustrated postage stamp with a postmark. |
| Tilted photo-strip flat-lay + formal names card with seal and Enter button | **Letter scene II.** The existing flat-lay photo is cropped to the strip and note and mounted as a tilted print with photo corners, washi tape and ivory lace peeking from underneath. The formal card (deckled edge, pressed rose) overlaps it and keeps the wording and *Enter our wedding* button, with the couple's own photographed ivory wax seal (transparent image) in place of the drawn seal. A *Turn the page* button links the two scenes and moves focus to the names. |
| Hero | Unchanged, matching the sketch. |
| Villa sketch beside the "Dear friends" note on deep wine | **Welcome.** The pen-and-ink villa now sits here on a sheet of drawing paper with a script caption. The personal note (deckled, pressed rose) overlaps it, and the silk ribbon runs across the sketch and under the note. Seats, RSVP status and links are unchanged. |
| Countdown card on the same deep-wine band, fern in the corner | **Countdown.** Continues the wine spread as a stitched parchment card. The units are tear-off calendar leaves with punched holes at alternating angles. The fern draws itself in. |
| Tilted turntable on a white mat beside an ivory "Our Song" card, striped plum wallpaper | **Our Song.** Plum-striped wallpaper, the existing turntable on a white mat tilted −5°, and a wine record sleeve behind it that slides out a little while the record plays. The vinyl spin is still tied to playback. The copy sits on an ivory card. Every control is the same element as before. |
| "Where & when" header band, black fan lace, villa photo + address card + map buttons tab, rose line drawing | **Where & when.** The header is unchanged. Below it, a linen band edged top and bottom with fan lace (SVG) holds a black-and-white villa photograph (placeholder slot A-03), the address card overlapping it, and a map-buttons tab tucked beneath. A rose line drawing draws itself in at the corner. |
| (Vows and party cards are not in the sketch) | Restyled in the same language: a fine-line illustration on each (wedding bands for the vows, champagne coupes for the party), a large italic roman numeral as a watermark, a striped band on the party card, slight opposite tilts, and a pressed rose tucked between them. All content and lists are the same. |

## Existing assets reused

Envelope video and posters (unchanged); garden portrait (hero, plus an ivy-hedge crop used as the interim letter backdrop); photo-strip flat-lay (letter scene II); photo-booth kiss frame (interim photo-booth print); villa illustration (moved to Welcome); demo waltz; WaxSeal, PressedFlower, Botanical, Ribbon and PostageStamp components.

## New original SVG/CSS illustrations

LaceTrim (fan lace), eyelet lace field, LaceGarland, scalloped-edge mask, deckled edge, print, photo corners, washi tape, IllustratedStamp + postmark, RoseLineArt, WeddingRings, ChampagneCoupes, Flourish, HandDrawnHeart, striped wallpaper, record sleeve, calendar leaves, and sepia placeholder art. Details are in `ASSET_REQUIREMENTS.md`.

## Missing photography

A-01 ivy façade (interim in place), A-02 photo-booth with ring (interim in place), A-03 Villa Serafina hillside photo (**placeholder**). Specs and prompts are in `ASSET_REQUIREMENTS.md`. Each slot reserves its final aspect ratio, so swapping in an image never moves the layout.

## Responsive decisions

- **Letter scene I:** on phones the cards stack, and the photo card overlaps the lace letter's footer from the right at +6°. From 56rem up they sit side by side and the photo card tucks behind the letter. Scallops and padding shrink below 360px.
- **Letter scene II:** the photo comes first with the formal card overlapping its lower edge; from 60rem the two sit side by side.
- **Welcome, Our Song, Where & when:** each stacks with deliberate overlaps (the note over the sketch, the address card over the photo, the record sleeve behind the mat) rather than plain shrinking.
- **Envelope:** the desk stationery only appears from 64rem wide and 40rem tall, so the video is never crowded or cropped.

Tested at 320, 375, 390, 430, 768, 1024 and 1440 px.

## Animations

Most are one-shot and tied to the story:

- The letter rises.
- The photo card slides out from behind it.
- The stamp settles.
- The opening lines are written in ink.
- The flat-lay rises and the formal card unfolds.
- The sketch is uncovered.
- The note unfolds.
- The fern, rose, rings and coupes draw themselves in.
- The villa photo is uncovered.
- The record sleeve slides with playback.

The only ongoing motion is slow ribbon and sprig sway (existing) and three gentle nudges on *Turn the page*. Parallax runs only on the letter backdrop. There is no scroll hijacking. Under reduced motion everything appears immediately; this was tested.

## Functionality preserved (automated checks, all passing)

Personalised envelope name; envelope → letter → site flow; skip animation; the session remembers the envelope was opened; personal greeting and RSVP deadline; keyboard path (Tab to *Turn the page*, focus moves to the names, Enter opens the site); reserved seats; personal RSVP link; the public "Dear friends" variant; live countdown ticking; music play, pause, mute and volume, with the vinyl spinning in sync; map links; vows and party cards; no console errors. Checked at 390 and 1440, and at 375 with reduced motion.

## Approved sections: verification

The approved sections (`#schedule` through the footer, 10 elements) were screenshotted in the original build and the redesigned build at all 7 widths, with the clock frozen and the content above removed so both start at the same pixel. **70 of 70 screenshots are pixel-identical**, and every section's measured size matches to three decimal places. The same check confirms *Our Story* is unchanged. Shared code changes are additive only: new tokens, and an optional `asset` prop on `ResponsiveImage`.

## Performance

- Guest-site CSS grew from about 32 KB to 38 KB, and the main JS grew by about 7 KB gzipped.
- Illustrations are inline SVG or CSS, so they need no image requests.
- The letter backdrop is a 69 KB AVIF; the photo-booth interim is 12 KB.
- Images keep AVIF/WebP/JPEG srcsets and lazy loading. The video still loads only when the browser is idle.

## Known limitations

- A-03 is a placeholder until you supply the villa photograph. A-01 and A-02 use interim crops; the hedge crop is soft when stretched across very wide screens, which is partly hidden by a slight blur.
- The postmark text on the stamp is only partly legible, on purpose, like a real cancellation.
- The extra paper texture behind the frozen sections lines up a few pixels differently because the content above changed height. It is random paper noise, so the difference is not visible.
