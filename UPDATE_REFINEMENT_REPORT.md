# "Update" refinement report

A targeted refinement and bug-fixing pass on the existing site. Nothing was rebuilt; typography, colours, wedding information, RSVP, backend and dashboard code are untouched.

**About the PDF.** The eight-page "Update" PDF never reached this thread (the only PDF on file is the earlier 3-page sketch). This work follows the detailed written brief that accompanied it, section by section. Anything shown only in the PDF's pictures and not in the text may still need a pass.

Before/after screenshots are in `update-report/screenshots/` in the project files (`p1-…` to `p8-…` follow the PDF pages; each image has BEFORE on the left and AFTER on the right, at 1440 px desktop and 390 px phone).

## Page-by-page checklist

### Pages 1–2 · Closed envelope
- [x] **Your ivory wax seal PNG replaces the filmed seal.** The seal in the video is not yours, so your PNG (the approved file, pixel-identical, transparent, untouched colour and texture) is laid exactly over it. While the video plays it follows the filmed seal frame by frame as the flap lifts and folds back, then fades as the seal turns edge-on (see `SEAL_TRACK` in `EnvelopeIntro.tsx`, measured from the video). Guests only ever see your seal.
- [x] **"FOR Our family & friends" removed** from the envelope face. Personal invitations still greet the household by name in the letter ("Dear Sophia & Daniel,").
- [x] **Decorative illustrations replaced** with approved assets: the stamp + postmark + cancellation composition (top right) and the curved tulip stem and bud (bottom left). As before they only appear on wide screens, so the envelope is never crowded on phones (and phones no longer download them).
- [x] **Animation is exactly 6.0 seconds.** All 190 original frames are kept and shown at 31.67 fps instead of 24 fps: the same fluid motion, 1.32× faster, with the full ending intact (nothing cut). The optimisation script does this automatically (`durationSeconds: 6`). The file also got smaller (1.19 MB → 1.02 MB).
- [x] **Burgundy, lace, paper texture and envelope look unchanged.** Same video and poster frames.
- [x] **Visible throughout on mobile.** Checked at 320, 390, 768, 1024 and 1440 px: the envelope and the letter rising out of it stay inside the frame. The very tip of the opening flap fades into the top edge for a fraction of a second, as it did before, because the flap rises above the top of the original film.

### Pages 2–3 · Opened envelope
- [x] **Couple photo replaced with a temporary placeholder** at the exact 4:5 ratio, labelled "Couple photo · placeholder" (slot `A-02-letter-couple-photo`). The forced black-and-white filter is gone, so your new photo will show as supplied.
- [x] **Foliage background replaced with your photograph** (the ivy-covered villa façade, full 2752 × 1536 resolution, served as sharp AVIF/WebP/JPEG at 768 / 1280 / 1920 px, so no pixelation). It's a bright daytime photo, so it is muted slightly and given a soft wine-tinted dusk overlay that keeps the evening mood and lets the stationery read clearly. It's framed toward the ivy, and the parallax is unchanged.
- [x] **Approved postal assets integrated.** The engraved Montalcino stamp replaces the old drawn stamp on the burgundy card (the stamp is designed to work on wine). The circular postmark is struck over the lace letter's top-right corner, on light paper only, as the board specifies.
- [x] **Approved botanical:** the curved tulip stem now climbs the lace letter's left margin, replacing the gypsophila sprig.
- [x] **"Turn the Page" removed.** The letter screen is now slightly shorter than the window, so the top of the formal invitation peeks in below it. A quiet "Scroll" cue matching the hero's sits at the bottom. Keyboard users press Tab once to reach "Enter our wedding".
- [x] **Stationery, letter, typography, scallops and burgundy card preserved.**
- [x] **Enter our wedding works.** On the formal card, the pressed rose was replaced by the approved open tulip, as the board recommends.

### Page 4 · Enter Wedding transition (bug fix)
**What caused it.** The letter is a long page, so you press "Enter our wedding" while scrolled far down it. The site was mounted as a fixed layer under the fading letter. After 0.9 s it was put back into the page and the window was scrolled to the top. Four things went wrong at that moment:
1. For a frame or two the site was drawn at the letter's old scroll position, which shows the middle of the site (the wine Welcome section, ribbon and countdown). This was the visible flash.
2. The page has `scroll-behavior: smooth`, so the jump to the top became a visible glide up through Welcome to the hero.
3. The header and the hero's parallax were measuring the letter's scroll position while hidden, so the header flipped from solid to transparent and the hero photo shifted.
4. React's lazy loading could suspend for a moment and show the "Unfolding the details…" loading screen. This was most visible with reduced motion.

**What I changed** (in `GuestSitePage.tsx`). When you press Enter, the letter is pinned exactly where it is (fixed, offset by the scroll position). The window jumps instantly to the top in the same frame, before anything is painted, and the site is laid out normally underneath from its very first frame. The letter then dissolves over a hero that is already in its final position. The site code is confirmed loaded before the transition starts and is rendered directly, so no loading screen can appear. The hero photo is preloaded while the guest reads the letter. No delay was added. The filmstrip `p4-enter-wedding-transition-390.jpg` shows the old flash at about 0.9–1.3 s and the continuous new transition.

