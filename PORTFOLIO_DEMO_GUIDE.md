# Portfolio Demo & Reviewer Guide

This guide explains how to explore the **Alexander & Isabelle** wedding platform in standalone portfolio demo mode (zero credentials or backend required), how the demo isolates itself from the real production backend, how all 14 dashboard modules compare across modes, and how to optionally run the full local backend stack.

---

## 1. Standalone Demo Quick Start

```bash
npm ci
npm run dev
```

- **Supported Runtime:** Node.js `>= 20.19.0`, npm `>= 10.0.0` (verified on Node `v24.18.0` / npm `11.16.0`).
- **Requirements:** None — no Docker, no Supabase, no Cloudflare Worker, no Mailpit, no Resend account, and no `.env` secrets.
- **Local URL:** Check the terminal output printed by Vite (defaults to `http://127.0.0.1:5173/`, or automatically picks the next available port).

---

## 2. Discovering the Three Core Experiences

### A. Public Editorial Wedding Website (`/`)
- Animated burgundy envelope with ivory wax seal (supports reduced motion and replay).
- Full invitation letter, couple photography, *Our Story* timeline, live timezone-aware countdown, procedural vinyl music player (*A Waltz for the Garden*, click Play — never autoplays), *Where & When*, *Wedding Party*, *Dress Code*, *Travel*, *Registry*, and *FAQ*.

### B. Personalized Guest Invitations (`/invite/:alias`)
Fictional demo aliases allow immediate exploration without real 256-bit invitation tokens:

| Route | Fictional Persona | Demonstrated Workflow |
| :--- | :--- | :--- |
| `/invite/demo-sophia` | *Sophia & Daniel* (Couple) | Pending household RSVP, individual meal & dietary selection, song request, private message |
| `/invite/demo-marcus` | *Marcus* (Single, plus-one allowed) | Naming and configuring an authorized plus-one |
| `/invite/demo-okafor` | *Adaeze, Chidi, Nneka & Tobi* (Family of 4) | Multi-member household with adult & child menu eligibility |
| `/invite/demo-eleanor` | *Eleanor* (Single, no plus-one) | Enforced single-seat invitation without plus-one controls |
| `/invite/demo-moreau` | *Julien & Camille* (Already responded) | Reopening and editing a confirmed RSVP |
| `/invite/demo-harriet` | *Harriet* (Declined) | Declined RSVP confirmation & edit state |
| `/invite/demo-expired` | Expired link edge case | Controlled expired-invitation error screen |
| `/invite/demo-revoked` | Revoked link edge case | Controlled revoked-invitation error screen |
| `/invite/not-a-real-token` | Unknown link edge case | Controlled not-found invitation screen |

### C. Wedding Management Dashboard (`/dashboard/login`)
- Click any fictional role on `/dashboard/login` to explore role-adapted UI behavior (**Owner**, **Partner**, **Planner**, **Coordinator**, **Viewer**).
- Note: Demo role selection is strictly an in-browser simulation (`sessionStorage` key `ai:demo-session`). Real authentication, mandatory TOTP MFA (AAL2), and PostgreSQL RLS enforcement are implemented in the real API-backed mode (`npm run dev:full`).

### D. Discreet Presenter Controls (`/demo` & Floating `Demo` Panel)
- **`/demo`** provides a structured hub linking every persona, role description, and edge case.
- The floating **`Demo`** button (rendered only in `--mode demo` builds and stripped completely from production builds) lets reviewers switch personas, time-travel (wedding week, wedding morning, after wedding, after RSVP deadline), toggle reduced motion or simulated network latency/failure, and reset all fictional data.

---

## 3. Fictional Dataset, Persistence & Demo Reset

- **Fictional Seed (`src/data/demo/`):** 23 households, 40+ fictional guests (couples, singles, families with children, confirmed & pending plus-ones, attending/declined/pending statuses, dietary notes, full & available seating tables, approved & pending song requests, read & unread private messages, and simulated communication history). All emails use reserved `@example.com` / `@example.invalid` domains; phone numbers use fictional `+1 555 01xx` / `+44 7700 900xxx` / `+39 0577 000 xxx` ranges.
- **Wedding Date Strategy:** The fictional wedding is set to **June 12, 2027** (`Europe/Rome`, RSVP deadline **April 30, 2027**) so the live countdown and RSVP flows remain open in real time while the floating **Demo** panel also supports one-click time travel to wedding day or post-deadline states.
- **Browser Persistence (Honest Scope):**
  - Demo mutations persist in your local browser's `localStorage` (`ai:demo-db`) across page reloads and tabs on the same origin.
  - Demo role sign-in persists per tab in `sessionStorage` (`ai:demo-session`).
  - Nothing is ever transmitted to any server or third-party service.
