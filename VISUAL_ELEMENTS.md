# Visual Elements Reference Guide

Complete source-verified inventory of every visual element across the **Alexander & Isabelle** public wedding invitation website, organized by section. All CSS class names, component names, file paths, asset paths, properties, and responsive breakpoints are taken directly from the current codebase.

> **Important Note on CSS Modules:** Class names shown below (e.g., `.stage`, `.laceCard`, `.seal`) are the authored source identifiers inside each `*.module.css` file. Vite hashes them at build time (e.g., `_stage_abc12_1`). Global helper classes (`.eyebrow`, `.script`, `.container`, `.skip-link`, `.visually-hidden`, `.reveal`, `.draw-in`) are defined without hashing in `src/styles/`.

---

## Table of Contents

1. [Global Design Tokens, Palette, Typography, Textures & Animations](#1-global-design-tokens-palette-typography-textures--animations)
2. [Shared Stationery, Ornament & Media Primitives](#2-shared-stationery-ornament--media-primitives)
3. [Phase 1 — Envelope Intro (`EnvelopeIntro`)](#3-phase-1--envelope-intro-envelopeintro)
4. [Phase 2 — Personalized Invitation Letter (`InvitationLetter`)](#4-phase-2--personalized-invitation-letter-invitationletter)
5. [Guest Site Shell & Navigation (`GuestSitePage`, `SiteHeader`)](#5-guest-site-shell--navigation-guestsitepage-siteheader)
6. [Homepage Hero (`Hero`)](#6-homepage-hero-hero)
7. [Welcome Spread (`Welcome`)](#7-welcome-spread-welcome)
8. [Countdown (`Countdown`)](#8-countdown-countdown)
9. [Music Player (`MusicPlayer`)](#9-music-player-musicplayer)
10. [Our Story (`LoveStory`)](#10-our-story-lovestory)
11. [Where & When / Celebration (`Celebration`)](#11-where--when--celebration-celebration)
12. [Order of the Day / Schedule (`Schedule`)](#12-order-of-the-day--schedule-schedule)
13. [Dress Code (`DressCode`)](#13-dress-code-dresscode)
14. [Travel & Stay (`Travel`)](#14-travel--stay-travel)
15. [Registry (`Registry`)](#15-registry-registry)
16. [Section Divider & Wedding Party (`Divider`, `WeddingParty`)](#16-section-divider--wedding-party-divider-weddingparty)
17. [RSVP Callout (`RsvpCallout`)](#17-rsvp-callout-rsvpcallout)
18. [Save the Date & Coordinator Contact (`ContactCalendar`)](#18-save-the-date--coordinator-contact-contactcalendar)
19. [Questions & Answers / FAQ (`Faq`, `Accordion`)](#19-questions--answers--faq-faq-accordion)
20. [Footer (`SiteFooter`)](#20-footer-sitefooter)
21. [RSVP Page & Multi-Step Flow (`RsvpPage`, `RsvpFlow`, `RsvpSummary`)](#21-rsvp-page--multi-step-flow-rsvppage-rsvpflow-rsvpsummary)
22. [Error, Dialog, Toast, Loading & Demo Overlays](#22-error-dialog-toast-loading--demo-overlays)
23. [Approved SVG Assets & Responsive Media Inventory](#23-approved-svg-assets--responsive-media-inventory)
24. [Available / Unused Ornament Components in Repository](#24-available--unused-ornament-components-in-repository)

---

## 1. Global Design Tokens, Palette, Typography, Textures & Animations

**Files:** `src/styles/tokens.css`, `src/styles/base.css`, `src/styles/motion.css`, `src/styles/global.css`, `index.html`, `public/favicon.svg`

### 1.1 Color Tokens, Shadows, Radii & Paper Texture (`src/styles/tokens.css`)

| Element / Token | CSS Variable / Name | Value | Usage |
| :--- | :--- | :--- | :--- |
| Ivory ground | `--ivory` | `#f6f0e7` | Default page background (`--color-bg`), button text on wine |
| Deep ivory | `--ivory-deep` | `#f1e9dc` | Skeleton shimmer midpoint |
| Parchment | `--parchment` | `#e9dfd1` | Celebration, Travel, ContactCalendar, Countdown card |
| Deep parchment | `--parchment-deep` | `#ddd0bd` | Countdown calendar-leaf punched holes |
| Dusty rose | `--rose` | `#cfa9a5` | Palette accent, error toast mark |
| Soft rose | `--rose-soft` | `#e6cfca` | Selection bg, washi tape tint, dashed borders, dark-bg eyebrows |
| Wine | `--wine` | `#6f3138` | Primary brand accent (`--color-accent`), script accents, buttons |
| Deep wine | `--wine-deep` | `#4f1f25` | Primary button hover, selection ink |
| Wine ink | `--wine-ink` | `#5a262c` | Deep wine text token |
| Wine velvet | `--wine-velvet` | `#3d171b` | Welcome & Countdown deep backdrop |
| Plum | `--plum` | `#57303e` | MusicPlayer wallpaper light stripe |
| Deep plum | `--plum-deep` | `#4a2735` | MusicPlayer wallpaper dark stripe |
| Linen | `--linen` | `#e4e2d8` | Envelope backdrop, Hero desk, Celebration lace band |
| Sage | `--sage` | `#8d987b` | Secondary botanical accent, cypress, hotel top border |
| Sage ink | `--sage-ink` | `#56603f` | Accessible sage text/icon (`DressCode` leaf, sage stamp) |
| Espresso | `--espresso` | `#322b28` | Primary body text (`--color-text`), footer bg |
| Soft espresso | `--espresso-soft` | `#5b504b` | Secondary text (`--color-text-muted`) |
| Antique gold | `--gold` | `#b79a67` | Card rules, oval borders, footer monogram, flourish |
| Gold ink | `--gold-ink` | `#73592d` | Accessible eyebrow / heading text (`>= 4.6:1` on ivory & parchment) |
| White paper | `--white-paper` | `#fbf8f2` | Stationery card surface (`--color-surface`) |
| Focus ring | `--color-focus` | `#2f5d8a` | Global `:focus-visible` `2px solid`, `outline-offset: 3px` |
| Status colors | `--color-success` / `--color-warning` / `--color-danger` | `#3f6b47` / `#8a5a12` / `#9b2c2c` | RSVP status, calendar error, form validation |
| Paper grain overlay | `--texture-paper` | Inline SVG `feTurbulence` data URL (`220×220`) | Subtle grain applied to `body` and stationery cards |
| Elevation shadows | `--shadow-paper` / `--shadow-lift` / `--shadow-soft` | Multi-layer `rgb(50 43 40 / …)` | Cards, polaroids, dialogs, panels |
| Corner radii | `--radius-s` / `--radius-m` / `--radius-l` | `4px` / `8px` / `14px` | Inputs, buttons, dialogs, panels |
| Favicon | `<link rel="icon">` | `public/favicon.svg` (`64×64` circle `#6F3138`, ring `#E9DFD1`, `A & I` `#F6F0E7`) | Browser tab icon |

### 1.2 Typography & Spacing Tokens (`src/styles/tokens.css`, `src/styles/base.css`)

| Visual Element | Selector / Token | Properties |
| :--- | :--- | :--- |
| Display serif font | `--font-display` | `'Cormorant Garamond Variable', 'Cormorant Garamond', Georgia, 'Times New Roman', serif` (`h1`–`h4`, weight `500`, line-height `1.1`) |
| Body serif font | `--font-body` | `'EB Garamond Variable', 'EB Garamond', Georgia, 'Times New Roman', serif` (`body`, `--step-0`, line-height `1.6`) |
| Script calligraphy | `--font-script` / `.script` | `'Pinyon Script', 'Snell Roundhand', cursive` (weight `400`, line-height `1.2`) |
| UI sans-serif | `--font-ui` | `'Manrope Variable', Manrope, system-ui, -apple-system, 'Segoe UI', sans-serif` |
| Fluid type scale | `--step--1` to `--step-5` | `clamp(0.9rem…0.98rem)` up to `clamp(2.9rem, 2.1rem + 4vw, 6.4rem)` |
| Eyebrow label | `.eyebrow` (`base.css`) | `font-family: var(--font-ui)`, `font-size: 0.72rem`, `font-weight: 600`, `letter-spacing: 0.22em`, `text-transform: uppercase`, `color: var(--gold-ink)` |
| Page containers | `.container` / `.container-narrow` / `.container-wide` | `width: min(100% - 2 * var(--gutter), 64rem / 38rem / 80rem)`, `margin-inline: auto` |
| Skip link | `.skip-link` (`base.css`) | `position: fixed`, `left: 1rem`, `top: -4rem` (`:focus` → `top: 1rem`), `z-index: 1000`, `padding: 0.75rem 1.25rem`, `bg: var(--wine)`, `color: var(--ivory)`, `border-radius: var(--radius-m)` |
| Screen-reader-only | `.visually-hidden` (`base.css`) | `position: absolute`, `1×1px`, clipped |
| Vertical section rhythm | `--space-section` / `--gutter` | `clamp(5rem, 3.5rem + 7vw, 10rem)` / `clamp(1.25rem, 0.8rem + 2.2vw, 3rem)` |

### 1.3 Scroll Reveal & Line-Draw Animations (`src/styles/motion.css`, `src/components/ui/Reveal.tsx`)

| Visual Effect / Variant | Exact CSS Class / Selector | Keyframes / Properties | Reduced Motion (`:root[data-motion='reduced']`) |
| :--- | :--- | :--- | :--- |
| Base reveal wrapper | `.reveal` (`Reveal`) | Transitions `opacity` & `transform` (`900ms var(--ease-paper)`), `clip-path` (`1400ms var(--ease-paper)`), `transition-delay: var(--reveal-delay, 0ms)` | `opacity: 1`, `transform: none`, `clip-path: none`, `transition: none` |
| Paper rise | `.reveal[data-variant='rise']` | Hidden: `opacity: 0; transform: translate3d(0, 18px, 0)` | Shown immediately |
| Unfold card | `.reveal[data-variant='unfold']` | `transform-origin: top center`; hidden: `perspective(1200px) rotateX(-14deg) translate3d(0, calc(18px * 0.6), 0)` | Shown immediately |
| Stamp settle | `.reveal[data-variant='settle']` | Easing `--ease-settle`; hidden: `opacity: 0; transform: rotate(-6deg) scale(1.06) translate3d(0, -6px, 0)` | Shown immediately |
| Photo uncover | `.reveal[data-variant='uncover'] > *` | `--uncover-bleed: 4rem`; `clip-path: inset(-4rem -4rem calc(100% + 4rem) -4rem)` → `inset(-4rem)` | No clip-path |
| Fade | `.reveal[data-variant='fade']` | Hidden: `opacity: 0` | Shown immediately |
| SVG stroke draw-in | `.draw-in path/line/circle/ellipse` | `stroke-dasharray: 1; stroke-dashoffset: 1` → `0` over `2.4s var(--ease-paper)` | `stroke-dashoffset: 0`, `transition: none` |
| Gentle breeze sway | `@keyframes sway` | `rotate(var(--sway-from, -1.2deg))` ↔ `rotate(var(--sway-to, 1.2deg))` | `animation-duration: 0.001ms`, `iteration-count: 1` |

---

## 2. Shared Stationery, Ornament & Media Primitives

| Visual Element | Exact CSS Class | Component Name | Component File | CSS File | Asset / SVG Source | Position / Size / Rotation / Color / Visibility | Responsive Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Horizontal fan-lace trim | `.laceTrim` | `LaceTrim` | `src/components/ornaments/LaceTrim.tsx` | `src/components/ornaments/stationery.module.css` | Inline SVG data URL (`56×34` Chantilly fan tile, default `#2f2422`) | `height: var(--lace-height, clamp(22px, 2.6vw, 34px))`; `background-repeat: round no-repeat; background-size: auto 100%`; `data-direction='up'` → `transform: scaleY(-1)`; `pointer-events: none`; `aria-hidden` | Height scales fluidly via `clamp()` |
| Section-edge lace border | `.laceEdge` | `LaceEdge` | `src/components/ornaments/LaceTrim.tsx` | `src/components/ornaments/stationery.module.css` | Inline SVG data URL (`#2f2422`) | `position: absolute; left: 0; right: 0; z-index: 3`; `--lace-height: clamp(24px, 3vw, 36px)`; `data-edge='top'` → `top: 0; transform: translateY(-100%) scaleY(-1)`; `data-edge='bottom'` → `bottom: 0; transform: translateY(100%)` | Scales with `--lace-height` |
| Scalloped card mask | `.scallop` | Utility class | — | `src/components/ornaments/stationery.module.css` | CSS `mask` (rect + `radial-gradient` dots) | `--scallop: 22px` default (overridden per card); `round` repeat prevents clipped scallops | Card overrides `--scallop` at `<=22.5rem` and `>=56rem` |
| Deckled torn-paper edge | `.deckle` | Utility class | — | `src/components/ornaments/stationery.module.css` | CSS `clip-path: polygon(...)` (42-point organic rim) | Applied to `Hero` formal card and `Welcome` note card | Scales proportionally |
| Photographic print frame | `.print` | Utility class | — | `src/components/ornaments/stationery.module.css` | — | `position: relative; padding: clamp(6px, 1.4vw, 10px); background: #fdfbf7; box-shadow: 0 1px 1px rgb(40 30 26 / 0.12), 0 10px 22px -10px rgb(40 30 26 / 0.45)`; `::after` diagonal gloss gradient | Padding scales with `clamp()` |
| Paper photo corners | `.corners` | Utility class | — | `src/components/ornaments/stationery.module.css` | CSS triangle (`linear-gradient(135deg, #3b2b29 0 49%, transparent 51%)`) | `::before` at `top: 1px; left: 1px`; `::after` at `right: 1px; bottom: 1px; transform: rotate(180deg)`; `width: clamp(20px, 3.4vw, 30px); aspect-ratio: 1; z-index: 2; pointer-events: none` | Scales fluidly |
| Translucent washi tape | `.tape` | Utility class | — | `src/components/ornaments/stationery.module.css` | CSS `repeating-linear-gradient` + `conic-gradient` serrated edges | `position: absolute; z-index: 3; width: clamp(4.5rem, 12vw, 6.5rem); height: 1.6rem`; `bg: color-mix(in srgb, var(--rose-soft) 70%, transparent)`; `transform: rotate(var(--tape-tilt, -4deg))`; `pointer-events: none` | Positioned by consumer |
| Photographed ivory wax seal | `.waxSeal` / `.waxSeal img` | `WaxSealImage` | `src/components/ornaments/WaxSealImage.tsx` | `src/components/ornaments/stationery.module.css` | `/media/envelope/wax-seal-{160,320,480}.{avif,webp,png}` | `display: block`; inline `width` prop (default `104px`, aspect `1312/1588`); `img { width: 100%; height: auto; filter: drop-shadow(0 1px 1px rgb(60 40 30 / 0.28)) drop-shadow(0 5px 7px rgb(60 40 30 / 0.22)) }` | Consumer sets `sizes` / `width` |
| Approved SVG illustration | Consumer class | `ApprovedArt` | `src/components/ornaments/ApprovedArt.tsx` | Consumer module CSS | `src/assets/approved/*.svg` via `src/config/approvedArt.ts` | Decorative `<img>` (`alt=""`, `aria-hidden="true"`, `draggable={false}`), optional `flip` → `scale: '-1 1'`, `priority` → `loading="eager"` | Sized by consumer CSS |
| Tulip section divider | `.divider`, `.tulipDivider` | `Divider` | `src/components/ornaments/Divider.tsx` | `src/components/ornaments/ornaments.module.css` | `src/assets/approved/tulip-foliage-divider.svg` (`600×92`) | `display: flex; justify-content: center; margin-inline: auto; max-width: 22rem`; `.tulipDivider { width: clamp(12.5rem, 42vw, 20rem) }`; tones: gold/wine/sage | Scales fluidly |
| Perforated postage stamp | `.stamp`, `.stampInner`, `.stampValue`, `.stampLabel` | `PostageStamp` | `src/components/ornaments/PostageStamp.tsx` | `src/components/ornaments/ornaments.module.css` | CSS radial-gradient perforation mask (`--perf: 5px`) | `padding: 7px; background: var(--white-paper); transform: rotate(var(--tilt, -3deg))`; inner `min-width: 4.6rem; border: 1px solid currentColor; bg: var(--ivory)`; tones: `wine` (`--wine`), `sage` (`--sage-ink`), `rose` (`#8c5257`) | Inline block, scales with text |
| Couple monogram | Inline `<svg>` | `Monogram` | `src/components/ornaments/Monogram.tsx` | — | Inline SVG (`viewBox="0 0 64 64"`, engraved `A & I` + tulip bud) | `width={size}; height={size}` (default `72`); double circle ring + letters; `tone`: `'wine'` / `'ivory'` / `'gold'`; tulip ornament hidden when `size < 40` | Fixed per instance (`34`, `36`, `56`, `64`) |
| Calligraphic flourish | Inline `<svg>` | `Flourish` | `src/components/ornaments/LineArt.tsx` | Consumer CSS | Inline SVG (`viewBox="0 0 240 30"`, `strokeWidth={0.9}`) | Center heart + twin scrolling lines; supports `draw` stroke animation | Sized by consumer CSS |
| Hand-drawn heart | Inline `<svg>` | `HandDrawnHeart` | `src/components/ornaments/LineArt.tsx` | Consumer CSS | Inline SVG (`viewBox="0 0 40 36"`, `strokeWidth={1.2}`) | Slightly asymmetric sketched heart; supports `draw` | Sized by consumer CSS |
| Embossed lace garland | Inline `<svg>` | `LaceGarland` | `src/components/ornaments/LineArt.tsx` | Consumer CSS | Inline SVG (`viewBox="0 0 200 40"`, `strokeWidth="0.9"`) | Central dotted rosette + mirrored leafy scrolls | Sized by consumer CSS |
| Interlocking wedding rings | Inline `<svg>` | `WeddingRings` | `src/components/ornaments/LineArt.tsx` | Consumer CSS | Inline SVG (`viewBox="0 0 96 64"`) | Two interlocking bands + solitaire diamond; supports `draw` | Sized by consumer CSS |
| Toasting champagne coupes | Inline `<svg>` | `ChampagneCoupes` | `src/components/ornaments/LineArt.tsx` | Consumer CSS | Inline SVG (`viewBox="0 0 110 76"`) | Two tilted coupes + bubbles; supports `draw` | Sized by consumer CSS |
| Cypress engraving | Inline `<svg>` | `Botanical` (`variant="cypress"`) | `src/components/ornaments/Botanical.tsx` | Consumer CSS | Inline SVG (`viewBox="0 0 200 120"`) | Vertical trunk + 11 leaf arcs; supports `draw` | Sized by consumer CSS |
| Responsive image frame | `.picture`, `.img`, `.fill` | `ResponsiveImage` | `src/components/media/ResponsiveImage.tsx` | `src/components/media/media.module.css` | `/media/**.{avif,webp,jpg}` via `src/config/media.ts` | `display: block; position: relative; overflow: hidden; bg: var(--parchment)`; `img { width: 100%; height: 100%; object-fit: cover }`; `.fill` → `position: absolute; inset: 0` | Intrinsic `aspect-ratio` reserves height |
| Photo placeholder | `.placeholder`, `.placeholderArt`, `.placeholderInitials`, `.placeholderLabel` | `ImagePlaceholder` | `src/components/media/ImagePlaceholder.tsx` | `src/components/media/media.module.css` | Inline `Botanical` olive art | Diagonal gold stripe on `--parchment`, `min-height: 8rem; aspect-ratio: 4/5`, `color: var(--gold-ink)` | Matches parent ratio when `.fill` |
| Reserved photo slot | `.frame`, `.placeholder`, `.fill`, `.art`, `.label`, `.id` | `PhotoSlot` | `src/components/media/PhotoSlot.tsx` | `src/components/media/PhotoSlot.module.css` | `src/config/assetSlots.ts` (`A-01`, `A-02`, `A-03` — all `ready: true`) | `width: 100%; overflow: hidden`; sepia fallback placeholder with inline hillside/cameo SVG if missing | Intrinsic `aspect-ratio` |
| Editorial section heading | `.heading`, `.center`, `.start`, `.title`, `.accent`, `.intro`, `.onDark` | `SectionHeading` | `src/sections/site/SectionHeading.tsx` | `src/sections/site/SectionHeading.module.css` | Optional `PostageStamp` | `display: grid; gap: 1rem; margin-bottom: clamp(2rem, 5vw, 3.5rem)`; `.title` `var(--step-4)` `--espresso`; `.accent` script `0.55em` `--wine`; `.intro` `max-width: 44ch` | Scales fluidly |
| Primary/secondary buttons | `.button`, `.stationery`, `.app`, `.primary`, `.secondary`, `.ghost`, `.quiet`, `.danger`, `.sm`, `.lg`, `.block`, `.spinner` | `Button`, `ButtonLink`, `ButtonAnchor` | `src/components/ui/Button.tsx` | `src/components/ui/Button.module.css` | Optional `Icon` | Pill (`border-radius: 999px` for `stationery`; `8px` for `app`); `min-height: 44px` (`sm: 36px`, `lg: 52px`); primary bg `--wine` / fg `--ivory` / hover `--wine-deep` | Touch-safe `>= 44px` targets |
| Line icon set (50+ icons) | Inline `<svg>` | `Icon` | `src/components/ui/Icon.tsx` | — | Inline SVG paths (`viewBox="0 0 24 24"`, `strokeWidth={1.5}`) | `width={size}; height={size}` (default `20`), `stroke="currentColor"`, `fill="none"` | Fixed per call site |

---

## 3. Phase 1 — Envelope Intro (`EnvelopeIntro`)

**Component:** `src/sections/envelope/EnvelopeIntro.tsx` · **CSS:** `src/sections/envelope/EnvelopeIntro.module.css` · **Displayed when:** `phase === 'envelope'` on `/` or `/invite/:token`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Full-viewport envelope stage | `.stage` | `EnvelopeIntro` (`<div>`) | — | `position: relative; min-height: 100dvh; display: grid; grid-template-rows: auto auto auto; justify-items: center; align-content: center; gap: clamp(0.75rem, 3vh, 2rem); padding: max(1.25rem, env(safe-area-inset-top)) var(--gutter) max(1.5rem, env(safe-area-inset-bottom))`; `bg: #E4E2D8` (`--backdrop`) + radial highlight `rgb(255 255 255 / 0.2)`; `overflow: hidden`; `data-stage='opened'` → `opacity: 0; pointer-events: none` | Full viewport on all screens; safe-area insets respected |
| Top eyebrow & couple names header | `.top` | `EnvelopeIntro` (`<header>`) | — | `text-align: center`; fades to `opacity: 0.35` when `data-stage='playing'` | **Short landscape (`max-height: 34rem` & landscape):** `display: none` |
| Couple names subtitle | `.names` | `EnvelopeIntro` (`<p>`) | — | `margin-top: 0.35rem; font-family: var(--font-display); font-size: var(--step-2); font-style: italic; color: var(--wine)` | Fluid `--step-2` |
| Header calligraphic flourish | `.flourish` | `Flourish` (`draw`) | Inline SVG (`240×30`) | `width: clamp(8rem, 30vw, 11rem); margin: 0.35rem auto 0; color: color-mix(in srgb, var(--wine) 70%, transparent)` | Hidden with `.top` on short landscape |
| Desktop stationery desk wrapper | `.desk` | `EnvelopeIntro` (`<div>`) | — | `display: none` by default; `pointer-events: none`; `data-stage='playing'` → `opacity: 0.25` | **Mobile / Tablet:** hidden. **Desktop (`min-width: 64rem` & `min-height: 40rem`):** `display: block; position: absolute; inset: 0` |
| Desk postal stamp composition | `.deskPostal` | `ApprovedArt name="postalComposition"` | `src/assets/approved/postal-composition.svg` (`560×360`) | `position: absolute; width: clamp(13rem, 19vw, 20rem); right: max(1.5rem, calc(50% - 42rem)); top: 9%; animation: settleIn 900ms var(--ease-settle) 400ms both` | Desktop (`>= 64rem × 40rem`) only |
| Desk curved tulip stem | `.deskStem` | `ApprovedArt name="tulipStemCurved"` | `src/assets/approved/tulip-stem-curved.svg` (`260×580`) | `position: absolute; width: clamp(6.5rem, 9vw, 8.5rem); left: max(1.5rem, calc(50% - 40rem)); bottom: 5%; rotate: -6deg` | Desktop (`>= 64rem × 40rem`) only |
| Desk tulip bud | `.deskBud` | `ApprovedArt name="tulipBud"` | `src/assets/approved/tulip-bud.svg` (`190×420`) | `position: absolute; width: clamp(3rem, 4vw, 3.75rem); left: max(9rem, calc(50% - 31rem)); bottom: 9%; rotate: 14deg` | Desktop (`>= 64rem × 40rem`) only |
| Envelope video & poster frame | `.frame` | `EnvelopeIntro` (`<div>`) | — | `position: relative; width: min(100%, 46rem, calc((100dvh - 15rem) * 1.111)); min-width: min(100%, 18rem); aspect-ratio: 1000 / 900`; feathered CSS `mask-image` (4.5% horizontal, 9%/7% vertical gradients) | **Short landscape:** `width: min(100%, calc((100dvh - 8rem) * 1.111))` |
| Closed envelope poster image | `.poster` / `.poster img` | `EnvelopeIntro` (`<picture>`) | `/media/envelope/envelope-opening-start.webp` (preloaded in `index.html`) + `.jpg` | `position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain` | Scales inside `.frame` |
| Envelope opening video | `.video` | `EnvelopeIntro` (`<video>`) | `/media/envelope/envelope-opening.mp4` (`6s`, muted, `preload` lazy until intent) | `position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; opacity: 0` (`playing`/`opened` → `opacity: 1`, `transition: opacity 120ms linear`) | Skipped if reduced motion / error |
| Tracked ivory wax seal overlay | `.seal`, `.sealImage` | `WaxSealImage` (`width={200}`) | `/media/envelope/wax-seal-{160,320,480}.{avif,webp,png}` | `position: absolute; left: 50%; top: 60.1%; width: 20.8%; margin-left: -10.4%; translate: 0 -50%; transform-origin: 50% 50%; pointer-events: none`; JS `poseSeal()` tracks 20 frames across flap lift & fades opacity to `0`; `.stage[data-stage='opened'] .seal { opacity: 0 }` | `sizes="(min-width: 46rem) 10rem, 21vw"` |
| Invisible pointer hit-target | `.hit` | `EnvelopeIntro` (`<button aria-hidden>`) | — | `position: absolute; inset: 12% 6%; border: 0; background: transparent; border-radius: 12px; cursor: pointer` | All screens (pointer only) |
| Actions row ("Open Invitation") | `.actions` | `EnvelopeIntro` (`<div>`) + `Button` (`lg`, `icon="envelope"`) | `Icon name="envelope"` | `display: grid; justify-items: center; gap: 0.65rem; min-height: 5rem; transform: translateY(-20px)` | Centered below frame |
| Interaction hint text | `.hint` | `EnvelopeIntro` (`<p>`) | — | `font-family: var(--font-ui); font-size: 0.8rem; color: var(--espresso-soft); text-align: center` | All screens |
| Skip animation link button | `.skip` | `EnvelopeIntro` (`<button>`) | — | `min-height: 44px; padding: 0.5rem 1rem; border: 0; background: none; font-family: var(--font-ui); font-size: 0.8rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--espresso-soft); text-decoration: underline` | Shown only when `stage === 'playing'` |
| Visually hidden page `<h1>` | `.visually-hidden` | `GuestSitePage` (`<h1>`) | — | Screen-reader-only heading ("A wedding invitation for …") | Always visually hidden |

**Keyframes:** `settleIn` (`opacity: 0; transform: rotate(-3deg) scale(1.1)` → normal, `900ms var(--ease-settle) 400ms`).

---

## 4. Phase 2 — Personalized Invitation Letter (`InvitationLetter`)

**Component:** `src/sections/envelope/InvitationLetter.tsx` · **CSS:** `src/sections/envelope/InvitationLetter.module.css` · **Displayed when:** `phase === 'letter'`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Suite transition wrapper | `.suite` | `InvitationLetter` (`<div>`) | — | `overflow-x: clip`; `data-leaving` → `opacity: 0; transform: translate3d(0, -6vh, 0)` over `1400ms` | Full viewport |
| Letter scene container | `.letterScene` | `LetterScene` (`<section>`) | — | `position: relative; isolation: isolate; min-height: 100svh; display: grid; align-content: center; justify-items: center; padding: clamp(2.5rem, 7vh, 4.5rem) var(--gutter) clamp(2.5rem, 6vh, 3.5rem); overflow: hidden` | **Short desktop (`>= 56rem`, `max-height: 880px`):** `padding-block: 1.75rem` |
| Ivy façade backdrop wrapper | `.backdrop` | `LetterScene` (`<div>`) | — | `position: absolute; inset: 0; z-index: -1; overflow: hidden; background: #27311f` | Full-bleed |
| Parallax ivy façade photo | `.backdropPhoto` | `PhotoSlot slot="letterIvyFacade"` (`A-01`) | `/media/letter/ivy-facade-{768,1280,1920,2752}.{avif,webp,jpg}` | `position: absolute; inset: -8% 0; filter: saturate(0.92) brightness(0.68) contrast(1.05) blur(1px); will-change: transform`; parallax factor `-0.06`, `objectPosition: "42% 55%"` | **Tablet/Desktop (`>= 48rem`):** `inset: -8% -1%; filter: saturate(0.92) brightness(0.66) contrast(1.05) blur(0.6px)`; `sizes="(max-width: 55.99rem) 300vw, 135vw"` |
| Dusk wine-tinted scrim | `.backdropScrim` | `LetterScene` (`<div>`) | — | `position: absolute; inset: 0`; radial vignette + linear gradient `rgb(48 16 22 / 0.4)` → `rgb(26 12 12 / 0.45)` + `rgb(70 24 32 / 0.12)` tint | Full-bleed |
| Stationery spread grid | `.spread` | `LetterScene` (`<div>`) | — | `position: relative; display: grid; justify-items: center; width: min(100%, 60rem)` | **Desktop (`>= 56rem`):** 2 cols (`minmax(0, 29rem) minmax(0, 22rem)`). **Short desktop:** `zoom: 0.9` (`<=880px`), `0.8` (`<=800px`), `0.7` (`<=700px`) |
| Burgundy scalloped lace card | `.laceCard` | `LetterScene` (`<article>`) | — | `position: relative; z-index: 2; width: min(100%, 25rem); transform: rotate(-1.5deg); filter: drop-shadow(0 2px 2px rgb(0 0 0 / 0.25)) drop-shadow(0 22px 28px rgb(8 12 6 / 0.45)); animation: letterRise 1400ms var(--ease-paper) both` | **Desktop (`>= 56rem`):** `width: 100%` |
| Burgundy outer scalloped frame | `.laceCardPaper` + `.scallop` | `LetterScene` (`<div>`) | CSS scallop mask | `--scallop: 20px; padding: 15px; bg: radial-gradient highlight + var(--texture-paper) + #6b2830` | **Small phone (`<= 22.5rem`):** `--scallop: 16px; padding: 11px`. **Desktop (`>= 56rem`):** `--scallop: 26px` |
| Eyelet lace paper layer | `.lace` + `.scallop` | `LetterScene` (`<div>`) | Inline SVG eyelet lace pattern (`22×22`, stroke `#a07f5c`) | `--scallop: 13px; padding: clamp(1.1rem, 4vw, 1.6rem) clamp(1rem, 4vw, 1.5rem); bg: eyelet pattern over linear-gradient(#f6eee0, #efe4d1)` | **Small phone (`<= 22.5rem`):** `padding: 0.85rem 0.7rem` |
| Top & bottom lace garlands | `.garland`, `.garlandBottom` | `LaceGarland` | Inline SVG (`200×40`) | `width: 62%; margin: 0 auto 0.65rem; color: #b9a37e; filter: drop-shadow(0 1px 0 rgb(255 255 255 / 0.9))`; bottom mirrored via `transform: scaleY(-1)` | Scales inside `.lace` |
| Inner ivory letter note | `.note` | `LetterScene` (`<div>`) | — | `position: relative; display: grid; justify-items: center; gap: 0.75rem; padding: clamp(1.25rem, 5vw, 1.9rem) clamp(1rem, 4vw, 1.6rem) clamp(1.1rem, 4vw, 1.5rem); bg: var(--white-paper)` + paper texture; `box-shadow: 0 0 0 1px gold/45%` + soft shadow; `::before` `inset: 6px; border: 1px dashed rose/65%` | Scales fluidly |
| Note eyebrow ("Please join us") | `.noteEyebrow` | `LetterScene` (`<p>`) | — | `font-family: var(--font-display); font-size: 0.72rem; font-weight: 600; font-style: italic; letter-spacing: 0.3em; text-transform: uppercase; color: var(--gold-ink)` | Consistent |
| Personalized greeting heading | `.greeting` | `LetterScene` (`<h1 id="letter-greeting">`) | — | `font-family: var(--font-script); font-size: clamp(1.9rem, 7vw, 2.6rem); color: var(--wine); line-height: 1.15` | Fluid `clamp()` |
| Opening poem / message lines | `.opening` / `.opening p` | `LetterScene` (`<div>` / `<p>`) | — | `max-width: 28ch; font-size: var(--step-1); line-height: 1.45; font-style: italic; color: var(--espresso)`; staggered `animation: ink 1.6s var(--ease-paper) both` (`delay: 900ms + line*650ms`) | Fluid `--step-1` |
| Reply deadline caption | `.reply` | `LetterScene` (`<p>`) | — | `padding-top: 0.75rem; border-top: 1px solid gold/45%; font-family: var(--font-ui); font-size: 0.64rem; font-weight: 600; letter-spacing: 0.22em; text-transform: uppercase; color: var(--espresso-soft)` | Consistent |
| Circular postmark stamp | `.postmark` | `ApprovedArt name="postmark"` | `src/assets/approved/postmark-circular.svg` (`200×200`) | `position: absolute; z-index: 3; width: clamp(4.75rem, 17vw, 6.25rem); right: 0.35rem; top: 0.2rem; rotate: 12deg; opacity: 0.92; pointer-events: none; animation: stampIn 700ms var(--ease-settle) 1.6s both` | Scales with `clamp()` |
| Climbing curved tulip stem | `.stem` | `ApprovedArt name="tulipStemCurved"` | `src/assets/approved/tulip-stem-curved.svg` (`260×580`) | `position: absolute; z-index: 3; width: clamp(4rem, 12vw, 6rem); left: -2.1rem; bottom: -0.9rem; transform-origin: bottom center; animation: sway 9s ease-in-out infinite` (`-4deg` ↔ `0deg`); `pointer-events: none` | Scales with `clamp()` |
| Striped photo card container | `.photoCard` | `LetterScene` (`<aside>`) | — | `position: relative; z-index: 3; width: min(80%, 17.5rem); margin-top: -3.25rem; justify-self: end; transform: rotate(6deg); animation: tuckOut 1.3s var(--ease-paper) 0.8s both`; deep drop-shadow | **Desktop (`>= 56rem`):** `z-index: 1; width: 100%; margin: 2.5rem 0 0 -2.75rem; transform: rotate(8deg)` (tucked behind lace card) |
| Vertical striped card face | `.stripes` + `.scallop` | `LetterScene` (`<div>`) | CSS `repeating-linear-gradient(90deg, #6e2b33 0 24px, #5c2128 24px 48px)` | `--scallop: 22px; padding: 2rem 1.6rem 1.6rem; display: grid; justify-items: center; gap: 0.85rem` | **Desktop (`>= 56rem`):** `padding: 2.6rem 2rem 2rem` |
| Couple photo-booth print | `.booth` + `.print` | `PhotoSlot slot="letterPhotobooth"` (`A-02`) | `/media/letter/photobooth-ring-{400,720}.{avif,webp,jpg}` | `width: 80%; margin: 0; transform: rotate(-2.5deg); objectPosition: "50% 35%"` | `sizes="(min-width: 64rem) 15rem, 46vw"` |
| Card stationery date | `.moreInfo` | `LetterScene` (`<p>`) | — | `font-family: var(--font-ui); font-size: 0.62rem; font-weight: 600; letter-spacing: 0.3em; text-transform: uppercase; color: var(--rose-soft); white-space: nowrap` | Consistent |
| Montalcino postage stamp | `.postage`, `.stamp` | `ApprovedArt name="postageStamp"` | `src/assets/approved/postage-stamp-montalcino.svg` (`240×300`) | `.postage`: `width: 48%; margin-left: -8%; rotate: -4deg`; `.stamp`: `width: 100%; overflow: visible; animation: stampIn 700ms var(--ease-settle) 2s both` | Scales with card |
| Decorative heart on card | `.heart` | `HandDrawnHeart` | Inline SVG (`40×36`) | `position: absolute; right: 1.3rem; bottom: 1.4rem; width: 1.6rem; color: var(--rose-soft); opacity: 0.75` | Consistent |
| "Enter our wedding" CTA row | `.enterRow`, `.enter` | `LetterScene` (`<div>`) + `Button` (`lg`, `iconAfter="arrowRight"`) | `Icon name="arrowRight"` | `position: relative; z-index: 4; margin-top: clamp(1.75rem, 4.5vh, 2.75rem); animation: enterIn 900ms var(--ease-paper) 1.8s both`; `.enter` has ivory halo `box-shadow: 0 0 0 1px rgb(251 248 242 / 0.55), 0 0 0 5px rgb(251 248 242 / 0.08)` | **Short desktop (`max-height: 880px`):** `margin-top: 1.5rem` |

**Keyframes:** `letterRise`, `tuckOut`, `stampIn`, `ink` (horizontal `clip-path` wipe), `enterIn`, `sway`.

---

## 5. Guest Site Shell & Navigation (`GuestSitePage`, `SiteHeader`)

**Components:** `src/pages/GuestSitePage.tsx`, `src/sections/site/SiteHeader.tsx` · **CSS:** `src/pages/GuestSitePage.module.css`, `src/sections/site/SiteHeader.module.css`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Letter/envelope overlay wrapper | `.overlay` | `GuestSitePage` (`<main>`) | — | `position: relative; z-index: 10`; `data-phase='letter'` runs `letterIn` fade; `data-leaving` pins `position: fixed; left: 0; right: 0; pointer-events: none` | Full viewport |
| Underlying website wrapper | `.site` | `GuestSitePage` (`<div>`) | — | `data-entering` → `position: relative; z-index: 1; isolation: isolate` | Full viewport |
| Fixed top header bar | `.header` | `SiteHeader` (`<header>`) | — | `position: fixed; inset: 0 0 auto; z-index: 50; padding-top: env(safe-area-inset-top); color: var(--espresso)`; `data-scrolled` (`scrollY > 40`) → `bg: var(--ivory) 94%; backdrop-filter: blur(8px); box-shadow: 0 1px 0 var(--color-border)` | Fixed on all viewports |
| Nav inner flex container | `.nav` | `SiteHeader` (`<nav>`) | — | `display: flex; align-items: center; justify-content: space-between; gap: 1rem; width: min(100% - 2 * var(--gutter), var(--content-wide)); min-height: 4rem` | Centered |
| Brand link & monogram | `.brand`, `.brandText` | `Monogram` (`size={36}`, `tone="wine"`) + `<span>` | Inline SVG (`64×64`) | `display: flex; align-items: center; gap: 0.6rem`; `.brandText` `font-family: var(--font-display); font-size: 1.2rem; font-style: italic` | **Extra-small phone (`<= 22rem`):** `.brandText { display: none }` |
| Desktop section nav links | `.links` / `.links a` | `SiteHeader` (`<ul>`) | — | `display: none` mobile; `0.72rem` uppercase Manrope, `letter-spacing: 0.16em`; `::after` `1px` animated `scaleX(0→1)` underline on hover/focus | **Desktop (`>= 64rem`):** `display: flex; gap: clamp(1rem, 2vw, 2rem)` |
| Right action cluster & RSVP CTA | `.end`, `.rsvp` | `ButtonLink` (`size="sm"`) | — | `display: flex; align-items: center; gap: 0.5rem`; `variant`: `'secondary'` at top, `'primary'` when scrolled | Visible on all widths |
| Mobile menu button | `.menuButton` | `SiteHeader` (`<button>`) + `Icon name="menu"` (`22px`) | Inline SVG | `width: 44px; height: 44px; border-radius: 50%; background: transparent` | **Desktop (`>= 64rem`):** `display: none` |
| Mobile navigation drawer | `.drawerLinks`, `.drawerRsvp` | `Dialog` (`variant="drawer"`) | — | Right-side `22rem`/`88vw` drawer, `100dvh`; `1.5rem` display links with `border-bottom: 1px solid var(--color-border)`; `.drawerRsvp` italic `--wine` | Triggered on `< 64rem` |

---

## 6. Homepage Hero (`Hero`)

**Component:** `src/sections/site/Hero.tsx` · **CSS:** `src/sections/site/Hero.module.css` · **Section ID:** `#top`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Hero paper-desk section | `.hero` | `Hero` (`<section id="top">`) | — | `position: relative; isolation: isolate; min-height: 100svh; display: grid; place-items: center; padding: calc(4rem + env(safe-area-inset-top) + clamp(1.5rem, 4vh, 2.5rem)) var(--gutter) clamp(4rem, 9vh, 5.5rem); bg: #e4e2d8` + radial light + `--texture-paper`; `overflow: clip` | Full viewport height |
| Two-part composition layout | `.layout` | `Hero` (`<div>`) | — | `display: grid; justify-items: center; width: min(100%, 68rem); animation: heroIn 1.4s var(--ease-paper) both 0.1s` | **Desktop (`>= 60rem`):** `grid-template-columns: minmax(0, 0.92fr) minmax(0, 1fr); align-items: center`. **60–74.99rem:** `width: min(100% - 2rem, 62rem)` |
| Flat-lay print wrapper | `.flatlayWrap` | `Hero` (`<div>`) | — | `position: relative; z-index: 1; width: min(86%, 25rem); justify-self: start` | **Tablet (`48–59.99rem`):** `width: min(70%, 26rem); translate: -18% 0`. **Desktop (`>= 60rem`):** `width: min(106%, 100% + 2rem); justify-self: end` (`60–74.99rem`: `96%`) |
| Flat-lay lace peeking behind | `.flatlayLace` | `LaceTrim` (`color="#f6efe4"`) | Inline SVG data URL | `--lace-height: clamp(26px, 5vw, 36px); position: absolute; z-index: 0; left: 28%; right: -14%; bottom: -2%; transform: rotate(-16deg); filter: drop-shadow(...)` | Scales with `clamp()` |
| Tilted flat-lay photo print | `.flatlay` + `.print` + `.corners` | `Hero` (`<figure>`) | — | `position: relative; z-index: 1; margin: 0; transform: rotate(-6deg)` | **Desktop (`>= 60rem`):** `transform: rotate(-7deg)` |
| Flat-lay photograph | `.flatlayImage` | `ResponsiveImage mediaKey="invitationFlatlay"` | `/media/invitation/photo-strip-flatlay-{640,1024,1600,2400}.{avif,webp,jpg}` | `position: relative; aspect-ratio: 0.92; overflow: hidden; background: var(--parchment)`; `objectPosition: "50% 50%"`, `priority` | `sizes="(min-width: 60rem) 1100px, (min-width: 48rem) 110vw, 160vw"` |
| Flat-lay washi tape strip | `.flatlayTape` + `.tape` | `Hero` (`<span>`) | CSS rose washi tape | `top: -0.9rem; left: 46%; --tape-tilt: 3deg` | Consistent |
| Formal invitation card wrapper | `.formal` | `Hero` (`<article>`) | — | `position: relative; z-index: 2; width: min(100%, 31rem); margin-top: -3.25rem; justify-self: end`; double drop-shadow | **Tablet (`48–59.99rem`):** `width: min(80%, 30rem); translate: 14% 0`. **Desktop (`>= 60rem`):** `margin: 0 0 0 -1rem; justify-self: start` |
| Deckled white card face | `.formalPaper` + `.deckle` | `Hero` (`<div>`) | CSS polygon clip | `padding: clamp(2rem, 6vw, 3rem) clamp(1.25rem, 6vw, 2.75rem) clamp(1.75rem, 5vw, 2.5rem); gap: clamp(0.75rem, 1.8vh, 1.1rem); bg: var(--white-paper)` + highlight + grain; `::before` `inset: 12px; border: 1px solid gold/45%` | **Short desktop (`max-height: 820px`):** `padding-block: 2rem 1.75rem` |
| Open tulip corner ornament | `.formalTulip` | `ApprovedArt name="tulipOpen"` | `src/assets/approved/tulip-open.svg` (`300×460`) | `position: absolute; z-index: 3; width: clamp(3.5rem, 10vw, 4.75rem); left: -1.4rem; top: -2.6rem; rotate: -24deg; pointer-events: none` | Scales fluidly |
| Couple names `<h1>` | `.names`, `.amp` | `Hero` (`<h1 id="hero-title">`) | — | `.names`: `clamp(3rem, 2.2rem + 3.4vw, 5rem); font-weight: 400; line-height: 0.95; color: var(--espresso)`; `.amp`: script `0.6em`, `--wine` | **Short desktop:** `clamp(2.8rem, 1.8rem + 2.6vw, 4.2rem)` |
| Host invitation line | `.host` | `Hero` (`<p>`) | — | `max-width: 26ch; font-size: var(--step-1); line-height: 1.45; color: var(--espresso-soft)` | Consistent |
| Date & venue band | `.when`, `.date`, `.time` | `Hero` (`<div>`) | — | `padding-block: 0.7rem; border-block: 1px solid gold/50%; width: min(100%, 26rem)`; `.date`: display `--step-2`, `--wine`; `.time`: UI `0.78rem`, `--espresso-soft` | Consistent |
| Hero wax seal centerpiece | `.seal`, `.sealImage` | `WaxSealImage` (`width={168}`) | `/media/envelope/wax-seal-{160,320,480}.{avif,webp,png}` | `.seal`: `margin-top: 0.15rem; transform: rotate(-6deg)`; `.sealImage`: `width: clamp(7.5rem, 5.5rem + 6vw, 10.5rem) !important` | **Short desktop:** `clamp(7rem, 4.5rem + 5vw, 9rem) !important` |
| Scroll cue anchor & line | `.scrollCue`, `.cueLine` | `Hero` (`<a href="#welcome">`) | — | `position: absolute; left: 50%; bottom: 1rem; transform: translateX(-50%); font-size: 0.6rem; letter-spacing: 0.3em; uppercase; color: var(--espresso-soft)`; `.cueLine`: `1px × 2rem` gradient, `animation: cue 2.8s var(--ease-paper) infinite` | All screens |

---

## 7. Welcome Spread (`Welcome`)

**Component:** `src/sections/site/Welcome.tsx` · **CSS:** `src/sections/site/Welcome.module.css` · **Section ID:** `#welcome`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Deep wine-velvet backdrop | `.section` | `Welcome` (`<section id="welcome">`) | — | `padding: clamp(4rem, 9vw, 7rem) var(--gutter) clamp(2.5rem, 6vw, 4rem); bg: radial-gradient highlight + var(--texture-paper) + var(--wine-velvet)` (`#3d171b`) | Full width |
| Spread grid | `.spread` | `Welcome` (`<div>`) | — | `display: grid; justify-items: center; width: min(100%, var(--content-wide))` | **Desktop (`>= 60rem`):** `grid-template-columns: minmax(0, 7fr) minmax(0, 4.4fr); align-items: center` |
| Venue sketch paper sheet | `.sketchWrap`, `.sketch` | `Reveal variant="uncover"` + `<figure>` | — | `.sketchWrap`: `z-index: 1; width: 100%`; `.sketch`: `padding: clamp(0.6rem, 1.6vw, 1rem) … 0; bg: #fdfcf9; transform: rotate(-0.8deg)`; deep drop shadow | Side-by-side left col (`>= 60rem`) |
| Pen-and-ink villa illustration | `.illustration` | `ResponsiveImage mediaKey="villaIllustration"` | `/media/venue/villa-illustration-{640,1024,1600}.{avif,webp,jpg}` | `bg: transparent; img { mix-blend-mode: multiply }` | `sizes="(min-width: 64rem) 46rem, 96vw"` |
| Handwritten caption & heart | `.caption`, `.captionHeart` | `<figcaption>` + `HandDrawnHeart` | Inline SVG (`40×36`) | `.caption`: script `clamp(1.05rem, 3.4vw, 1.35rem)`, `--wine`; `.captionHeart`: `width: 1.1rem; color: var(--wine); opacity: 0.8` | Aligned bottom-left |
| Personal note card wrapper | `.cardWrap`, `.card` + `.deckle` | `Reveal variant="unfold" delay={180}` | CSS deckle clip | `.cardWrap`: `z-index: 3; width: min(94%, 30rem); margin-top: -0.6rem`; `.card`: `bg: var(--white-paper)` + highlight + grain; `transform: rotate(1.2deg); padding: clamp(2.25rem, 7vw, 3.25rem) clamp(1.4rem, 6vw, 2.75rem) clamp(2rem, 6vw, 2.75rem)` | **Desktop (`>= 60rem`):** overlaps sketch right edge (`margin: 2.5rem 0 0 -4.5rem; width: auto`) |
| Open tulip corner flower | `.flower` | `ApprovedArt name="tulipOpen"` | `src/assets/approved/tulip-open.svg` (`300×460`) | `position: absolute; z-index: 4; width: clamp(3.5rem, 11vw, 5rem); right: -0.5rem; top: -2.9rem; rotate: 20deg; pointer-events: none` | **Desktop (`>= 60rem`):** moves to left corner (`left: clamp(-1.5rem, -2.5vw, -0.75rem); right: auto; top: -2.75rem; rotate: -22deg`) |
| Greeting, statement & seats | `.greeting`, `.statement`, `.seats`, `.note`, `.status`, `.signoff` | `Welcome` | — | `.greeting`: script `clamp(2.2rem, 8vw, 3.2rem)`, `--wine`; `.statement`: italic `--step-1`; `.seats`: display `--step-2`, `border-block: 1px solid gold/45%`; `.signoff`: script `1.6rem`, `--espresso-soft`; CTA `ButtonLink` | Scales fluidly |

---

## 8. Countdown (`Countdown`)

**Component:** `src/sections/site/Countdown.tsx` · **CSS:** `src/sections/site/Countdown.module.css`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Deep-wine section band | `.section` | `Countdown` (`<section>`) | — | `padding: clamp(1.5rem, 4vw, 2.5rem) var(--gutter) clamp(4rem, 9vw, 6.5rem); bg: var(--texture-paper), var(--wine-velvet); text-align: center` | Full width |
| Stitched parchment card | `.card` | `Countdown` (`<div>`) | — | `width: min(100%, 60rem); margin-inline: auto; padding: clamp(2.75rem, 7vw, 4.5rem) clamp(1rem, 4vw, 3rem); overflow: hidden; bg: var(--parchment)` + highlight + grain; `::before` dashed gold border `inset: clamp(8px, 1.4vw, 14px)` | Full responsive width |
| Curved tulip stem ornament | `.fernLeft` | `ApprovedArt name="tulipStemCurved"` | `src/assets/approved/tulip-stem-curved.svg` (`260×580`) | `position: absolute; width: clamp(4.5rem, 12vw, 6.5rem); left: clamp(0.25rem, 1.5vw, 1rem); bottom: -0.5rem; rotate: -8deg; pointer-events: none` | **Phone (`<= 39.99rem`):** shrinks to `width: 2rem; top: 0.75rem; bottom: auto; left: 0.85rem; rotate: -6deg` |
| Corner hand-drawn heart | `.heart` | `HandDrawnHeart` | Inline SVG (`40×36`) | `position: absolute; width: 1.5rem; right: clamp(1.5rem, 4vw, 2.75rem); top: clamp(1.5rem, 4vw, 2.5rem); color: var(--wine); opacity: 0.55; transform: rotate(12deg)` | Consistent |
| Heading & calendar grid | `.inner`, `.title`, `.units` | `Reveal` + `<div>` | — | `.title`: `--step-3` (`.script` in `--wine`); `.units`: `grid-template-columns: repeat(4, minmax(0, 1fr)); gap: clamp(0.4rem, 2vw, 1.25rem); width: min(100%, 36rem)` | Always 4 columns |
| Tear-off calendar leaf tiles | `.unit`, `.value`, `.label` | `Countdown` (`<div>`) | CSS punched holes (`::before`) | `bg: var(--white-paper)` + top shade; odd `rotate(-0.8deg)`, even `rotate(0.7deg) translateY(2px)`; 2 circular punched holes via `radial-gradient(var(--parchment-deep))`; `.value`: display `clamp(2rem, 9vw, 3.4rem)` `--wine` tabular-nums; `.label`: `clamp(0.55rem, 2vw, 0.68rem)` uppercase `--espresso-soft` | Scales fluidly |
| Wedding-day / past message | `.message` | `Countdown` (`<p>`) | — | `max-width: 40ch; font-size: var(--step-1); font-style: italic; color: var(--espresso-soft)` | Replaces `.units` on wedding day / past |

---

## 9. Music Player (`MusicPlayer`)

**Component:** `src/sections/site/MusicPlayer.tsx` · **CSS:** `src/sections/site/MusicPlayer.module.css` · **Audio:** `/media/music/demo-music-box-waltz.mp3` (lazy-loaded on click only)

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Striped plum wallpaper | `.section` | `MusicPlayer` (`<section>`) | CSS stripes (`--plum` / `--plum-deep`) | `padding: clamp(4.5rem, 10vw, 8rem) var(--gutter); overflow-x: clip`; vignette radial gradient + `--texture-paper` + `repeating-linear-gradient(90deg, ...)` (`36–66px` stripes) | Full width |
| Player + copy grid | `.layout`, `.player` | `MusicPlayer` (`<div>`) | — | `width: min(100%, var(--content))`; `.player`: `width: min(100%, 26rem)` | **Desktop (`>= 52rem`):** 2 equal cols; `.player` `width: min(100%, 29rem); justify-self: end; margin-right: -2rem` |
| Wine record sleeve | `.sleeve`, `.sleeveSide`, `.sleeveNames`, `.sleeveYear` | `MusicPlayer` (`<div>`) | CSS ring wear (`::before`) | `position: absolute; z-index: 0; inset: -6% -8% 14% 22%; bg: var(--wine)` + texture; `color: var(--rose-soft); transform: rotate(9deg)`; playing → `rotate(11deg) translate3d(5%, -3%, 0)` over `1.4s` | Tucked behind turntable |
| White mat frame | `.mat` | `MusicPlayer` (`<div>`) | — | `position: relative; z-index: 1; padding: clamp(0.6rem, 1.8vw, 1rem); bg: #fbf8f2; transform: rotate(-5deg)` + shadow | Consistent |
| Walnut & linen turntable plinth | `.plinth` | `MusicPlayer` (`<div>`) | CSS wood-grain gradient | `aspect-ratio: 1.08; padding: 7%; border-radius: 10px; bg: #5b3a2a/#643f2e/#573626` wood stripes, inner border `#4a2e21`; `::before` linen deck (`inset: 5%`, `var(--parchment)`) | Scales with `.player` |
| Spinning vinyl disc & label | `.record`, `.vinyl`, `.label`, `.labelTitle`, `.labelNames` | `MusicPlayer` (`<button>`) | CSS radial vinyl grooves + conic sheen (`::after`) | `.record`: `width: 84%; aspect-ratio: 1; border-radius: 50%`; `.vinyl`: `#1d1717/#2a2222`, `animation: spin 1.8s linear infinite` (`paused` unless `data-status='playing'`); `.label`: `38%` circle `--wine` / `--ivory` | Scales proportionally |
| Animated brass/silver tonearm | `.tonearm` | `MusicPlayer` (`<span>`) | CSS pivot, arm (`::before`), headshell (`::after`) | `position: absolute; z-index: 2; right: 9%; top: 9%; width: 7%; aspect-ratio: 1; bg: #d9cfc0/#a59a8a; transform: rotate(-4deg)` (playing/loading → `rotate(16deg)`, `900ms var(--ease-paper)`) | Scales proportionally |
| Ivory song-details card | `.copy` | `Reveal delay={120}` | — | `z-index: 2; width: min(100%, 30rem); padding: clamp(2rem, 6vw, 3rem) clamp(1.25rem, 5vw, 2.5rem); bg: var(--ivory)`; `::before` `inset: 10px; border: 1px solid gold/40%` | **Desktop (`>= 52rem`):** `justify-self: start; margin-top: 3rem` |
| Gold flourish ornament | `.flourish` | `Flourish` | Inline SVG (`240×30`) | `width: 7.5rem; color: var(--gold); margin-bottom: -0.25rem` | Consistent |
| Track title & artist text | `.title`, `.trackTitle`, `.artist` | `MusicPlayer` | — | `.title`: `--step-4` uppercase; `.trackTitle`: italic `--step-2` `--wine`; `.artist`: UI `0.78rem` uppercase `--espresso-soft` | Fluid |
| Playback controls & volume | `.controls`, `.play`, `.iconButton`, `.volume`, `.status`, `.license` | `MusicPlayer` | `Icon` (`play`/`pause`, `volume`/`mute`) | `.play`: `min-height: 48px; border-radius: 999px; bg: var(--wine); color: var(--ivory)`; `.iconButton`: `48×48` circle; `.volume`: `width: 8rem; height: 44px; accent-color: var(--wine)` | Wraps cleanly on small screens |

---

## 10. Our Story (`LoveStory`)

**Component:** `src/sections/site/LoveStory.tsx` · **CSS:** `src/sections/site/LoveStory.module.css` · **Section ID:** `#story`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Section background | `.section` | `LoveStory` (`<section id="story">`) | — | `--story-lead: clamp(2.75rem, 1.75rem + 3.5vw, 5rem); padding: var(--story-lead) 0 clamp(2.5rem, 1.5rem + 3vw, 4.5rem); bg: radial blush wash + var(--color-bg)` | Full width |
| Lead tulip-foliage divider | `.leadDivider` | `Divider` | `src/assets/approved/tulip-foliage-divider.svg` | `margin-bottom: var(--story-lead)` | Centered |
| Vertical dashed gold thread | `.chapters::before` | `LoveStory` (`<ol>`) | CSS `repeating-linear-gradient(180deg, gold/70% 0 6px, transparent 6px 12px)` | `display: none` mobile; `position: absolute; left: 50%; top: 2rem; bottom: 2rem; width: 1px` | **Desktop (`>= 52rem`):** `display: block` |
| Chapter layout row | `.chapter` | `Chapter` (`<li>`) | — | `display: grid; gap: 1.5rem; align-items: center` | **Desktop (`>= 52rem`):** 2 equal cols (`gap: clamp(3rem, 7vw, 6rem)`); `data-side='right'` flips `.media` to `order: 2` |
| Story Polaroid photo frame | `.media`, `.polaroid`, `.photo`, `.caption` | `Reveal variant="uncover"` + `ResponsiveImage` | `/media/couple/story-{kiss,walk,villa}-{400,720}.{avif,webp,jpg}` | `.media`: `width: min(78vw, 22rem)`; `.polaroid`: `padding: 0.75rem 0.75rem 3rem; bg: var(--white-paper); box-shadow: var(--shadow-paper); rotate: var(--tilt)` (`-2deg` / `2.5deg`); `.photo`: `filter: sepia(0.18) contrast(1.02)`; `.caption`: script `1.5rem`, bottom `0.7rem` | Parallax `0.035`; `sizes="(min-width: 52rem) 22rem, 70vw"` |
| Proposal oval cameo portrait | `.oval`, `.oval .photo` | `ResponsiveImage mediaKey="gardenOval"` | `/media/couple/garden-oval-{480,800}.{avif,webp,jpg}` | `padding: 0.9rem; border-radius: 50%; bg: var(--white-paper); inset 0 0 0 1px gold/55%; rotate: var(--tilt)`; inner image `border-radius: 50%; aspect-ratio: 3/4 !important` | Shown for chapter with `imageKey === 'gardenOval'` |
| Tucked tulip bud accent | `.tucked` | `ApprovedArt name="tulipBud"` | `src/assets/approved/tulip-bud.svg` (`190×420`) | `position: absolute; width: 2.75rem; right: -1.1rem; bottom: -1.75rem; transform: rotate(24deg); z-index: 2; pointer-events: none` | Chapter index `1` (*First Date*) only |
| Chapter postage stamp & copy | `.stampWrap`, `.date`, `.title`, `.body`, `.text` | `PostageStamp` (`wine`/`sage`/`rose`) + `Reveal` | CSS perforated stamp | Stamp tilt `±4deg`; `.date`: script `1.7rem` `--wine`; `.title`: `--step-3`; `.body`: `max-width: 40ch` `--espresso-soft` | **Mobile:** centered. **Desktop (`>= 52rem`):** alternating left/right align |

---

## 11. Where & When / Celebration (`Celebration`)

**Component:** `src/sections/site/Celebration.tsx` · **CSS:** `src/sections/site/Celebration.module.css` · **Section ID:** `#celebration`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Parchment section & top/bottom lace | `.section`, `.head` | `Celebration` + `LaceEdge` (`top` & `bottom`) | Inline SVG lace data URL (`#2f2422`) | `position: relative; padding: 0 0 var(--space-section); bg: var(--parchment)` + `--texture-paper`; `.head` `padding-block: clamp(3.5rem, 2rem + 4.5vw, 6rem)` with sage stamp | Lace reaches outward over neighboring sections |
| Linen venue showcase band | `.laceBand`, `.laceTop`, `.laceBottom` | `LaceTrim` (`down` top, `up` bottom) | Inline SVG lace data URL (`#2f2422`) | `position: relative; overflow-x: clip; bg: radial highlight + var(--texture-paper) + var(--linen)` (`#e4e2d8`); inset top/bottom shadows; `--lace-height: clamp(24px, 3vw, 36px)` | Full width |
| Villa B&W photograph frame | `.venue`, `.photoWrap`, `.photo`, `.photo img` | `PhotoSlot slot="venueVillaPhoto"` (`A-03`) | `/media/venue/villa-hillside-{640,1024,1600}.{avif,webp,jpg}` | `.photo`: `padding: clamp(6px, 1.2vw, 10px); bg: #fdfbf7; transform: rotate(-1.2deg)`; `img`: `filter: grayscale(1) contrast(1.04)` | **Desktop (`>= 60rem`):** `grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr)`; `sizes="(min-width: 60rem) 38rem, 92vw"` |
| Venue address & directions card | `.addressCard`, `.address`, `.directions`, `.directionsLabel`, `.mapButtons`, `.mapButton` | `Reveal variant="unfold" delay={160}` + `ButtonAnchor` (`secondary`, `icon="map"`) | `Icon name="map"` | `z-index: 2; width: min(88%, 24rem); margin-top: -2.25rem; justify-self: end; bg: var(--white-paper); transform: rotate(0.8deg)`; `::before` `inset: 7px; border: 1px solid gold/40%`; `.mapButtons`: `repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr))` | **Desktop (`>= 60rem`):** `width: auto; margin: 0 0 0 -2.5rem; align-self: center` |
| Venue corner curved tulip stem | `.tulip` | `ApprovedArt name="tulipStemCurved"` | `src/assets/approved/tulip-stem-curved.svg` (`260×580`) | `position: absolute; z-index: 3; width: clamp(3.75rem, 13vw, 5rem); left: calc(-0.25 * var(--gutter)); bottom: clamp(-0.5rem, -1vw, 0rem); rotate: -4deg; pointer-events: none` | **Desktop (`>= 60rem`):** `left: -5.25rem; bottom: -0.25rem; width: 6.5rem` |
| Tulip bud between event cards | `.cardsWrap`, `.cardsFlower` | `ApprovedArt name="tulipBud"` | `src/assets/approved/tulip-bud.svg` (`190×420`) | `display: none` mobile | **Desktop (`>= 52rem`):** `display: block; position: absolute; z-index: 2; width: 2.6rem; left: 50%; top: -3.1rem; translate: -50% 0; rotate: 10deg` |
| Ceremony & Reception cards | `.cards`, `.card`, `.rings`, `.coupes` | `EventCard` (`Reveal variant="unfold"`) | — | `bg: var(--white-paper); border: 1px solid gold/35%; outline: 1px solid gold/35%; outline-offset: -8px; box-shadow: var(--shadow-soft)` | **Desktop (`>= 52rem`):** 2 cols; `.rings` `rotate(-0.6deg)`, `.coupes` `rotate(0.6deg)` |
| Roman numeral watermark | `.numeral` | `EventCard` (`<span>`) | — | `position: absolute; top: 0.25rem; right: 1rem; font-family: var(--font-display); font-size: clamp(4.5rem, 12vw, 6.5rem); font-style: italic; color: gold/22%; pointer-events: none` | Consistent |
| Rings / Champagne Coupes motif | `.motif` | `WeddingRings` / `ChampagneCoupes` (`draw`) | Inline SVG (`96×64` / `110×76`) | `width: 4.75rem; color: var(--wine); margin-bottom: -0.25rem` | Consistent |
| Event times, photography notice & notes | `.date`, `.times`, `.description`, `.notice`, `.notes` | `EventCard` | `Icon name="eye"` (`18px`) | `.date`: script `1.6rem` `--wine`; `.notice`: `bg: rose-soft/30% over white-paper; border-left: 2px solid var(--wine)` | Consistent |

---

## 12. Order of the Day / Schedule (`Schedule`)

**Component:** `src/sections/site/Schedule.tsx` · **CSS:** `src/sections/site/Schedule.module.css` · **Section ID:** `#schedule`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Schedule container & subgrid | `.section`, `.timeline`, `.item` | `Schedule` (`<ol>`) + `Reveal` (`<li>`) | — | `--marker: 3rem; --line: gold/60%; grid-template-columns: max-content var(--marker) minmax(0, 1fr); column-gap: 1rem` (CSS `subgrid`) | **Small phone (`<= 30rem`):** `--marker: 2.75rem`; 2 cols (icon left, time stacked above title) |
| Vertical timeline connector thread | `.item::before` | CSS pseudo-element | — | `width: 1px; bg: gold/60%` through circle center; first/last fade from/to `transparent` at `50%` | **Small phone (`<= 30rem`):** repositioned `left: calc(var(--marker) / 2)` |
| Script timestamp | `.time` | `Schedule` (`<time>`) | — | `font-family: var(--font-script); font-size: clamp(1.25rem, 4.6vw, 1.6rem); color: var(--wine); text-align: right; white-space: nowrap` | **Small phone (`<= 30rem`):** `text-align: left; font-size: 1.3rem` |
| Circular timeline icon badge | `.marker` | `Schedule` (`<span>`) + `Icon` (`22px`, `strokeWidth={1.3}`) | Inline SVG (`arrival`, `rings`, `glass`, `dinner`, `dance`, `music`, `sparkler`) | `width: 3rem; height: 3rem; border-radius: 50%; bg: var(--ivory); border: 1px solid gold/70%; color: var(--wine)` | **Small phone (`<= 30rem`):** `2.75rem`, spans 2 rows |
| Timeline event title & description | `.body`, `.title`, `.description` | `Schedule` | — | `.title`: `--step-2` weight `500`; `.description`: `--step--1` `--espresso-soft` | Consistent |
| Bottom tulip-foliage flourish | `.flourish` | `ApprovedArt name="tulipFoliageDivider"` | `src/assets/approved/tulip-foliage-divider.svg` (`600×92`) | `display: block; width: clamp(12.5rem, 40vw, 17rem); margin: 2.5rem auto 0` | Centered |

---

## 13. Dress Code (`DressCode`)

**Component:** `src/sections/site/DressCode.tsx` · **CSS:** `src/sections/site/DressCode.module.css` · **Section ID:** `#dress-code`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Blush-fading section bg | `.section`, `.wide`, `.grid` | `DressCode` | — | `bg: linear-gradient(180deg, transparent, rose-soft/22%), var(--color-bg)`; `.wide`: `min(100% - 2*var(--gutter), 72rem)` | **Tablet (`48–74.99rem`):** `.details` 2 cols. **Wide (`>= 75rem`):** `.grid` `0.9fr / 1.6fr` |
| Guidance checklist with leaf icons | `.details`, `.list` | `DressCode` (`<ul>`) + `Icon name="leaf"` (`18px`) | Inline SVG | `Icon`: `color: var(--sage-ink)` | Consistent |
| Palette color swatch circles | `.subhead`, `.swatches`, `.swatch`, `.chip`, `.swatchName` | `DressCode` | — | `.chip`: `3.25rem × 3.25rem; border-radius: 50%; bg: c.hex` (`#6F3138`, `#CFA9A5`, `#8D987B`, `#B79A67`, `#E9DFD1`); inset `3px` white sheen + `1px` border | **Small phone (`<= 29.99rem`):** `.chip` `2.9rem`, `.swatch` `3.7rem` (keeps all 5 on one line) |
| Palette courtesy disclaimer box | `.disclaimer` | `DressCode` (`<p>`) + `Icon name="info"` (`18px`) | Inline SVG | `padding: 1rem 1.1rem; bg: var(--white-paper); border: 1px solid var(--color-border)`; icon `--wine` | Consistent |
| Outfit inspiration photo cards | `.inspiration`, `.inspoCard`, `.inspoPlaceholder`, `.inspoText` | `Reveal` + `ResponsiveImage` | `/media/dress-code/{soft-florals,summer-tailoring,evening-layers}-{400,720}.{avif,webp,jpg}` | `bg: var(--white-paper); padding: 0.6rem 0.6rem 1rem; box-shadow: var(--shadow-soft)`; `4:5` images | **Phone (`<= 39.99rem`):** 2 cols, 3rd card centered at `calc(50% - 0.5rem)`. **Tablet+ (`>= 40rem`):** 3 cols |

---

## 14. Travel & Stay (`Travel`)

**Component:** `src/sections/site/Travel.tsx` · **CSS:** `src/sections/site/Travel.module.css` · **Section ID:** `#travel`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Parchment section & top lace | `.section` | `Travel` + `LaceEdge edge="top"` | Inline SVG lace (`#2f2422`) | `bg: var(--parchment)` + `--texture-paper`; heading carries rose `Par avion ✈` stamp | Lace overlaps Dress Code bottom |
| Hotel recommendation cards | `.hotels`, `.hotel`, `.hotel[data-featured]` | `HotelCard` (`Reveal`) | `Icon` (`car`, `walk`, `bus`, `phone`) | `auto-fit, minmax(min(100%, 18rem), 1fr)`; `bg: var(--white-paper); box-shadow: var(--shadow-soft); border-top: 3px solid var(--sage)` (featured: `var(--wine)`) | Responsive grid |
| "Wedding block" ribbon tag | `.ribbonTag` | `HotelCard` (`<span>`) | — | `position: absolute; top: -0.8rem; right: 1rem; padding: 0.25rem 0.75rem; bg: var(--wine); color: var(--ivory); font-size: 0.65rem; uppercase; letter-spacing: 0.16em` | Featured hotel only |
| Hotel facts, booking code badge & CTAs | `.facts`, `.code`, `.hotelAddress`, `.hotelActions`, `.phone` | `HotelCard` + `ButtonAnchor` (`sm`) | Inline SVG icons | Dashed row dividers; `.code`: `bg: var(--parchment); border-radius: 3px; font-weight: 700` | Flex wraps actions |
| Shuttle timetable & transport tips | `.transport`, `.shuttles`, `.tip`, `.table`, `.blockTitle`, `.note`, `.tips` | `Reveal` | `Icon` (`bus`, `parking`, `key`, `car`, `info`) | White paper cards with `--shadow-soft`; icons in `--wine`; table borders `1px solid var(--color-border)` | **Desktop (`>= 60rem`):** `grid-template-columns: 1.1fr 1fr` |

---

## 15. Registry (`Registry`)

**Component:** `src/sections/site/Registry.tsx` · **CSS:** `src/sections/site/Registry.module.css` · **Section ID:** `#registry`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Arched villa-window gift cards | `.cards`, `.card` | `Reveal` (`<li>`) | — | `grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr))`; `bg: var(--white-paper); border-radius: 50% 50% 4px 4px / 6rem 6rem 4px 4px; border: 1px solid gold/40%; box-shadow: var(--shadow-soft)` | Responsive auto-fit grid |
| Circular registry icon medallion | `.icon` | `Icon` (`gift` / `plane` / `heart`, `26px`, `strokeWidth={1.2}`) | Inline SVG | `width: 4rem; height: 4rem; border-radius: 50%; border: 1px solid gold/55%; color: var(--wine); margin-top: 1rem` | Centered |
| Name, description & secondary CTA | `.name`, `.desc` | `ButtonAnchor` (`secondary`, `sm`) | — | `.name`: `--step-2`; `.desc`: `--step--1` `--espresso-soft` | Centered |

---

## 16. Section Divider & Wedding Party (`Divider`, `WeddingParty`)

**Components:** `src/components/ornaments/Divider.tsx`, `src/sections/site/WeddingParty.tsx` · **CSS:** `src/sections/site/WeddingParty.module.css` · **Section ID:** `#party`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Inter-section tulip divider | `.divider`, `.tulipDivider` | `Divider` | `src/assets/approved/tulip-foliage-divider.svg` | Centered above `#party` | Fluid width |
| Sage-wash section backdrop | `.section`, `.group`, `.groupTitle` | `WeddingParty` | — | `bg: radial-gradient(ellipse at 90% 10%, sage/14%, transparent 50%), var(--color-bg)`; `.groupTitle`: UI `0.72rem` uppercase `--gold-ink` | Centered |
| Portrait oval frames & cards | `.members`, `.member`, `.frame`, `.portrait`, `.pair` | `PartyMemberCard` + `ResponsiveImage` | `/media/wedding-party/<slug>-{320,480}.{avif,webp,jpg}` (15 people) | `.member`: `width: clamp(8.5rem, 28vw, 11rem)` (`[data-featured]`: `clamp(10rem, 36vw, 14rem)`; `[data-pair]`: `clamp(14.5rem, 62vw, 21.5rem)`); `.frame`: `padding: 6px; border-radius: 50%; border: 1px solid gold/60%`; `.portrait`: `border-radius: 50%; aspect-ratio: 4/5 !important` | **Tablet+ (`>= 48rem`):** parents group `column-gap: clamp(2.5rem, 6vw, 4.5rem)` |
| Role, name & bio text | `.role`, `.name`, `.desc` | `PartyMemberCard` | — | `.role`: script `1.3rem` `--wine`; `.name`: `1.35rem` weight `500`; `.desc`: `0.92rem` `--espresso-soft` | Centered |

---

## 17. RSVP Callout (`RsvpCallout`)

**Component:** `src/sections/site/RsvpCallout.tsx` · **CSS:** `src/sections/site/RsvpCallout.module.css` · **Section ID:** `#rsvp`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Full-bleed wine banner | `.section`, `.card` | `RsvpCallout` + `Reveal variant="unfold"` | — | `padding: var(--space-section) var(--gutter); bg: var(--wine)` + radial highlight + `--texture-paper`; `color: var(--ivory)`; `.card`: `width: min(100%, 34rem); text-align: center` | Full width |
| Wax seal accent | `.seal` | `WaxSealImage` (`width={66}`) | `/media/envelope/wax-seal-{160,320,480}.{avif,webp,png}` | `margin-bottom: 0.25rem` | Consistent |
| Eyebrow, title, body & ivory CTA | `.title`, `.body`, `.cta` | `ButtonLink` (`lg`, `variant="quiet"`) | — | Eyebrow `--rose-soft`; `.title`: `--step-4`; `.cta`: inverted `--btn-bg: var(--ivory)`, `--btn-fg: var(--wine)` (hover `#fff`) | Consistent |

---

## 18. Save the Date & Coordinator Contact (`ContactCalendar`)

**Component:** `src/sections/site/ContactCalendar.tsx` · **CSS:** `src/sections/site/ContactCalendar.module.css` · **Section ID:** `#contact`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Parchment section & 2-card grid | `.section`, `.grid`, `.panel` | `ContactCalendar` + `Reveal` | — | `bg: var(--parchment)` + `--texture-paper`; `overflow: hidden`; `.panel`: `padding: clamp(1.75rem, 5vw, 2.75rem); bg: var(--white-paper); box-shadow: var(--shadow-soft)` | **Desktop (`>= 52rem`):** 2 equal cols |
| Date, calendar buttons & coordinator links | `.title`, `.date`, `.actions`, `.error`, `.contact`, `.name`, `.role`, `.link`, `.availability` | `ButtonAnchor` / `Button` | `Icon` (`calendar`, `download`, `alert`, `mail`, `phone`) | `.date`: script `1.7rem` `--wine`; `.link`: `min-height: 44px`; `.error`: `--color-danger` | Wraps cleanly |
| Background cypress engraving | `.cypress` | `Botanical variant="cypress"` (`draw`) | Inline SVG (`200×120`) | `position: absolute; right: -1.5rem; bottom: 0; width: 9rem; height: 14rem; color: var(--sage); opacity: 0.35; pointer-events: none` | Bottom-right corner watermark |

---

## 19. Questions & Answers / FAQ (`Faq`, `Accordion`)

**Components:** `src/sections/site/Faq.tsx`, `src/components/ui/Accordion.tsx` · **CSS:** `src/sections/site/Faq.module.css`, `src/components/ui/Accordion.module.css` · **Section ID:** `#faq`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| FAQ container | `.section` | `Faq` (`container-narrow`) | — | `padding: var(--space-section) 0` | Max `38rem` |
| Hairline accordion rows & rotating `+` | `.accordion`, `.item`, `.trigger`, `.icon`, `.panel`, `.content` | `Accordion` | `Icon name="plus"` | `border-top/bottom: 1px solid var(--color-border)`; `.trigger`: `min-height: 56px; font-family: var(--font-display); font-size: var(--step-1)`; `.icon` `--wine`, rotates `45deg` on `data-open='true'`; `.panel` animates `open` fade+slide | Full width inside `38rem` |

---

## 20. Footer (`SiteFooter`)

**Component:** `src/sections/site/SiteFooter.tsx` · **CSS:** `src/sections/site/SiteFooter.module.css`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Dark espresso footer band | `.footer` | `SiteFooter` (`<footer>`) | — | `display: grid; justify-items: center; gap: 0.6rem; padding: clamp(3.5rem, 8vw, 5rem) var(--gutter) calc(3rem + env(safe-area-inset-bottom)); bg: var(--espresso); color: ivory/85%` | Full width |
| Gold couple monogram | — | `Monogram` (`size={56}`, `tone="gold"`) | Inline SVG (`64×64`) | Centered above names | Consistent |
| Names, date, replay link & legal copy | `.names`, `.date`, `.links`, `.replay`, `.privacy`, `.credit` | `SiteFooter` | — | `.names`: italic display `--step-2` `--ivory`; `.date`: UI `0.72rem` `letter-spacing: 0.26em`; links/replay: `--rose-soft`, `min-height: 44px`; `.privacy`/`.credit`: `0.72rem`, `opacity: 0.75` | Links wrap cleanly |

---

## 21. RSVP Page & Multi-Step Flow (`RsvpPage`, `RsvpFlow`, `RsvpSummary`)

**Components:** `src/pages/RsvpPage.tsx`, `src/sections/rsvp/RsvpFlow.tsx`, `src/sections/rsvp/RsvpSummary.tsx`, `src/sections/rsvp/ErrorSummary.tsx`, `src/components/ui/Field.tsx` · **CSS:** `src/pages/RsvpPage.module.css`, `src/sections/rsvp/Rsvp.module.css`, `src/components/ui/Field.module.css`

| Visual Element | Exact CSS Class | Component / Element | Asset / SVG Path | Position, Size, Rotation, Color & Visibility | Desktop / Mobile Responsive Settings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Page background & top nav bar | `.page`, `.bar`, `.back` | `RsvpPage` + `Monogram` (`size={34}`) | `Icon name="arrowLeft"` | `min-height: 100dvh; bg: radial rose-soft/35% + var(--color-bg)`; `.bar`: `max-width: 44rem; padding: 1rem 0` | Centered |
| Stationery RSVP paper sheet | `.main`, `.paper`, `.head`, `.greeting`, `.title`, `.deadline` | `RsvpPage` | `Icon name="clock"` | `width: min(100%, 44rem); padding: clamp(1.5rem, 5vw, 3rem); bg: var(--white-paper) var(--texture-paper); box-shadow: var(--shadow-paper); border-top: 3px solid var(--wine)` | Scales fluidly |
| Progress stepper & connector line | `.steps`, `.stepNum`, `.stepLabel` | `RsvpFlow` (`<ol>`) | `Icon name="check"` when done | `1.8rem` circular nodes; active: `--wine` bg / `--ivory` text; done: `--sage` bg; connecting `1px` line via `li:not(:last-child)::after` | Always 3–4 steps horizontal |
| Step transition panel | `.step`, `.stepTitle`, `.stepIntro` | `RsvpFlow` | — | `animation: stepIn var(--dur-base) var(--ease-paper)` (`translateX(10px)` → `0`) | Consistent |
| Guest card & child badge | `.guestBlock`, `.guestName`, `.tag`, `.plusOne`, `.seatMeter` | `RsvpFlow` | `Icon name="users"` | `border: 1px solid var(--color-border); border-radius: 8px; bg: white-paper/70%`; `.tag` pill `--parchment`; `.plusOne` dashed top rule | Consistent |
| Form fields & choice cards | `.input`, `.textarea`, `.select`, `.choice`, `.choice[data-checked]`, `.checkbox` | `Field.tsx` | CSS chevron (`selectWrap::after`) | `min-height: 48px; font-size: 1.0625rem` (prevents iOS zoom); `.choice` `min-height: 52px`, checked `--wine` border + `rose-soft/35%` bg | `choices[data-columns='2'|'3']` activates at `>= 30rem` |
| Song request row | `.songRow` | `RsvpFlow` | — | Stacked mobile | **>= `36rem`:** 2 equal cols |
| Error summary & submit error alerts | `.errorSummary`, `.submitError` | `ErrorSummary`, `RsvpFlow` | `Icon name="alert"` | Red border (`--color-danger`), `#fdf5f4` / `#fbeeee` bg | Full width |
| Review summary & confirmation box | `.summary`, `.summaryHead`, `.summaryList`, `.summaryStatus`, `.confirm` | `RsvpSummary`, `RsvpFlow` | `Icon name="check"` / `"close"` | `.summaryStatus`: `--color-danger` (`--color-success` when `data-attending='true'`); `.confirm`: `rose-soft/25%` bg, `wine/25%` border | Consistent |
| Confirmation wax seal | `.seal` | `WaxSealImage` (`width={76}`) | `/media/envelope/wax-seal-{160,320,480}.{avif,webp,png}` | Centered above `<h1>` on success state | Consistent |

---

## 22. Error, Dialog, Toast, Loading & Demo Overlays

| Visual Element | Exact CSS Class | Component Name | File Paths | Key Visual Styling | Responsive / Visibility |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Invalid/expired invitation card | `.page`, `.card`, `.title`, `.body`, `.contact`, `.actions` | `InvitationErrorView` | `src/sections/site/InvitationErrorView.tsx` + `.module.css` | Centered `30rem` white-paper card, `Monogram size={64}`, `--shadow-paper` | Full viewport centered |
| Modal dialog & right drawer | `.dialog`, `.panel`, `.header`, `.close`, `.body`, `.footer`, `.drawer` | `Dialog` | `src/components/ui/Dialog.tsx` + `Dialog.module.css` | Backdrop `rgb(40 28 26 / 0.45)` + `blur(2px)`; sizes `sm` (`26rem`), `md` (`36rem`), `lg` (`52rem`), `drawer` (`min(22rem, 88vw) × 100dvh`) | Slides in (`dialogIn` / `drawerIn`) |
| Toast notification stack | `.region`, `.toast`, `.mark`, `.close` | `ToastProvider` | `src/context/ToastContext.tsx` + `Toast.module.css` | `position: fixed; inset: auto 1rem 1rem auto; z-index: 900; bg: var(--espresso); color: var(--ivory)`; mark circle `--sage` / `--rose` / `--parchment` | Width `min(24rem, calc(100vw - 2rem))` |
| Loading dots & shimmer skeleton | `.state`, `.loader`, `.skeleton`, `.iconWrap`, `.iconError` | `LoadingState`, `Skeleton` | `src/components/ui/States.tsx` + `States.module.css` | 3 pulsing `--wine` dots (`pulse 1.2s`); parchment shimmer bars (`shimmer 1.6s`) | Centered |
| Unsaved preview banner *(editor)* | `.banner`, `.actions`, `.primary`, `.secondary` | `PreviewBanner` | `src/components/demo/PreviewBanner.tsx` + `.module.css` | `position: fixed; top: 0.75rem; left: 50%; z-index: 60; bg: var(--espresso); color: var(--ivory)` | Shown only while previewing |
| Floating demo controls *(demo builds only)* | `.root`, `.toggle`, `.dot`, `.panel`, `.personas`, `.reset` | `DemoControls` | `src/components/demo/DemoControls.tsx` + `.module.css` | `position: fixed; left: 0.75rem; bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 800`; amber dot `#f0b35a` | **<= `48rem`:** pill shrinks to `40×40` icon button; excluded from prod builds |

---

## 23. Approved SVG Assets & Responsive Media Inventory

### 23.1 Approved Decorative SVGs (`src/assets/approved/` via `src/config/approvedArt.ts`)

| `ApprovedArt` Key | File Path | Native `viewBox` / Size | Where Used |
| :--- | :--- | :---: | :--- |
| `tulipOpen` | `src/assets/approved/tulip-open.svg` | `300 × 460` | `Hero` (`.formalTulip`), `Welcome` (`.flower`) |
| `tulipBud` | `src/assets/approved/tulip-bud.svg` | `190 × 420` | `EnvelopeIntro` (`.deskBud`), `LoveStory` (`.tucked`), `Celebration` (`.cardsFlower`) |
| `tulipStemCurved` | `src/assets/approved/tulip-stem-curved.svg` | `260 × 580` | `EnvelopeIntro` (`.deskStem`), `InvitationLetter` (`.stem`), `Countdown` (`.fernLeft`), `Celebration` (`.tulip`) |
| `tulipBouquet` | `src/assets/approved/tulip-bouquet.svg` | `400 × 560` | Registered in `approvedArt.ts` (available) |
| `tulipFoliageDivider` | `src/assets/approved/tulip-foliage-divider.svg` | `600 × 92` | `Divider` (`.tulipDivider`), `Schedule` (`.flourish`) |
| `postmark` | `src/assets/approved/postmark-circular.svg` | `200 × 200` | `InvitationLetter` (`.postmark`) |
| `postageStamp` | `src/assets/approved/postage-stamp-montalcino.svg` | `240 × 300` | `InvitationLetter` (`.stamp`) |
| `postalCancellation` | `src/assets/approved/postal-cancellation-lines.svg` | `320 × 80` | Registered in `approvedArt.ts` (available) |
| `postalComposition` | `src/assets/approved/postal-composition.svg` | `560 × 360` | `EnvelopeIntro` (`.deskPostal`) |

### 23.2 Photography, Video & Audio Assets (`public/media/`)

| Media / Slot Key | Asset Path Pattern | Available Widths / Formats | Section |
| :--- | :--- | :--- | :--- |
| `envelopeVideo` | `public/media/envelope/envelope-opening.mp4` (`6s`), `envelope-opening-{start,end}.{webp,jpg}` | MP4, WebP, JPG | `EnvelopeIntro` |
| `waxSealImage` | `public/media/envelope/wax-seal-{w}.{ext}` | `160, 320, 480` (`avif, webp, png`) | `EnvelopeIntro`, `Hero`, `RsvpCallout`, `RsvpPage` |
| `A-01-letter-ivy-facade` | `public/media/letter/ivy-facade-{w}.{ext}` | `768, 1280, 1920, 2752` (`avif, webp, jpg`) | `InvitationLetter` backdrop |
| `A-02-letter-couple-photo` | `public/media/letter/photobooth-ring-{w}.{ext}` | `400, 720` (`avif, webp, jpg`) | `InvitationLetter` striped photo card |
| `A-03-venue-villa-hillside` | `public/media/venue/villa-hillside-{w}.{ext}` | `640, 1024, 1600` (`avif, webp, jpg`) | `Celebration` venue photo |
| `invitationFlatlay` | `public/media/invitation/photo-strip-flatlay-{w}.{ext}` | `640, 1024, 1600, 2400` (`avif, webp, jpg`) | `Hero` flat-lay print |
| `villaIllustration` | `public/media/venue/villa-illustration-{w}.{ext}` | `640, 1024, 1600` (`avif, webp, jpg`) | `Welcome` sketch |
| `heroPortrait` *(available)* | `public/media/couple/garden-portrait-{w}.{ext}` | `640, 960, 1440, 2048` (`avif, webp, jpg`) | Manifest (`media.ts`) |
| `ivyHedge` *(interim backup)* | `public/media/letter/ivy-hedge-{w}.{ext}` | `480, 800` (`avif, webp, jpg`) | Interim fallback for `A-01` |
| `storyKiss`, `storyWalk`, `storyVilla` | `public/media/couple/story-{kiss,walk,villa}-{w}.{ext}` | `400, 720` (`avif, webp, jpg`) | `LoveStory` chapters 1–3 |
| `gardenOval` | `public/media/couple/garden-oval-{w}.{ext}` | `480, 800` (`avif, webp, jpg`) | `LoveStory` chapter 4 |
| `dressSoftFlorals`, `dressSummerTailoring`, `dressEveningLayers` | `public/media/dress-code/{soft-florals,summer-tailoring,evening-layers}-{w}.{ext}` | `400, 720` (`avif, webp, jpg`) | `DressCode` inspiration cards |
| `portrait*` (15 portraits) | `public/media/wedding-party/{giulia-rossi,rafael-duarte,fiona-oconnell,meera-patel,freja-sorensen,kenji-nakamura,julien-moreau,arjun-patel,lucia-castellano,mateo-castellano,margaret-hartley,richard-hartley,clara-whitmore,astrid-sorensen,tobi-okafor}-{w}.{ext}` | `320, 480` (`avif, webp, jpg`) | `WeddingParty` |
| `music.src` | `public/media/music/demo-music-box-waltz.mp3` | MP3 (original procedural waltz) | `MusicPlayer` |

---

## 24. Available / Unused Ornament Components in Repository

These reusable SVG components exist in `src/components/ornaments/` and are ready to use, though not currently mounted on the public wedding page:

| Component | File Path | Description / Visual Style |
| :--- | :--- | :--- |
| `WaxSeal` | `src/components/ornaments/WaxSeal.tsx` | Procedural SVG wax seal (`wine` / `ivory`) with couple initials & irregular edge (superseded by photographed `WaxSealImage`). |
| `IllustratedStamp` | `src/components/ornaments/IllustratedStamp.tsx` | Perforated SVG stamp with Tuscan villa vignette and optional circular postmark (`wine` / `sage`). |
| `PressedFlower` | `src/components/ornaments/PressedFlower.tsx` | Translucent pressed `rose` or `gypsophila` SVG illustration. |
| `Ribbon` | `src/components/ornaments/Ribbon.tsx` | Soft dusty-rose draped silk ribbon SVG (`#d9b8b2` → `#bf918d`). |
| `RoseLineArt` | `src/components/ornaments/LineArt.tsx` | Fine-line engraved garden rose SVG (`160×250`, supports `draw`). |
| `Botanical` (`olive`, `fern`) | `src/components/ornaments/Botanical.tsx` | Olive branch (`olive` used inside `ImagePlaceholder`) and `fern` fine-line SVG engravings (`200×120`, supports `draw`). |
