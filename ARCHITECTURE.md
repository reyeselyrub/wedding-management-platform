# Architecture

This document explains how the project is put together and why. It covers the guest site, the RSVP flow, the couple dashboard, and the service layer that will let Phase 2 add a real backend without UI changes.

## 1. Layers

```
┌────────────────────────────────────────────────────────────────────┐
│ pages/ · sections/ · dashboard/pages/      (screens)               │
│ components/ui · components/ornaments       (presentational)        │
├────────────────────────────────────────────────────────────────────┤
│ context/   WeddingContext · AuthContext · InvitationContext ·      │
│            MotionContext · ToastContext                             │
├────────────────────────────────────────────────────────────────────┤
│ domain/    permissions · rsvpValidation · emailTemplates · songs   │  pure, shared
├────────────────────────────────────────────────────────────────────┤
│ services/contracts.ts   ←  the only API the UI knows               │
│ services/index.ts       ←  picks the implementation                │
│   ├─ mock/  (Phase 1: in-browser DB, latency, failures, audit)     │
│   └─ api/   (Phase 2: HTTP client is ready, services to be written)│
└────────────────────────────────────────────────────────────────────┘
```

Rules the code follows:

1. **UI code imports services only from `@/services`**, never from `services/mock`. The one exception is `@/services/demo`, the presenter tools, which only demo components use.
2. **Components never import `wedding.config.ts`.** They call `useWedding()`. The config seeds the mock database, and the website editor can then change it at runtime.
3. **Validation lives in `domain/`** and runs twice: in the form, for instant feedback, and again inside the service, the way a server would. `validateSubmission` is the same function the Phase 2 server should port.
4. **Services return copies** (`structuredClone`). Nothing can change stored data by reference, just as with a real API.

## 2. Routes

| Path | Component | Notes |
| --- | --- | --- |
| `/` | `GuestSitePage` | Public site. RSVP asks for the personal link. |
| `/invite/:token` | `GuestSitePage` | Resolves the token and personalises the site |
| `/invite/:token/rsvp` | `RsvpPage` (lazy) | Multi-step RSVP |
| `/rsvp` | `RsvpPage` | Explains how to find the personal link |
| `/demo` | `DemoHubPage` (lazy) | Portfolio hub. Shows a 404 when demo mode is off. |
| `/dashboard/*` | `DashboardApp` (lazy) | Has its own `AuthProvider` and nested routes |
| `*` | `NotFoundPage` | |

Dashboard routes: `login`, index (overview), `guests`, `guests/import`, `invitations`, `rsvps`, `plus-ones`, `meals`, `seating`, `communications`, `songs`, `messages`, `website`, `exports`, `team`. Every page is a lazy chunk. `RequireSession` redirects to the login page. `RequirePermission` shows a clear notice instead of a blank page.

## 3. Guest experience

### Envelope → letter → site

