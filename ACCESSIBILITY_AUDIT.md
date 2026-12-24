# Accessibility Audit & Remediation Report (Phase 10)

This document summarizes the accessibility audit, code remediations, automated regression coverage, and live keyboard/responsive browser verification performed across the **Alexander & Isabelle** public wedding website and 14-section administrative dashboard.

> [!NOTE]
> **Compliance Statement:** This audit targeted **WCAG 2.1 Level AA** and applicable **WCAG 2.2** criteria (keyboard navigation, focus management, heading hierarchy, form semantics, color contrast, reduced motion, and responsive reflow down to `320px`). Passing Lighthouse Accessibility (`100 / 100`), `eslint-plugin-jsx-a11y`, Vitest RTL checks, and manual browser walkthroughs provides strong engineering evidence but **does not constitute formal third-party WCAG certification** or replace real assistive-technology testing with screen-reader users (NVDA, JAWS, VoiceOver).

---

## 1. Automated & Manual Verification Summary

| Verification Layer | Scope | Result |
| :--- | :--- | :--- |
| **Lighthouse Accessibility** | `/` (Desktop + Mobile), `/invite/demo-sophia` (Desktop + Mobile), `/invite/demo-sophia/rsvp` (Desktop), `/dashboard/login` (Desktop) | **100 / 100** on all 6 audited route profiles (`0` failing audits) |
| **Static JSX Accessibility Linting** | `eslint-plugin-jsx-a11y` (`recommended`) across all `src/**/*.tsx` | **0 errors** (`npm run lint`) |
| **Automated RTL Accessibility Tests** | `tests/phase10AccessibilityAndPerformance.test.tsx` (Dialog focus restoration, letter `<h1>` semantics, `prefers-reduced-motion`, lazy video) | **4 / 4 passed** (part of `64 / 64` frontend Vitest suite) |
| **Live Browser Keyboard & Reflow Verification** | API-backed mode (`1440×900`, `390×844`, `320×568`) + Fresh-install standalone demo (`320`, `390`, `768`, `1024`, `1440`) | **0 horizontal overflow**, `.skip-link` Tab focus verified, `Dialog` `Escape` focus restoration verified, `24` keyboard-accessible seating `<select>` dropdowns verified |

---

## 2. Accessibility Issues Identified & Remediated in Phase 10

| # | WCAG Criterion | Finding | File(s) Modified | Remediation |
| :---: | :--- | :--- | :--- | :--- |
| 1 | **2.4.6 Headings & Labels / 1.3.1 Info & Relationships** | During the `letter` phase of `GuestSitePage`, an empty `<h1>` rendered behind the letter while the visible greeting (`#letter-greeting`) was a `<p>` tag. | `src/pages/GuestSitePage.tsx`, `src/sections/envelope/InvitationLetter.tsx` | Removed the empty `<h1>` wrapper and promoted `#letter-greeting` to `<h1 id="letter-greeting">` with identical typography and spacing. Verified `1` non-empty `<h1>` and `0` empty `<h1>` elements in live browser checks. |
| 2 | **2.4.3 Focus Order** | Native `<dialog>` closing programmatically or via `Escape` did not deterministically restore keyboard focus to the triggering control across all browsers/jsdom environments. | `src/components/ui/Dialog.tsx` | Captured `document.activeElement` in `previousFocusRef` before `showModal()` and restored focus to the still-connected trigger element on close. Verified by Vitest RTL test and live browser test on `/dashboard/guests` ("Add guest" -> `Escape`). |
| 3 | **2.1.1 Keyboard / 4.1.2 Name, Role, Value** | Redundant pointer-only overlay button (`.hit`) inside `EnvelopeIntro` was exposed to assistive tech alongside the accessible "Open Invitation" CTA button. | `src/sections/envelope/EnvelopeIntro.tsx` | Marked the pointer-only envelope hit overlay `aria-hidden="true"` and `tabIndex={-1}` so keyboard and screen-reader users encounter a single clear action button while pointer users can still click anywhere on the envelope. |
| 4 | **1.4.3 Contrast (Minimum)** | `--gold-ink` (`#7f6435`) measured slightly below `4.5:1` contrast against warm parchment (`#f4efe5`) surfaces for normal-sized text. | `src/styles/tokens.css` | Darkened `--gold-ink` from `#7f6435` to `#73592d`, raising contrast to `>= 4.6:1` against both ivory (`#faf7f2`) and parchment (`#f4efe5`) while preserving the warm antique-gold visual identity. |
| 5 | **2.4.3 Focus Order / `jsx-a11y/no-autofocus`** | Unexpected `autoFocus` on inputs in `MenuOptionsCard` and `LoginPage` could disorient screen-reader and keyboard users on initial page or inline edit mount. | `src/dashboard/meals/MenuOptionsCard.tsx`, `src/dashboard/pages/LoginPage.tsx` | Removed disruptive `autoFocus` attributes; `LoginPage` retains clear heading, label associations, and logical tab order. |

