# Security Verification Matrix, API Surface & Privacy Inventory

This document maps implemented security controls against applicable **OWASP ASVS 5.0 (Level 2 target controls)**, **OWASP Top 10 (2021)**, and **OWASP API Security Top 10 (2023)** guidance, followed by the complete Worker `/api/v1` surface inventory, RBAC permission matrix, and privacy/sensitive-data inventory.

> [!NOTE]
> Status labels distinguish strictly between **Verified** (confirmed by code inspection + automated/live tests on local infrastructure), **Partially Verified** (implemented & locally tested, with production-edge infrastructure deferred to commercial deployment), **Deferred** (Phase 7B / commercial production only), and **Not Applicable**. Passing these checks does **not** represent formal OWASP certification or a third-party penetration test.

---

## 1. Security Control Coverage Matrix

| Control Area | Standard Reference | Relevant Source Files | Verification Method | Result | Remaining Limitation |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Mandatory TOTP MFA (AAL2) for All 5 Admin Roles** | ASVS 5.0 V6.3 / V6.6; OWASP A07:2021 | `worker/services/mfaService.ts`, `worker/auth/authorization.ts`, `supabase/migrations/*_03_*` & `*_05_*` | Code audit + pgTAP Suite 04 + `realMfaAndRecoveryIntegration.test.ts` + live browser | **Verified** | Production Supabase Auth rate-limit & backup monitoring deferred to deploy |
| **Opaque HttpOnly BFF Sessions, Rotation & Revocation** | ASVS 5.0 V7.2 / V7.4; OWASP A07:2021 | `worker/auth/cookies.ts`, `worker/services/authService.ts`, `supabase/migrations/*_04_*` | Code audit + pgTAP Suite 03 + `realAuthIntegration.test.ts` + `realRefreshConcurrency.test.ts` | **Verified** | `__Host-` + `Secure` enforced in `APP_ENV=production` (unit-verified; HTTPS edge deferred) |
| **RBAC 5-Role × 8-Permission Matrix & Private Message Boundary** | ASVS 5.0 V8.2; API1:2023 / API5:2023 | `worker/auth/authorization.ts`, `src/domain/permissions.ts`, `supabase/migrations/*_03_*` & `*_12_*` | Code audit + pgTAP Suites 01–12 + all 13 real integration suites + live browser | **Verified** | None locally |
| **Multi-Tenant Isolation (`FORCE RLS` + Composite FKs)** | ASVS 5.0 V8.4; API1:2023 | All 14 `supabase/migrations/*.sql`, `worker/services/*.ts` | Code audit + 402 pgTAP assertions + cross-tenant Wedding A vs. Wedding B tests across every module | **Verified** | None locally |
| **PostgreSQL `SECURITY DEFINER` & View Hardening** | ASVS 5.0 V1.2 / V8.4 | All 14 `supabase/migrations/*.sql` | Automated scan confirming 100% `SET search_path = ''`, `security_invoker = true` on all 3 views, minimal `GRANT EXECUTE` | **Verified** | None |
| **256-Bit Guest Invitations & Isolated Guest Sessions** | ASVS 5.0 V11.2 / V7.2; API2:2023 | `worker/crypto/invitationCrypto.ts`, `worker/services/invitationService.ts`, `supabase/migrations/*_08_*` | Code audit + `invitationCrypto.test.ts` + pgTAP Suite 06 + `realInvitationsAndGuestAccess.test.ts` | **Verified** | Production key rotation operational runbook activates on commercial deploy |
| **Key Separation & AES-256-GCM AAD Binding** | ASVS 5.0 V11.3 / V11.4; OWASP A02:2021 | `worker/crypto/sessionCrypto.ts`, `worker/crypto/invitationCrypto.ts`, `worker/config/env.ts` | Unit tests for tampering, AAD swap, wrong key, disjoint rings (`assertDisjointKeyRings`), missing config | **Verified** | Production KMS/Cloudflare Secrets management activates on deploy |
| **CSRF, Origin & Strict CORS Allowlist** | ASVS 5.0 V3.4 / V3.5; OWASP A01:2021 | `worker/middleware/originAndCors.ts`, `worker/middleware/csrf.ts`, `worker/auth/csrfTokens.ts` | Unit tests (`phase9SecurityAudit.test.ts`) + real `workerd` + integration tests (`Origin: null`, cross-site, missing CSRF) | **Verified** | None locally |
| **XSS, Output Encoding & URL Scheme Validation** | ASVS 5.0 V1.2 / V5.2; OWASP A03:2021 | `worker/schemas/weddingSettings.ts`, `src/components/ui/Button.tsx`, `worker/services/emailTemplates.ts`, `CommunicationsPage.tsx` | Recursive DOM sink scan (`0` sinks) + `phase9SecurityAudit.test.ts` + `phase9ClientSecurity.test.tsx` + `sandbox=""` preview iframe | **Verified** | None |
| **HTTP Security Headers & Content-Security-Policy** | ASVS 5.0 V3.4 / V14.4 | `worker/middleware/securityHeaders.ts`, `public/_headers`, `index.html` | `phase9SecurityAudit.test.ts` + `workerRuntime.test.ts` + live browser header check | **Partially Verified** | `public/_headers` takes effect on Cloudflare Pages production hosting (not executed by Vite dev server) |
| **Spreadsheet Import & Export Injection Defense** | ASVS 5.0 V5.2 / V12.3 | `worker/services/spreadsheetSafety.ts`, `src/utils/csv.ts`, `worker/services/importExportService.ts` | `tests/csvSecurity.test.ts` (27 tests) + `reporting.test.ts` + `realImportsExportsAnalytics.test.ts` | **Verified** | None |
| **Transactional Concurrency & Idempotency** | ASVS 5.0 V11 / API6:2023 | `supabase/migrations/*_09_*`, `*_11_*`, `*_14_*` | Real multi-request concurrency tests: 6-way refresh, 2-device RSVP (`409`), final-seat race, opposite-direction moves, 3-way outbox `SKIP LOCKED` | **Verified** | None locally |
| **Rate Limiting & Payload Bounds** | ASVS 5.0 V2.4; API4:2023 | `worker/middleware/rateLimit.ts`, `worker/middleware/requestValidation.ts`, `invitationHandlers.ts`, `rsvpHandlers.ts`, `communicationsHandlers.ts` | `appPipeline.test.ts` + `realAuthIntegration.test.ts` + `phase9SecurityAudit.test.ts` | **Partially Verified** | Production multi-edge rate limiting requires Cloudflare Rate Limiting / Durable Object binding (`SEC-OPS-01`) |
| **Signed Webhook Verification & Outbox Email Safety** | ASVS 5.0 V11.4 / V13.2; API10:2023 | `worker/services/resendWebhook.ts`, `worker/services/emailDispatchService.ts`, `worker/services/emailProvider.ts` | `communicationsAndResend.test.ts` + `realCommunicationsAndMailpit.test.ts` (Svix HMAC, replay window, dedup, bounce suppression) | **Partially Verified** | Hosted Resend API & live DNS (SPF/DKIM/DMARC) deferred to Phase 7B |
| **Log Redaction & Error Non-Leakage** | ASVS 5.0 V7.1 / V16.2; OWASP A09:2021 | `worker/logging/logger.ts`, `worker/errors/apiError.ts`, `worker/app.ts` | `securityAndLogging.test.ts` + `appPipeline.test.ts` + `phase9SecurityAudit.test.ts` | **Verified** | None locally |
| **Dependency & Supply-Chain Hygiene** | ASVS 5.0 V15.2; OWASP A06:2021 | `package.json`, `package-lock.json` | `npm audit` (`0`), `npm audit --omit=dev` (`0`), lockfile integrity & install-script scan, fresh-cache `npm ci` | **Verified** | Ongoing monitoring via Dependabot / CI recommended after publication |
| **Demo / Production Compile-Time Isolation** | Custom Commercial Requirement | `vite.config.ts`, `src/config/app.config.ts`, `scripts/verify-prod-bundle.mjs` | `prodIsolation.test.ts` + `demoRouteProtection.test.tsx` + `verify:prod-bundle` (`0` source maps, `0` forbidden markers) | **Verified** | None |

