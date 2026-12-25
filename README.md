# Alexander & Isabelle — Editorial Wedding Platform & Management Dashboard

A full-stack, multi-tenant luxury wedding invitation website and planning platform built by **Eva Coding Studio**.

The project pairs an editorial guest invitation experience (animated wax-sealed envelope, personalized household greeting, vinyl music player, countdown, interactive story timeline, and multi-step RSVP flow) with a **14-section wedding management dashboard** backed by a **Cloudflare Worker BFF**, **PostgreSQL Row-Level Security (RLS)**, **mandatory TOTP MFA**, **AES-256-GCM invitation credentials**, **atomic transactional RSVPs & seating**, **CSV/XLSX imports & exports**, and a **transactional email outbox**.

> [!NOTE]
> **Three Ways to Explore:**
> 1. **Live Hosted Portfolio Demo:** **[https://wedding-management-platform.pages.dev/](https://wedding-management-platform.pages.dev/)** — free-tier static Cloudflare Pages deployment with fictional data, simulated auth/email, zero backend API, and zero credentials required.
> 2. **Local Standalone Portfolio Demo (`npm ci && npm run dev`):** Runs completely in the browser with fictional data, zero Docker, zero Supabase, zero API keys, and zero external accounts.
> 3. **Optional Full-Stack Local Backend (`npm run dev:full`):** Runs the actual Cloudflare Worker (`workerd`), local Supabase PostgreSQL + GoTrue Auth + mandatory TOTP MFA, and local Mailpit SMTP email capture.
>
> Live commercial deployment and hosted Resend email activation are intentionally deferred (**Phase 7B**); the hosted demo does **not** use production authentication, databases, or real email delivery, and this repository contains zero real client data or credentials.

---

## Preview

| Public Invitation & Editorial Design | Mobile Invitation (`390×844`) |
| :---: | :---: |
| ![Public Wedding Homepage](docs/screenshots/01-wedding-homepage.png) | ![Mobile Wedding Invitation](docs/screenshots/02-mobile-invitation.png) |

| RSVP Tracking Dashboard | Interactive Seating & Table Catering |
| :---: | :---: |
| ![RSVP Tracking Dashboard](docs/screenshots/03-dashboard-rsvp-tracking.png) | ![Interactive Seating Dashboard](docs/screenshots/04-dashboard-seating.png) |

| Meals & Menu Configuration | Transactional Communications |
| :---: | :---: |
| ![Meals & Menu Dashboard](docs/screenshots/05-dashboard-meals.png) | ![Communications Dashboard](docs/screenshots/06-dashboard-communications.png) |

---

## Quick Start (Standalone Portfolio Demo — Zero Credentials Required)

**Requirements:** Node.js `>= 20.19.0` and npm `>= 10.0.0` (verified on Node `v24.18.0` / npm `11.16.0`). No Docker, Supabase, Cloudflare account, or `.env` secrets are required.

```bash
npm ci
npm run dev
```

Vite starts the standalone portfolio demo and prints the local URL in your terminal (default `http://127.0.0.1:5173/`, or the next available loopback port if `5173` is already in use).

### Demo Experience Routes

| Experience | Route | What to Try |
| :--- | :--- | :--- |
| **Public Wedding Website** | `/` | Open the animated burgundy envelope & ivory wax seal, play the procedural music-box waltz, explore story, schedule, dress code, travel & registry |
| **Portfolio Demo Hub** | `/demo` | Guided index of guest personas, edge-case links, role capabilities, and what is real vs. simulated |
| **Personalized Guest Invitation (Couple)** | `/invite/demo-sophia` | Personalized greeting for *Sophia & Daniel* + complete multi-step RSVP flow |
| **Single Guest with Plus-One Allowed** | `/invite/demo-marcus` | Add a named plus-one with meal selection & dietary requirements |
| **Family of Four with Children** | `/invite/demo-okafor` | Mixed adult/child household with children's menu eligibility |
| **Already Responded (Edit RSVP)** | `/invite/demo-moreau` | Review and modify an existing confirmed household RSVP |
| **Declined / Single No-Plus-One** | `/invite/demo-harriet` · `/invite/demo-eleanor` | Declined response state and single-guest no-plus-one enforcement |
| **Expired & Revoked Edge Cases** | `/invite/demo-expired` · `/invite/demo-revoked` | Controlled expired, revoked, and unknown token states |
| **Couple & Planner Dashboard** | `/dashboard/login` | One-click fictional role sign-in (**Owner**, **Partner**, **Planner**, **Coordinator**, **Viewer**) to explore all 14 dashboard sections |

> Use the floating **Demo** panel in the bottom corner (demo builds only) to switch guest personas, time-travel to wedding week or past the RSVP deadline, test reduced motion / slow network, or reset all fictional demo data and session state back to defaults.

---

## Application Features

### Public Wedding Experience
- Animated burgundy envelope opening & ivory wax seal reveal (with reduced-motion support & replay option).
- Personalized household letter & wedding details driven from a single typed wedding configuration.
- Vinyl record player with an original procedurally synthesized waltz (`scripts/generate-demo-music.py`) — never autoplays.
- Live timezone-aware wedding countdown, Google Calendar link, and RFC 5545 `.ics` calendar export.
- Illustrated *Our Story* timeline, *Where & When*, *Wedding Party*, *Dress Code* palette, *Travel & Accommodations*, *Registry*, and *FAQ*.
- Multi-step accessible guest RSVP experience supporting per-guest attendance, authorized plus-ones, active menu & children's meal eligibility, dietary notes, song requests, private messages, and post-submission edits.

### All 14 Administrative Dashboard Sections
1. **Overview (`/dashboard`)** — Real-time attendance, invitation funnel, meal & seating progress indicators, recent RSVP feed, and planning task alerts.
2. **Guest List (`/dashboard/guests`)** — Search, filter, create/edit guests, organize households, move or split guests across households, archive/restore.
3. **Import Guests (`/dashboard/guests/import`)** — Multi-step CSV/XLSX upload, column mapping, server-side preview & validation, duplicate & formula-injection defense, atomic commit, and import history. Sample spreadsheets are provided in [docs/samples/](docs/samples/).
4. **Invitations (`/dashboard/invitations`)** — Issue single or bulk household invitations, copy stable links without rotation, revoke/rotate compromised links, inspect activity timelines.
5. **RSVP Tracking (`/dashboard/rsvps`)** — Filter attending/declined/pending/follow-up households, inspect per-guest responses, and perform authorized administrative overrides.
6. **Plus-Ones (`/dashboard/plus-ones`)** — Grant/revoke household plus-one allowances with protection against revoking already-confirmed plus-ones.
7. **Meals & Menu (`/dashboard/meals`)** — Configure menu options, reorder courses, archive options without deleting historical guest selections, review catering counts & dietary alerts.
8. **Seating (`/dashboard/seating`)** — Configure reception tables, enforce capacity limits, assign/transfer guests atomically, auto-unseat on RSVP decline, and inspect per-table catering counts.
9. **Song Requests (`/dashboard/songs`)** — Group duplicate guest song suggestions, approve/reject tracks, archive/delete, and build the approved DJ playlist.
10. **Guest Messages (`/dashboard/messages`)** — Private notes restricted strictly to `owner`, `partner`, and `planner` (`guests.manage`), with shared team read/unread state and archival.
11. **Communications (`/dashboard/communications`)** — Preview branded HTML & plain-text guest emails, send immediately or schedule reminders, cancel scheduled sends, customize templates, manage bounce suppressions, and track truthful delivery status.
12. **Website Editor (`/dashboard/website`)** — Live-preview and persist couple names, dates, venues, story, schedule, dress code, travel, FAQ, and wedding settings.
13. **Export Data (`/dashboard/exports`)** — Role-filtered, formula-safe CSV and multi-sheet Excel (`.xlsx`) operational reports (guests, households, invitations, meals, dietary, seating, songs, approved playlist, private messages).
14. **Team & Roles (`/dashboard/team`)** — Invite collaborators, resend/revoke invitations, manage wedding-scoped roles, remove members (with immediate session revocation), and switch active weddings.

---

## Verified Technology Stack

| Layer | Implemented Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript 5.9 (strict), Vite 7, React Router 7, CSS Modules + design tokens, Fontsource self-hosted typography (`Cormorant Garamond`, `EB Garamond`, `Manrope`, `Pinyon Script`) |
| **Spreadsheet Tooling** | Lazy-loaded `read-excel-file` (XLSX import), `write-excel-file` (multi-sheet XLSX export), formula-safe CSV parser/serializer |
| **Backend API (BFF)** | Cloudflare Workers (`workerd`), Hono 4, Zod 4 request/response validation, native Web Crypto (`AES-256-GCM`, `HMAC-SHA256`, `SHA-256`) |
| **Database & Auth** | Supabase PostgreSQL with `FORCE ROW LEVEL SECURITY` on all 23 `public` tables, hardened `SECURITY DEFINER` RPCs, least-privilege NOLOGIN DB roles (`bff_session_manager`, `guest_access_manager`, `email_dispatch_manager`), Supabase Auth (`GoTrue`) with mandatory TOTP MFA (AAL2) |
| **Email Infrastructure** | PostgreSQL transactional outbox (`FOR UPDATE SKIP LOCKED` + leases + fencing tokens), local Mailpit multipart SMTP adapter, production-capable Resend HTTP adapter (mocked contract-tested; hosted activation deferred to Phase 7B), Web Crypto Svix webhook verifier |
| **Automated Testing** | Vitest 5 (`jsdom` + `@testing-library/react` + real `workerd` integration harness), PostgreSQL `pgTAP`, ESLint 9 (`typescript-eslint` + `jsx-a11y` + `react-hooks`), Lighthouse CLI |

---

## Three Explicit Application Modes & Isolation

1. **Standalone Portfolio Demo (`npm run dev` / `npm run build:demo`):** Uses compile-time Vite aliasing (`--mode demo`, `VITE_APP_MODE=demo`, `VITE_DATA_SOURCE=mock`, `VITE_DEMO_MODE=true`) to wire in-browser mock services, `localStorage` demo persistence, fictional data, and the floating Demo panel. Zero backend services or external accounts required.
2. **Local Real-Backend Development (`npm run dev:full`):** Connects the frontend (`--mode development`, `VITE_DATA_SOURCE=api`, `VITE_DEMO_MODE=false`) via same-origin `/api/v1` proxy to the local Cloudflare Worker (`127.0.0.1:8787`), local Supabase PostgreSQL & GoTrue Auth (`127.0.0.1:54321`), and local Mailpit (`127.0.0.1:54324`).
3. **Future Commercial Production (`npm run build`):** Compile-time fail-closed isolation removes all demo controls, `/demo` hub, fictional seeds, mock services, and simulated sign-in from the production bundle (verified by `npm run verify:prod-bundle`: `0` source maps, `0` forbidden demo/mock markers). Browser query parameters or client storage can never activate demo mode in API-backed builds.

---

## Architecture & Security Highlights

- **Server-Managed Opaque Sessions & Mandatory TOTP MFA:** Administrative logins issue opaque `HttpOnly`/`SameSite=Strict` BFF cookies (and isolated `HttpOnly`/`SameSite=Lax` guest cookies for invitation links) backed by AES-256-GCM encrypted upstream Supabase tokens in PostgreSQL; all protected wedding-management APIs and RLS policies independently enforce `AAL2` MFA verification and session-bound CSRF tokens.
- **Multi-Tenant PostgreSQL RLS:** Every wedding table is scoped by `wedding_id` with `FORCE ROW LEVEL SECURITY`, composite foreign keys, and tenant-aware uniqueness constraints; cross-wedding reads and writes are denied at both Worker and PostgreSQL layers.
- **Zero-Plaintext Invitation Credentials:** Guest invitations use 256-bit random tokens stored strictly as SHA-256 hashes (for verification) and AES-256-GCM ciphertexts (disjoint key ring, AAD-bound to `wedding_id`, `household_id`, and `invitation_id`) decrypted only during authorized link retrieval or email dispatch.
- **Atomic Concurrency Control:** Transactional PostgreSQL RPCs enforce optimistic revision fencing on RSVPs (`409 CONFLICT`), payload-bound idempotency keys, advisory locks on reception seating capacity & transfers, and `FOR UPDATE SKIP LOCKED` + monotonic fencing tokens on the email outbox dispatcher.

---

## Automated Testing Summary

All automated checks pass on the current source (note: automated tests verify functional and security regressions against local infrastructure and do not constitute an independent third-party security audit or guarantee the absence of vulnerabilities):

| Verification Suite | Command | Verified Result |
| :--- | :--- | :---: |
| Frontend Unit, Security, Isolation, Accessibility & Demo Tests | `npm test` | **76 / 76 passed** |
| Worker Unit, Security & Mocked Resend Contract Tests | `npm run test:worker` (unit) | **75 / 75 passed** |
| Real Cloudflare `workerd` Runtime Tests | `npm run test:worker` (runtime) | **7 / 7 passed** |
| PostgreSQL `pgTAP` Schema, RLS, RPC & Index Suites (13 files) | `npm run db:test` | **410 / 410 passed** |
| Real `workerd` + Supabase + Mailpit Integration & Concurrency (13 files) | `npm run test:integration` | **48 / 48 passed** |
| **Total Consolidated Automated Checks** | — | **616 / 616 passed** |

Additional build, static analysis & security checks: `npm audit` and `npm audit --omit=dev` (`0` vulnerabilities — `hono@4.13.28` patched `GHSA-fchq-xxfc-3c5m` in Phase 11B), `npm run typecheck` (`0` TypeScript errors, `0` explicit `any`), `npm run lint` (`0` ESLint errors), `npm run check:cycles` (`0` circular imports), `npm run build` + `npm run verify:prod-bundle` (`0` source maps, `0` forbidden demo/mock markers), and `npx wrangler deploy --dry-run` (passing).

---

## Optional Real-Backend Local Development Setup

Technical reviewers who want to run the complete local backend (PostgreSQL, Supabase Auth + mandatory TOTP MFA, Cloudflare Worker BFF, and local Mailpit SMTP) can do so with Docker Desktop installed:

```bash
# 1. Install dependencies
npm ci

# 2. Start local Supabase (PostgreSQL, GoTrue Auth, Mailpit) and apply all 15 migrations + seed
npm run db:start
npm run db:reset

# 3. Generate isolated, gitignored local configuration (.dev.vars & .env.development.local)
#    Refuses to silently overwrite existing files unless --force is passed.
npm run auth:setup-local

# 4. Provision a fictional local test account (restricted to @example.com / @example.invalid)
npm run auth:provision-test-user

# 5. Start both the Cloudflare Worker (127.0.0.1:8787) and API-mode frontend (127.0.0.1:5173)
npm run dev:full
```

- **Local Web App (API Mode):** `http://127.0.0.1:5173`
- **Local Mailpit Inbox (Captured Emails):** `http://127.0.0.1:54324` (or the alternate `local_smtp.port` configured in `supabase/config.jsonc`)
- **Shut Down & Clean Up:** Stop `dev:full` (`Ctrl+C`), run `npm run db:stop`, and optionally delete gitignored `.dev.vars` / `.env.development.local`.
- **Windows Port-Conflict Note:** Standard local Supabase ports (`54320–54329`) are preserved as defaults. If Windows Hyper-V/WinNAT dynamically reserves ports overlapping `54321–54329` (visible via `netsh interface ipv4 show excludedportrange protocol=tcp`), you can temporarily shift the local ports in `supabase/config.jsonc` (e.g., `55320–55329`); `scripts/local-supabase-config.mjs`, `dev:full`, `auth:setup-local`, `studio:mfa-reset`, and the integration harness automatically discover configured loopback ports while rejecting non-loopback hosts. Note that Supabase CLI publishes local Docker containers on `0.0.0.0:<port>` by default — run `npm run db:stop` when local backend work is finished.

### Developer Command Reference

| Category | Command | Purpose |
| :--- | :--- | :--- |
| **Portfolio Demo** | `npm ci` · `npm run dev` | Credential-free standalone demo (`--mode demo`) |
| **Full-Stack Local Dev** | `npm run db:start` · `npm run db:reset` · `npm run auth:setup-local` · `npm run dev:full` | Real local Supabase + Worker + Mailpit stack |
| **Database Utilities** | `npm run db:status` · `npm run db:types` · `npm run db:stop` | Inspect local stack, regenerate TS types, stop containers |
| **Automated Tests** | `npm test` · `npm run test:worker` · `npm run db:test` · `npm run test:integration` | Run frontend, Worker, pgTAP, and real integration suites |
| **Production Checks** | `npm run typecheck` · `npm run lint` · `npm run check:cycles` · `npm run build` · `npm run verify:prod-bundle` · `npx wrangler deploy --dry-run` | Verify strict types, lint/a11y rules, zero circular imports, isolated prod bundle, and Worker bundle |
| **Static Demo Build** | `npm run build:demo` | Build standalone portfolio demo bundle (not for commercial production) |

---

## Documentation Index

| Document | Scope |
| :--- | :--- |
| [PORTFOLIO_DEMO_GUIDE.md](PORTFOLIO_DEMO_GUIDE.md) | Complete standalone demo walkthrough, personas, feature matrix, fixtures, and asset attribution inventory |
| [ARCHITECTURE.md](ARCHITECTURE.md) | High-level frontend & service-layer architecture |
| [DATABASE_ARCHITECTURE.md](DATABASE_ARCHITECTURE.md) | Multi-tenant PostgreSQL schema, constraints, and `FORCE RLS` model |
| [WORKER_API_ARCHITECTURE.md](WORKER_API_ARCHITECTURE.md) | Cloudflare Worker BFF middleware, validation, CORS, CSRF, and routes |
| [AUTHENTICATION_ARCHITECTURE.md](AUTHENTICATION_ARCHITECTURE.md) | Opaque BFF sessions, AES-256-GCM token encryption, mandatory TOTP MFA, and RBAC |
| [INVITATION_ARCHITECTURE.md](INVITATION_ARCHITECTURE.md) | 256-bit invitation credentials, stable links, revocation/rotation, and isolated guest sessions |
| [RSVP_ARCHITECTURE.md](RSVP_ARCHITECTURE.md) | Atomic RSVP persistence, optimistic concurrency, idempotency, and deadline enforcement |
| [MEAL_MANAGEMENT_ARCHITECTURE.md](MEAL_MANAGEMENT_ARCHITECTURE.md) | Menu lifecycle, historical selection preservation, and catering aggregation |
| [SEATING_ARCHITECTURE.md](SEATING_ARCHITECTURE.md) | Advisory-locked table capacity, atomic transfers, and attendance synchronization |
| [GUEST_CONTENT_ARCHITECTURE.md](GUEST_CONTENT_ARCHITECTURE.md) | Song request moderation and private guest message privacy boundaries |
| [IMPORT_EXPORT_ANALYTICS_ARCHITECTURE.md](IMPORT_EXPORT_ANALYTICS_ARCHITECTURE.md) | Spreadsheet import safety, formula-safe CSV/XLSX exports, and dashboard analytics |
| [EMAIL_COMMUNICATIONS_ARCHITECTURE.md](EMAIL_COMMUNICATIONS_ARCHITECTURE.md) | Transactional outbox, `SKIP LOCKED` leasing, Resend adapter, and Svix webhooks |
| [PRODUCTION_EMAIL_SETUP.md](PRODUCTION_EMAIL_SETUP.md) | Deferred **Phase 7B** production Resend, DNS (SPF/DKIM/DMARC), and Cron Trigger runbook |
| [SECURITY.md](SECURITY.md) | Public vulnerability reporting policy and safe local testing boundaries |
| [SECURITY_ARCHITECTURE.md](SECURITY_ARCHITECTURE.md) | Threat model, trust boundaries, cryptography, headers/CSP, and commercial deployment prerequisites |
| [SECURITY_FINDINGS.md](SECURITY_FINDINGS.md) | Phase 9 security audit findings register, remediations, and open governance items |
| [SECURITY_TEST_MATRIX.md](SECURITY_TEST_MATRIX.md) | OWASP ASVS 5.0 / Top 10 / API Top 10 coverage matrix, API surface inventory, RBAC & privacy inventory |
| [FINAL_PUBLICATION_REPORT.md](FINAL_PUBLICATION_REPORT.md) | Final publication report: public GitHub repo, live demo URL, security settings, CI & verification |
| [FINAL_PUBLICATION_READINESS.md](FINAL_PUBLICATION_READINESS.md) | Phase 11B 40-section pre-publication readiness report, verification scorecard & owner gate |
| [ASSET_LICENSES.md](ASSET_LICENSES.md) | Owner-confirmed AI-generated image provenance, asset families, metadata scan & non-image review |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Complete third-party dependency license inventory (545 packages) and OFL-1.1 font notices |
| [GITHUB_PUBLICATION_GUIDE.md](GITHUB_PUBLICATION_GUIDE.md) | Repository metadata, All Rights Reserved notice, private-first GitHub plan & demo hosting evaluation |
| [CI_CD_ARCHITECTURE.md](CI_CD_ARCHITECTURE.md) | GitHub Actions pipeline, SHA-pinning policy, Dependabot & local vs. remote CI status |
| [PUBLICATION_CHECKLIST.md](PUBLICATION_CHECKLIST.md) | Pre-publication gate checklist and complete publication manifest |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contribution guidelines, quality checks, and security/asset rules |
| [VISUAL_ELEMENTS.md](VISUAL_ELEMENTS.md) | Complete source-verified visual element CSS & asset reference guide |
| [PERFORMANCE_AUDIT.md](PERFORMANCE_AUDIT.md) | Phase 10 before/after Lighthouse laboratory benchmarks, bundle/media audit, caching, and PostgreSQL `EXPLAIN` plans |
| [ACCESSIBILITY_AUDIT.md](ACCESSIBILITY_AUDIT.md) | Phase 10 WCAG 2.1 AA / 2.2 accessibility review, keyboard/focus remediations, and responsive reflow checks |
| [CODE_QUALITY.md](CODE_QUALITY.md) | Phase 10 ESLint 9, TypeScript strictness, circular-dependency audit, bug fixes, and maintainability guide |

---

## Licensing, Usage Notice & Asset Provenance

- **All Rights Reserved (Original Protectable Materials):** © 2026 Eva Coding Studio. This repository is presented for **portfolio showcase and technical evaluation purposes**. No general-purpose open-source or commercial reuse license is granted for original, protectable project code, documentation, or design materials without prior written permission. Note that public GitHub hosting remains subject to GitHub Terms of Service and does not technically prevent viewing, downloading, or forking.
- **Third-Party Components:** Software dependencies and self-hosted `SIL OFL-1.1` fonts retain their respective open-source licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **AI-Generated Visual Assets & Non-Image Media:** Wedding photographs, AI-generated images (`28` source masters → `207` responsive derivatives), and the envelope-opening video (`envelope-opening.mp4` + `4` stills) were generated specifically for this project using **Google Flow**; editorial SVG illustrations (`src/assets/approved/*.svg`) and `public/favicon.svg` were generated using **Anthropic Claude** (subject to applicable provider terms and law; exclusive copyright is not claimed where not established). Procedural demo waltz audio (`demo-music-box-waltz.mp3`) and inline SVG ornaments (`src/components/ornaments/`) are original in-repo creations. See [ASSET_LICENSES.md](ASSET_LICENSES.md).
- **Portfolio Scope & Deferred Commercial Deployment:** This project is a portfolio demonstration and engineering reference — **not** a live commercial service with active customer traffic. Hosted production Supabase, Cloudflare Workers deployment, distributed edge rate limiting, and **Phase 7B** hosted Resend email activation (`EMAIL_PROVIDER=disabled` in production) remain intentionally deferred until a future commercial launch.
- **Publication Status:** Public portfolio repository live at [reyeselyrub/wedding-management-platform](https://github.com/reyeselyrub/wedding-management-platform) with credential-free standalone demo hosted at [wedding-management-platform.pages.dev](https://wedding-management-platform.pages.dev/). Commercial production deployment remains deferred.