- **Resetting Demo State:** Open the floating **Demo** panel -> click **Reset demo data** -> confirm in the dialog. This restores the clean seed dataset, clears `ai:demo-session`, resets envelope-opened flags, clears clock/network overrides, and reloads cleanly. Reset controls never exist in API-backed or production builds and can never touch PostgreSQL records.

---

## 4. Sample Guest Import Spreadsheets

Two strictly fictional CSV fixtures are included for testing `/dashboard/guests/import`:

1. **[docs/samples/sample-guests-valid.csv](docs/samples/sample-guests-valid.csv)** — 6 valid fictional guests across 3 households (couple, family with child, single with plus-one allowed). Imports cleanly with 0 errors.
2. **[docs/samples/sample-guests-validation-test.csv](docs/samples/sample-guests-validation-test.csv)** — Deliberately includes an invalid email, missing first name, formula-leading household (`=SUM(1+1)` blocked by CSV formula protection), and an existing-guest duplicate (*Eliza Vance*) to demonstrate validation and duplicate-skipping workflows.

---

## 5. Complete Feature-Status Matrix (All 14 Dashboard Sections & Public Experience)

| Module / Route | Standalone Demo (`npm run dev`) | Real Local Backend (`npm run dev:full`) | Automated Tests | Browser Verified | Deferred / Future Notes |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Public Wedding Site (`/`) | Implemented (fictional config) | Implemented (`GET /api/v1/public/weddings/:slug`) | Yes | Yes (Desktop & Mobile) | Phase 10 image/a11y polish |
| Personalized Invitations (`/invite/:token`) | Implemented (demo aliases) | Implemented (256-bit AES-256-GCM + HttpOnly guest session) | Yes | Yes (Desktop & Mobile) | — |
| Guest RSVP Flow (`/invite/:token/rsvp`) | Implemented (localStorage) | Implemented (ACID RPC + revision fencing + idempotency) | Yes | Yes (Desktop & Mobile) | — |
| 1. Overview (`/dashboard`) | Implemented | Implemented (`/api/v1/dashboard/overview` + `/activity`) | Yes | Yes | — |
| 2. Guest List (`/dashboard/guests`) | Implemented | Implemented (`/api/v1/guests` + `/households`) | Yes | Yes | — |
| 3. Import Guests (`/dashboard/guests/import`) | Implemented (CSV/XLSX) | Implemented (`/api/v1/guests/import/*` atomic commit) | Yes | Yes | — |
| 4. Invitations (`/dashboard/invitations`) | Implemented (simulated send) | Implemented (stable link copy, bulk, revoke/rotate) | Yes | Yes | — |
| 5. RSVP Tracking (`/dashboard/rsvps`) | Implemented | Implemented (`/api/v1/rsvps` + admin overrides) | Yes | Yes | — |
| 6. Plus-Ones (`/dashboard/plus-ones`) | Implemented | Implemented (`/api/v1/households/:id/plus-one`) | Yes | Yes | — |
| 7. Meals & Menu (`/dashboard/meals`) | Implemented | Implemented (`/api/v1/meal-options` + `/meals/summary`) | Yes | Yes | — |
| 8. Seating (`/dashboard/seating`) | Implemented | Implemented (advisory locks + atomic transfers + catering) | Yes | Yes | — |
| 9. Song Requests (`/dashboard/songs`) | Implemented | Implemented (grouping + moderation + DJ playlist) | Yes | Yes | — |
| 10. Guest Messages (`/dashboard/messages`) | Implemented | Implemented (`guests.manage` RBAC + shared read state) | Yes | Yes | — |
| 11. Communications (`/dashboard/communications`) | Implemented (`simulated` only) | Implemented (Outbox + Local Mailpit + Svix webhooks) | Yes | Yes | **Phase 7B:** Hosted Resend & Cron activation |
| 12. Website Editor (`/dashboard/website`) | Implemented | Implemented (`/api/v1/wedding` + `/wedding/settings`) | Yes | Yes | — |
| 13. Export Data (`/dashboard/exports`) | Implemented (CSV/XLSX) | Implemented (server formula-safe CSV + XLSX JSON) | Yes | Yes | — |
| 14. Team & Roles (`/dashboard/team`) | Implemented (role picker) | Implemented (GoTrue invites, mandatory TOTP MFA, RBAC) | Yes | Yes | — |