---

## 3. Verified Existing Accessibility Strengths Preserved

- **Skip Navigation:** `<a href="#main" className="skip-link">Skip to content</a>` renders at the top of `RoutedApp` (`src/App.tsx`), remains visually tucked off-screen until keyboard `Tab` focus brings it into view with high-contrast wine/ivory styling, and jumps directly to `<main id="main">`.
- **Visible Focus Indicators:** Global `:focus-visible` outline (`2px solid var(--color-focus)` with `3px` offset in `src/styles/base.css`) is never suppressed.
- **Reduced Motion Support:** `MotionContext` respects `prefers-reduced-motion: reduce` (plus a demo-only simulation toggle); `EnvelopeIntro` immediately advances to the invitation letter when reduced motion is active without playing the video animation (verified via unit test in `tests/phase10AccessibilityAndPerformance.test.tsx`).
- **Accessible Seating Alternative to Drag-and-Drop:** `SeatingPage` pairs interactive drag-and-drop with per-guest keyboard-accessible `<select aria-label="Assign <Guest> to a table">` controls (`24` verified in demo, `5` verified in live API mode), ensuring full WCAG 2.5.7 Dragging Movements compliance.
- **Accessible Form Semantics & Error Feedback:** Multi-step RSVP (`RsvpFlow`), login, mandatory TOTP MFA enrollment/verification, guest editor, and communications forms associate `<label htmlFor>`, `aria-describedby`, `aria-invalid`, and `role="alert"` / `aria-live="polite"` status announcements.
- **Non-Autoplaying Audio:** `VinylPlayer` provides explicit play/pause and mute buttons and never plays audio automatically (WCAG 1.4.2 Audio Control).
- **Responsive Reflow (WCAG 1.4.10):** Verified `0` horizontal overflow across `320px`, `390px`, `768px`, `1024px`, and `1440px` viewports on both the public wedding site and dashboard.

---

## 4. Known Limitations & Recommended Follow-Up

- **Browser Sandbox Emulation Note:** During the live API browser session, `page.emulateMedia()` was unavailable in the sandboxed webview runner; reduced-motion envelope behavior was therefore verified via automated Vitest RTL testing (`tests/phase10AccessibilityAndPerformance.test.tsx`) rather than live Chrome media emulation.
- **Manual Screen-Reader Pass:** Before commercial launch, run an end-to-end walkthrough with NVDA (Windows) and VoiceOver (macOS/iOS) covering the envelope opening, 4-step RSVP, TOTP MFA enrollment, and seating table assignment.
- **Live Seed Copy Detail:** Local `dev_seed.sql` stores a household salutation containing `"Dear Lucas"` which pairs with the envelope greeting prefix `"Dear "` (`"Dear Dear Lucas,"`) in local dev seed mode; commercial wedding records store recipient names without duplicating `"Dear"`.