---

## 2. Complete Worker `/api/v1` Surface Inventory

Every route in `worker/routes/v1.ts` enforces explicit `allowMethods(...)` (`405 Method Not Allowed`), strict security headers, and `Cache-Control: no-store`.

| Route Group | Endpoints | Auth & Assurance | Permission / Isolation | CSRF / Rate Limit |
| :--- | :--- | :--- | :--- | :--- |
| **Health & Public** | `GET /health/live`, `GET /health/ready`, `GET /public/weddings/:slug` | Anonymous | Public projection only (`is_public = true`, zero guest PII/settings) | Global `/api/v1/*` RL |
| **Pre-Auth & Sessions** | `GET /auth/csrf`, `POST /auth/login`, `GET /auth/session`, `POST /auth/logout` | Anonymous / AAL1 / AAL2 | Opaque HttpOnly `SameSite=Strict` BFF cookie | Pre-login CSRF (`login`) / Session CSRF (`logout`); dedicated login IP+account RL |
| **Mandatory TOTP MFA** | `GET /auth/mfa/factors`, `POST /auth/mfa/enroll`, `POST /auth/mfa/challenge`, `POST /auth/mfa/verify`, `DELETE /auth/mfa/factors/:factorId`, `POST /auth/mfa/recovery/request` | Authenticated (AAL1 or AAL2; verified factor removal requires AAL2) | Native GoTrue TOTP; AAL2 elevation rotates opaque session + CSRF | Session CSRF; dedicated enroll/challenge/verify/recovery RL |
| **Account Lifecycle** | `POST /auth/invitations/inspect`, `POST /auth/activate`, `POST /auth/invitations/accept` (AAL2), `POST /auth/recovery/request`, `POST /auth/recovery/confirm`, `POST /auth/active-wedding` (AAL2) | Pre-auth or AAL2 | Generic non-enumerating recovery; password reset revokes all sessions & keeps MFA | Pre-login or Session CSRF; dedicated IP+account RL |
| **Team & Roles** | `GET /team`, `POST /team/invitations`, `POST /team/invitations/:id/resend`, `POST /team/invitations/:id/revoke`, `PATCH /team/members/:userId/role`, `DELETE /team/members/:userId` | Authenticated + **AAL2** | Read: any member; Mutations: `users.manage` + last-owner guard + immediate revocation | Session CSRF |
| **Wedding & Settings** | `GET /wedding`, `PUT /wedding`, `GET /wedding/settings`, `PATCH /wedding/settings` | Authenticated + **AAL2** | Read: any member; Edit: `website.edit` (owner-only visibility/reply-to rules enforced in RPC) | Session CSRF |
| **Guests & Households** | `GET/POST /guests`, `PATCH /guests/:id`, `POST /guests/:id/archive\|restore\|household`, `GET/POST /households`, `PATCH /households/:id`, `PUT /households/:id/plus-one`, `GET /households/:id/history` | Authenticated + **AAL2** | Read: any member; Mutations: `guests.manage` | Session CSRF |
| **Guest Imports** | `GET /guests/import/template`, `POST /guests/import/preview`, `POST /guests/import/commit`, `POST /guests/import`, `GET /guests/imports` | Authenticated + **AAL2** | `guests.manage` (strictly denied to coordinator & viewer) | Session CSRF |
| **Admin Invitations** | `GET/POST /invitations`, `POST /invitations/bulk`, `POST /invitations/:id/link\|revoke\|rotate\|resend`, `GET /invitations/:id/history` | Authenticated + **AAL2** | Manage: `guests.manage`; Send: `communications.send`; Link retrieve: authorized roles + RPC audit | Session CSRF |
| **Isolated Guest Access & RSVP** | `POST /guest/invitations/verify`, `GET /guest/session`, `POST /guest/invitations/opened`, `POST /guest/session/logout`, `GET/PUT /guest/rsvp` | Isolated Guest Session (`SameSite=Lax`, separate cookie & DB role) | Strictly scoped to verified household; never grants admin access; revalidates invitation + deadline atomically | `X-Guest-CSRF-Token`; dedicated `guest-invite-verify` (`30/15m`) & `guest-rsvp-submit` (`30/15m`) RL |
| **Admin RSVP & Overview** | `GET /rsvps`, `PATCH /guests/:id/response`, `GET /dashboard/overview`, `GET /dashboard/activity` | Authenticated + **AAL2** | Read: any member (activity filtered by role); Override: `rsvps.manage` | Session CSRF |
| **Meals & Menu** | `GET/POST /meal-options`, `PUT /meal-options/order`, `PATCH/DELETE /meal-options/:id`, `GET /meals/summary` | Authenticated + **AAL2** | Read: any member; Menu mutations: `website.edit` | Session CSRF |
| **Seating** | `GET/POST /tables`, `GET /tables/:id/catering`, `PATCH/DELETE /tables/:id`, `GET /seats`, `POST /seats/bulk`, `PUT /seats/:guestId`, `GET /seating/plan\|summary\|history` | Authenticated + **AAL2** | Read: any member; Mutations: `seating.manage` | Session CSRF |
| **Songs & Private Messages** | `GET /songs\|summary\|playlist`, `PATCH /songs/:id`, `DELETE /songs/:id`, `GET /messages\|summary`, `PATCH/DELETE /messages/:id` | Authenticated + **AAL2** | Songs mod: `rsvps.manage`, delete: `guests.manage`; **Messages (read & write): strictly `guests.manage` only** | Session CSRF |
| **Data Exports** | `GET /exports/catalog`, `GET /exports/:reportKey` | Authenticated + **AAL2** | `data.export` + source-module permission check (e.g., private messages export also requires `guests.manage`) | Read-only GET + `no-store` |
| **Communications** | `GET /emails/config\|templates\|suppressions`, `GET /emails`, `POST /emails/preview\|send\|test\|dispatch\|suppressions/lift\|:id/cancel\|:id/retry`, `PUT /emails/templates/:kind` | Authenticated + **AAL2** | Read: any member (suppressions require `communications.send`); Mutations: `communications.send` | Session CSRF |
| **Signed Webhook** | `POST /webhooks/resend` | Svix HMAC-SHA256 raw-body signature | No browser cookie/CSRF; `64 KiB` pre-read & post-read cap; replay window & dedup | Global RL + signature verification |