---

## 6. Optional Full-Stack Local Development

To run the real backend locally (requires Docker Desktop):

```bash
npm ci
npm run db:start
npm run db:reset
npm run auth:setup-local
npm run auth:provision-test-user
npm run dev:full
```

- Local API-mode frontend: `http://127.0.0.1:5173`
- Local Cloudflare Worker API: `http://127.0.0.1:8787`
- Local Mailpit email capture UI: `http://127.0.0.1:54324`
- Run full backend tests: `npm run db:test`, `npm run test:worker`, `npm run test:integration`
- Stop local infrastructure: `Ctrl+C` on `dev:full`, then `npm run db:stop`.

---

## 7. Portfolio Screenshot Inventory

All documentation screenshots in `docs/screenshots/` were captured from the live running application using exclusively fictional data and contain zero passwords, MFA secrets, real invitation tokens, or personal paths:

- `docs/screenshots/01-wedding-homepage.png` — Public wedding homepage (`1440×900`)
- `docs/screenshots/02-mobile-invitation.png` — Mobile invitation card (`390×844`)
- `docs/screenshots/03-dashboard-rsvp-tracking.png` — RSVP Tracking dashboard (`1440×900`)
- `docs/screenshots/04-dashboard-seating.png` — Interactive Seating & Table Catering (`1440×900`)
- `docs/screenshots/05-dashboard-meals.png` — Meals & Menu Configuration (`1440×900`)
- `docs/screenshots/06-dashboard-communications.png` — Communications & Delivery History (`1440×900`)

---

## 8. Asset Inventory & Provenance Summary

| Asset Category | Locations | Provenance / License Status | Publication Status |
| :--- | :--- | :--- | :--- |
| **Demo Music Track** | `public/media/music/demo-music-box-waltz.mp3` | Original procedural composition synthesized by `scripts/generate-demo-music.py` (zero samples or third-party melodies) | **Cleared (Original)** |
| **Self-Hosted Web Fonts** | `@fontsource-variable/cormorant-garamond`, `eb-garamond`, `manrope`, `@fontsource/pinyon-script` | SIL Open Font License 1.1 (via npm Fontsource packages) | **Cleared (OFL 1.1)** |
| **Code-Drawn SVG Ornaments** | `src/components/ornaments/*` (`LaceTrim`, `LineArt`, `Monogram`, `PressedFlower`, etc.) | Original project code | **Cleared (Original)** |
| **Couple, Story, Dress Code, Venue, Letter, Invitation & Wedding Party Images + Wax Seal** | 28 private masters in `assets-source/` → 207 responsive derivatives in `public/media/` | **Google Flow** (owner-confirmed AI-generated images; `0` PII/GPS/paths; C2PA preserved) | **Documented** ([ASSET_LICENSES.md](ASSET_LICENSES.md)) |
| **Envelope Opening Video & Stills** | `public/media/envelope/envelope-opening.mp4` + `-{start,end}.{jpg,webp}` | **Google Flow** (owner-confirmed AI-generated video + stills; `0` PII/GPS/paths; C2PA preserved) | **Documented** ([ASSET_LICENSES.md](ASSET_LICENSES.md)) |
| **Editorial Botanical & Postal SVGs** | `src/assets/approved/*.svg` (9 SVG files) + `public/favicon.svg` | **Anthropic Claude** (owner-confirmed AI-generated SVG artwork; `0` PII/GPS/paths; C2PA preserved) | **Documented** ([ASSET_LICENSES.md](ASSET_LICENSES.md)) |
| **External Links (User-Initiated Only)** | Google Maps / Apple Maps queries & `https://example.com/demo/*` hotel/registry placeholders | Zero automatic external network requests on page load; links open only when clicked | **Cleared** |