(Update 2: the letter now ends with "Enter our wedding", and the former formal-invitation scene — flat-lay + names card — is the website's homepage hero, `sections/site/Hero.tsx`.)

`GuestSitePage` is a small state machine with three phases: `envelope`, `letter` and `site`.

- The phase is remembered in `sessionStorage` under `ai:envelope-opened:<token|public>`. The intro plays once per browser session per invitation, and "Replay the envelope" in the footer resets it.
- `EnvelopeIntro` shows the poster frame and a real **Open invitation** button, then plays the muted video. If the video stalls for 3.5 s or errors, it falls back to the end frame. With reduced motion, the button shows the opened envelope straight away, without playing the video.
- The guest site chunk is preloaded while the envelope plays, so the reveal doesn't wait on the network.

### Personalisation

`InvitationProvider` calls `invitationService.resolveToken(token)` and exposes a guest-safe `InvitationContext`: the household salutation, the member first names, the seat count, the plus-one flag and the RSVP. **Emails, phone numbers, notes and other households are never sent to the guest side.** Unknown, expired and revoked tokens each get their own friendly page (`InvitationErrorView`).

### Countdown and calendar

- `utils/countdown.ts` computes `upcoming | today | past` in the **venue's time zone**, so "today" is correct for guests abroad.
- `utils/calendar.ts` builds the Google Calendar URL and an RFC 5545 `.ics` file (escaping, 75-octet line folding, `VALARM`) from the same config.
- `utils/clock.ts` is the single source of "now". In demo mode the presenter can time-travel, and every countdown, deadline check and badge follows.

### RSVP

`RsvpFlow` has four steps: **attendance**, **details** (meals, dietary notes, plus-one name), **extras** (song, message) and **review**.

- The draft lives in `useRsvpDraft`. Each step validates only its own fields with the shared `domain/rsvpValidation.ts`. Errors appear in an error summary linked to the fields, and focus moves to the summary.
- The review step requires an explicit "These details are correct" checkbox. `RsvpSubmission.confirmed` is typed as the literal `true`.
- On submit, the mock service re-validates everything, enforces the deadline with the app clock, and maps `VALIDATION` field errors back to the right step.
- Guests can edit their reply until `rsvp.editableUntil`. After that, the page explains that responses are closed and shows who to contact.

## 4. Couple dashboard

### Shell

`DashboardLayout` provides the sidebar (grouped navigation from `navigation.ts`), a topbar with a countdown chip, the signed-in user and role, a **Demo session** pill, a dismissible demo banner, and a mobile drawer built on native `<dialog>`.

### Shared building blocks (`dashboard/components`)

| Component | Purpose |
| --- | --- |
| `DataTable` | Real `<table>` semantics, sortable headers with `aria-sort`, pagination, empty states |
| `Toolbar` | `SearchInput`, `FilterSelect`, `FilterChips` (toggle buttons with `aria-pressed` and counts) |
| `AsyncBoundary` | Loading, error and retry, and keeps stale data visible while refreshing |
| `Can` / `PermissionNotice` / `RequirePermission` | Permission-aware UI (not a security boundary) |
| `HistoryTimeline` | Renders audit events |
| `useCopy` | Clipboard with a toast fallback |

### Pages

| Page | Highlights |
| --- | --- |
| Overview | Stats, response progress, recent responses, generated tasks, activity feed |
| Guest list | Search, filters (RSVP, seating, archived), sort, pagination; view drawer with history; edit (details, reply, meal); **Add guest** (one or several people, new or existing household, duplicate check); archive and restore with confirmation; resend; copy link |
| Import | Upload CSV/XLSX → preview → column mapping (auto-guessed) → validation, with invalid rows, duplicates in the file and duplicates of existing guests → review → confirm. Has a template and a sample file with deliberate errors. |
| Invitations | Status chips (synced to `?status=`), a "Needs follow-up" filter, sent/opened/reminder dates, history drawer, resend, copy link |
| RSVP tracking | Response rate, filters including `?filter=follow_up`, per-household detail drawer with per-member answers and audit history |
| Plus-ones | Allow or disallow per household. Removing a confirmed plus-one is blocked with a `CONFLICT` error and explained in a toast. |
| Meals | Totals per category and per option, derived from RSVPs; missing selections; dietary list with table; **menu options manager** (add, edit, reorder, deactivate, delete with reassign, guest-view preview) backed by `mealService`; per-guest meal edits |
| Seating | Create, rename, resize and delete tables; assign and move guests; remaining seats; unassigned list; over-capacity warnings that flag without blocking |
| Email reminders | Three templates, audience filter, live recipient list, rendered preview with merge fields, test send, simulated send with confirmation, history |
| Song requests | Duplicates grouped (normalised title and artist) into vote counts; CSV export |
| Guest messages | Masonry wall with search and sort |
| Website editor | Form-based editing of 14 sections, client validation with a linked error list, preview on the real guest site, unsaved-changes guard, save and publish |
| Export data | Seven datasets as CSV or Excel, plus a single workbook |
| Team & roles | Team list with role changes, and a role × permission matrix |

### Website editor preview

`WeddingContext` holds the saved wedding and an optional preview. **Preview site** calls `setPreview(draft)` and navigates to `/`. Every guest section re-renders with the draft, and a `PreviewBanner` offers "Back to editor" or "Exit preview". When the editor mounts while a preview is active, it resumes from the previewed draft, so nothing is lost. Saving clears the preview and refreshes the context.

Changing the wedding date shifts the ceremony, reception, timeline moments and shuttles by the same number of days. `utils/zonedTime.ts` recalculates each UTC offset from the IANA time zone, so a date that crosses a DST change stays correct.

### Roles and permissions

`domain/permissions.ts` maps five roles to eight permissions:

| | guests | rsvps | seating | website | comms | export | users | settings |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Owner | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Partner | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Planner | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | | |
| Coordinator | | ✓ | ✓ | | | ✓ | | |
| Viewer | | | | | | | | |

The UI hides or disables what a role can't do. **Each mock service method also calls `requireSession(permission)`**, so the demo behaves like a server that enforces permissions. That check still runs in the browser, so it is not security. See BACKEND_INTEGRATION.md.

## 5. Mock backend (`services/mock`)

- `db.ts` keeps an in-memory `MockDatabase`, built by `buildSeed()`, mirrored to `localStorage['ai:demo-db']` and versioned with `SCHEMA_VERSION`. `mutate(fn)` applies a change, persists it and notifies subscribers.
- `network.ts → simulateRequest()` adds 220–650 ms latency. It also supports a "slow network" mode and a "fail every request" mode from the Demo panel, so loading and error states are real.
- Every write appends an `AuditEvent`: sent, opened, RSVP submitted or updated, reminder, seating change, website update and so on. Those events drive the history timelines and the activity feed.
- `session.ts` stores a demo session (`kind: 'demo'`, 8 hours) and provides `requireSession(permission?)`.
- The email service never sends anything. It writes `EmailRecord { status: 'simulated' }`, and `isDeliveryConfigured()` returns `false`.

## 6. Styling and motion

- Tokens in `styles/tokens.css`: the palette (ivory, parchment, rose, wine, sage, espresso, gold), semantic colours, a fluid type scale, spacing, radii, shadows and motion durations.
- **CSS Modules** with `camelCaseOnly`. Each component owns its styles, and the dashboard shares one `dashboard.module.css` for its common patterns.
- The guest site uses serif typography and stationery details (scalloped paper masks, wax seal, SVG botanicals that draw themselves in). The dashboard uses Manrope for density and legibility, with the same palette.
- `MotionProvider` sets `data-motion="full|reduced"` on `<html>` from the OS setting or the demo override. `Reveal` (variants rise, unfold, settle, uncover, fade) uses IntersectionObserver and animates only `opacity`, `transform` and `clip-path`. With reduced motion, content appears immediately.

## 7. Performance

- Routes are split into chunks: guest site sections, RSVP, dashboard, and each dashboard page. Spreadsheet libraries load only on import or export.
- Images are served through `<picture>` with AVIF → WebP → JPEG, width-based `srcset` and `sizes`, lazy loading and reserved aspect ratios.
- The envelope video is cropped to its useful area, muted and has no audio track, uses faststart (~1.2 MB), and preloads its poster.
- Fonts are variable and self-hosted, with `font-display: swap`.

## 8. Testing approach used in Phase 1

- `tsc -b` in strict mode with `noUncheckedIndexedAccess` runs on every build.
- Browser checks were scripted with Playwright against the dev server: 320, 375, 390, 430, 768, 1024 and 1440 px, with horizontal overflow and console errors checked on every guest and dashboard page, plus reduced-motion runs. End-to-end flows covered RSVP, seating, simulated emails, plus-one conflicts, website editor preview and save, CSV/XLSX exports and viewer-role restrictions.
- Recommended for Phase 2: unit tests for `domain/*` and `utils/*` with Vitest, contract tests that run the same suite against the mock and HTTP services, and Playwright E2E in CI.