### Page 4 · Welcome letter
- [x] The pink ribbon across the venue card and letter is removed.
- [x] The old pressed flower is replaced by the approved open tulip. On phones it sits on the note's right corner, so it never covers the sketch caption.
- [x] On phones the note used to cover the handwritten caption ("Villa Serafina, Montalcino"). It now overlaps the sketch's edge only slightly, so the caption is readable. The desktop layout is unchanged.

### Pages 4–6 · The Proposal
- [x] **Heavy shadow replaced** with a very light, close paper shadow.
- [x] **Rectangular shadow edges removed.** The cause was the scroll "uncover" animation, which clipped each photo to its own rectangle and so cut the shadow off in a straight line. The clip now extends past the photo, so shadows and tilted corners are never cut. This also fixes the same hard edge under the other Love Story prints and the villa photo.
- [x] **Spacing:** the empty space between the Proposal and Where & when is about 90 px shorter on desktop (two full section paddings used to be stacked there), with proportionally less on phones. Nothing else in Our Story changed.

### Page 6 · Where & when
- [x] The separate "map buttons tab" that looked like a cropped screenshot is gone. The directions are now part of the address card: a hairline rule, a "Directions" label, and two identical full-size buttons (44 px touch targets). They sit side by side when there is room and stack neatly when there is not.
- [x] Destinations unchanged (verified: the same Google Maps and Apple Maps URLs, still opening in a new tab).
- [x] Lace band, villa photo slot and rose drawing untouched.

### Pages 6–7 · The Ceremony and The Reception
- [x] The burgundy striped border on top of the Reception card is removed.
- [x] The pressed rose between the cards is replaced by the approved tulip bud.
- [x] Card structure, numerals, typography, content and colours preserved.

### Pages 7–8 · Order of the Day
- [x] **Rebuilt the timeline grid.** Time, icon and text each have their own column, shared by every row (CSS subgrid). The time column is as wide as the longest time, so "10:30 PM" can never run under a circle. The connecting line is drawn per row, through each circle's centre.
- [x] **Small phones (under 480 px):** the time moves above the title, next to the icon, so nothing is squeezed.
- [x] Automated check at 320, 390, 768, 1024 and 1440 px: no time, icon or title boxes overlap, and no time label is clipped.
- [x] The approved **rings**, **sparkler** and **waltzing couple** icons replace the old ones. The arrival, cocktail, dinner and music icons are unchanged.

### Page 8 · Registry
- [x] The approved plane icon replaces the old one. Nothing else changed.

## Round 3 · Small ornaments, RSVP seal, logo

- **Leftover sprigs replaced with approved botanicals.** Countdown card corner: the fern is now the approved curved tulip stem (tucked top-left on phones so it never sits behind the tiles). Order of the Day, under Send-Off: the olive sprig is now the approved tulip-and-foliage divider. Section dividers (`Divider`): the gold line ornament is now the same approved divider. Porto photo: the gypsophila is now the approved tulip bud. Demo hub page: olive replaced with the tulip bud. (Contact & calendar keeps its cypress tree, which is a scene illustration, not a sprig.)
- **Real wax seal.** The drawn "A I" seal in the RSVP callout ("Will you join us?") and on the RSVP confirmation page is replaced by the same photographed ivory wax-seal PNG used on the closed envelope (`WaxSealImage`, AVIF/WebP/PNG). No RSVP logic touched.
- **New logo.** The monogram is redrawn as a double-ring seal with outlined Cormorant Garamond "A" and "I" joined by an italic ampersand ("A&I"), so it reads cleanly at 32 to 36 px. Large sizes (footer) add a small tulip bud and leaves under the letters. It is used in the header (36 px), footer and the favicon (wine disc, ivory letters). Letters are vector paths, so the logo renders identically on every device without waiting for fonts.
- Files: `src/components/ornaments/{Monogram.tsx,Divider.tsx,ornaments.module.css}`, `src/config/approvedArt.ts`, `src/assets/approved/tulip-foliage-divider.svg`, `src/sections/site/{Countdown,Schedule,LoveStory,RsvpCallout,SiteHeader}.tsx` and their CSS modules, `src/pages/{RsvpPage,DemoHubPage}.tsx` (+ CSS), `public/favicon.svg`.
- Checked at 320, 390 and 1440 px; `tsc -b` and `npm run build` pass. Before/after: `update-report/screenshots/r3-*.jpg`.