---

## 3. Five-Role × Eight-Permission RBAC Matrix

| Permission | Owner | Partner | Planner | Coordinator | Viewer |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `guests.manage` (guests, households, imports, invitations, **private messages**) | Yes | Yes | Yes | No | No |
| `rsvps.manage` (RSVP overrides, song moderation) | Yes | Yes | Yes | Yes | No |
| `seating.manage` (tables & seat assignments) | Yes | Yes | Yes | Yes | No |
| `website.edit` (website editor, menu options) | Yes | Yes | Yes | No | No |
| `communications.send` (send/schedule/templates/suppressions) | Yes | Yes | Yes | No | No |
| `data.export` (CSV/XLSX reports; subject to source-module permissions) | Yes | Yes | Yes | Yes | No |
| `users.manage` (team invitations, role changes, member removal) | Yes | Yes | No | No | No |
| `settings.manage` (owner-level visibility & critical wedding settings) | Yes | No | No | No | No |

---

## 4. Privacy & Sensitive-Data Classification Inventory

| Data Category | Storage Location | Encryption / Access Protection | Retention / Exposure Rules |
| :--- | :--- | :--- | :--- |
| **Admin Credentials & TOTP Factors** | Supabase Auth (`auth.*`) | Managed by GoTrue; never exposed to browser JS | Mandatory AAL2; sessions revoked on password reset or MFA reset |
| **Upstream Supabase Session Tokens** | `app_security.bff_sessions` | `AES-256-GCM` (`SESSION_ENCRYPTION_KEYS`, AAD-bound) | Readable only by `bff_session_manager`; never returned to browser |
| **Guest Invitation Credentials** | `public.guest_invitations` | `SHA-256` hash + `AES-256-GCM` (`INVITATION_ENCRYPTION_KEYS`, AAD-bound) | Never returned in list queries; stripped from browser URL bar after verification; never logged |
| **Guest PII (Names, Emails, Phones, Addresses)** | `public.guests`, `public.households` | `FORCE RLS` (AAL2 wedding members only) | Never exposed on public endpoints or unauthenticated routes; redacted in Worker logs |
| **Dietary Restrictions & Allergies** | `public.rsvps` / `public.guests` | `FORCE RLS` (AAL2 members only); omitted from RSVP confirmation emails | Redacted in Worker logs (`dietary\|allerg`); never leaked to unrelated households |
| **Private Guest Messages** | `public.guest_messages` | `FORCE RLS` restricted strictly to `guests.manage` (`owner`, `partner`, `planner`) | Denied to `coordinator` & `viewer` at API, export, and DB RLS levels; content never written to `audit_logs` |
| **Audit & Security Logs** | `public.audit_logs`, `public.security_audit_logs` | `FORCE RLS` (tenant-scoped); append-only | Strictly secret-free summaries (no raw tokens, passwords, TOTP codes, or private message text) |