## Approved assets used (exact files)
All are copied unchanged from `asset-collection/` into `src/assets/approved/`, registered once in `src/config/approvedArt.ts`, and rendered by one component, `<ApprovedArt name="…" />`. Each file keeps its own proportions, and the browser reserves its space before it loads.
- Wax seal: the approved PNG, served through the existing `WaxSealImage` (AVIF/WebP/PNG). It is a pixel-identical crop of `seal/wax-seal-ivory.png`.
- Tulips: open, bud, curved stem. Postal: stamp, circular postmark, composition.
- Icons: the four approved paths from `icon-paths.json`, in `Icon.tsx`.
- `tulip-bouquet.svg` and `postal-cancellation-lines.svg` are registered for later use but not placed. No new decorative art was generated.

## Modified files
- `src/sections/envelope/EnvelopeIntro.tsx` and `.module.css` (seal overlay and tracking, addressee removed, desk assets)
- `src/sections/envelope/InvitationLetter.tsx` and `.module.css` (placeholder, postal assets, stem, Turn the page removed, peek and scroll cue, tulip on the formal card)
- `src/pages/GuestSitePage.tsx` and `.module.css` (Enter Wedding transition fix, hero preload)
- `src/sections/site/Welcome.tsx` and `.module.css` (ribbon removed, tulip, mobile caption)
- `src/sections/site/LoveStory.module.css` (oval shadow, spacing)
- `src/sections/site/Celebration.tsx` and `.module.css` (directions in the address card, stripe removed, tulip bud)
- `src/sections/site/Schedule.module.css` (timeline grid)
- `src/components/ui/Icon.tsx` (four approved icons)
- `src/styles/motion.css` (uncover clip no longer cuts shadows; reduced motion also cancels animation delays)
- `src/components/ornaments/WaxSealImage.tsx` (optional `priority` and `sizes`)
- `src/components/media/ResponsiveImage.tsx` (exports `srcSet` for the preload)
- `src/config/media.ts` (video durations), `src/config/assetSlots.ts` (A-01 photo ready, A-02 placeholder)
- `assets-source/letter/ivy-facade.jpg` and `public/media/letter/ivy-facade-*` (your foliage photo)
- **New:** `src/config/approvedArt.ts`, `src/components/ornaments/ApprovedArt.tsx`, `src/assets/approved/*.svg`
- `public/media/envelope/envelope-opening.mp4` (6.0 s), `scripts/optimize-assets.mjs` (retiming step)
- `ASSET_REQUIREMENTS.md` (A-01 and A-02 notes), this report

## Verification
- **Widths:** 320, 375, 390, 768, 1024 and 1440 px. No horizontal scrolling on the envelope, letter or site at any width. No console errors.
- **Flow (personal invitation `/invite/demo-sophia`):** open envelope (about 6.3 s from click to letter, including the fade), personal greeting, Tab → "Enter our wedding" → Enter → site at the very top, RSVP link, maps links and registry links unchanged.
- **Reduced motion:** the envelope opens straight to the letter, Enter goes straight to the hero with no loading screen, and the hero text no longer waits for its animation delay.
- **Production build** (`tsc` + `vite build`) passes. The guest-site JavaScript grew by about 0.5 KB gzipped. Desktop envelope decorations add about 80 KB gzipped of SVG (lazy, and never loaded on phones). The envelope video is 165 KB smaller.

## Photo slots (all installed)
| Slot | Shows now | Source file |
| --- | --- | --- |
| A-01 letter backdrop | Your ivy façade photo | `assets-source/letter/ivy-facade.jpg` |
| A-02 couple photo (striped card) | Your photo-booth ring photo | `assets-source/letter/photobooth-ring.jpg` |
| A-03 villa photo (Where & when) | Your Villa Serafina photo, in black and white | `assets-source/venue/villa-hillside.jpg` |

## Round 4 · Your photographs
- Wedding party: all 15 portraits installed (oval frames, 4:5 head-and-shoulders crop). Each parents card names a couple, so it now shows both portraits as two overlapping cameo ovals; names and roles are unchanged.
- Our story: Lisbon, Porto and Siena chapters now use your new photos (4:5 polaroids), replacing the crops from the photo-strip flat-lay. The Proposal keeps the garden oval.
- Dress code: the three inspiration cards show your soft florals, summer tailoring and evening layers photos instead of placeholders.
- Letter: the photo-booth ring photo fills the striped card (A-02). Where & when: the villa hillside photo fills A-03 (the section's existing black-and-white treatment is kept).
- Files: `assets-source/{wedding-party,dress-code,couple,letter,venue}/…`, `public/media/{wedding-party,dress-code,couple,letter,venue}/…`, `scripts/optimize-assets.mjs`, `src/config/{media,assetSlots,wedding.config}.ts`, `src/types/wedding.ts` (optional `portraitKeys`), `src/sections/site/WeddingParty.tsx` + CSS, `ASSET_REQUIREMENTS.md`.
- Checked at 390 and 1440 px: no horizontal overflow, no console errors; `tsc -b` and `npm run build` pass.

## Open items and limitations
- The PDF itself was not received. If it shows anything beyond the written brief, send it and I'll fold it in.
- For one or two frames, as the flap passes vertical, a hair-thin edge of the filmed seal can show after your seal fades. It is far too thin to read as a seal.
