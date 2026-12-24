# Phase 9 Security Audit Findings Register

This register records all verified findings, dependency advisories, defense-in-depth hardenings, local-infrastructure observations, and publication readiness items identified during the Phase 9 comprehensive security, privacy, dependency, and publication audit.

> [!NOTE]
> Findings distinguish clearly between **Dependency Advisories**, **Confirmed Application Weaknesses**, **Defense-in-Depth Hardening**, **Local Dev Infrastructure Observations**, and **Pre-Publication Governance Blockers**. No unverified claim of formal certification or production readiness is made.

---

## Summary Table

| ID | Category | Severity | Status | Component | Verification |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **SEC-001** | Dependency Advisory (`GHSA-37g9-w4hg-h9qr`) | **High** (Dev/Build) | **Remediated** | `wrangler@4.169.0` → `miniflare` → `ws@8.21.0` | `npm audit` = `0`, `npm audit --omit=dev` = `0` |
| **SEC-002** | Security Headers & CSP | **Medium** | **Remediated** | `worker/middleware/securityHeaders.ts`, `public/_headers` | `phase9SecurityAudit.test.ts` + `workerRuntime.test.ts` + live browser |
| **SEC-003** | Public Endpoint Rate Limiting (`API4:2023`) | **Medium** | **Remediated** | `worker/handlers/invitationHandlers.ts`, `worker/handlers/rsvpHandlers.ts`, `worker/routes/v1.ts` | `phase9SecurityAudit.test.ts` (31st call → `429`) |
| **SEC-004** | Stored URL Scheme Validation (`XSS` / `CWE-79`) | **Medium** | **Remediated** | `worker/schemas/weddingSettings.ts`, `src/components/ui/Button.tsx` | `phase9SecurityAudit.test.ts` + `phase9ClientSecurity.test.tsx` |
| **SEC-005** | Pre-Read Webhook Size Guard (`API4:2023`) | **Low** | **Remediated** | `worker/handlers/communicationsHandlers.ts` | `phase9SecurityAudit.test.ts` (`413`) |
| **SEC-006** | Structured Log Redaction Coverage | **Low** | **Remediated** | `worker/logging/logger.ts` | `phase9SecurityAudit.test.ts` (camelCase + snake_case + `otpauth://`) |
| **SEC-007** | Documentation Accuracy (`SameSite` Attribute) | **Informational** | **Remediated** | `README.md` | Verified against `worker/auth/cookies.ts` (`SameSite=Strict` admin / `SameSite=Lax` guest) |
| **SEC-INFRA-01** | Local Docker Container Host Binding (`0.0.0.0`) | **Low** (Local Dev Only) | **Documented / Mitigated** | Supabase CLI v3.4.0 local Docker runtime | Observed via `docker ps`; documented in local setup & risk notes |
| **SEC-INFRA-02** | Windows WinNAT Port Overlap & Hardcoded Local Ports | **Informational** (Local Dev) | **Remediated (Portability)** | `scripts/local-supabase-config.mjs`, `scripts/dev-full.mjs`, `scripts/setup-local-auth.mjs`, `scripts/studio-mfa-reset.mjs`, `worker/services/localMailpitSmtp.ts`, `worker/tests/helpers/wranglerHarness.ts` | `phase9SecurityAudit.test.ts` + full `592`-check suite |
| **SEC-OPS-01** | Single-Isolate In-Memory Rate Limiter | **Medium** (Prod Only) | **Deferred (Commercial Deploy)** | `worker/middleware/rateLimit.ts` | Documented production prerequisite (Cloudflare Rate Limiting / Durable Objects) |
| **SEC-008** | Dependency Advisory (`GHSA-fchq-xxfc-3c5m` / `CVE-2026-154431`) | **Low** (Unused Adapter) | **Remediated (Phase 11B)** | `hono@4.13.23` → `4.13.28` | `npm audit` = `0`, `npm audit --omit=dev` = `0` + full regression suite |
| **SEC-PUB-01** | Visual Asset Provenance & Provider Terms | **Resolved (Documentation)** | **Resolved (Owner Confirmed)** | `public/media/**` (30 masters), `src/assets/approved/*.svg` (9 SVGs), `public/favicon.svg` | Owner confirmed Google Flow (images & envelope video) and Anthropic Claude (SVGs); provider terms documented; `0` PII/GPS/paths; C2PA preserved (`ASSET_LICENSES.md`) |
| **SEC-PUB-02** | Public Security Reporting Mechanism | **Governance** | **Defined (Activate in Phase 11B Remote)** | `SECURITY.md` | GitHub Private Vulnerability Reporting selected (no personal email published); activation occurs after remote repo creation |

---

## Detailed Finding Records

### SEC-001 — High-Severity Transitive Dev Dependency (`ws@8.21.0` / `GHSA-37g9-w4hg-h9qr`)
- **Severity:** High (CVSS `7.5`, `CWE-400` / `CWE-770`) — Dev/Build-time local runtime only (`0` production runtime vulnerabilities in `npm audit --omit=dev`).
- **Affected Chain:** `wrangler@4.169.0` (direct `devDependency`) → `miniflare@5.20261127.0-beta` → `ws@8.21.0` (vulnerable range: `>=8.0.0 <8.23.0`).
- **Advisory:** GitHub Security Advisory `GHSA-37g9-w4hg-h9qr` (*"ws: Memory exhaustion DoS via unbounded automatic pong responses"*).
- **Preconditions & Impact:** Reachable only when running local `wrangler dev` / `miniflare` WebSocket inspector/dev server against untrusted peers; not bundled into the frontend `dist/` or Cloudflare production Worker runtime.
- **Remediation Applied:** Upgraded `wrangler` from `"4.169.0"` to `"4.176.0"` (`npm install --save-dev --save-exact wrangler@4.176.0` — same major `4.x`, clean lockfile update, no `--force`).
- **Verification:** Post-upgrade `npm audit` and `npm audit --omit=dev` both report **`found 0 vulnerabilities`**, and all real `workerd` runtime + 13 integration suites pass.

### SEC-002 — Missing Explicit CSP & `COOP` on Worker API Responses, `Referrer-Policy` Tightening, and Static Hosting `_headers`
- **Severity:** Medium (Defense-in-Depth Browser Security).
- **Affected Files:** `worker/middleware/securityHeaders.ts`, `public/_headers` (new), `worker/tests/runtime/workerRuntime.test.ts`.
- **Evidence (Before):** Worker API responses omitted `Content-Security-Policy` and `Cross-Origin-Opener-Policy`, emitted `Referrer-Policy: same-origin` (weaker than `index.html`'s `no-referrer`), and the repo lacked a static edge hosting `_headers` template for production frontend CSP/framing enforcement.
- **Remediation Applied:**
  - Added `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, `Cross-Origin-Opener-Policy: same-origin`, and tightened `Referrer-Policy: no-referrer` in `applySecurityHeaders()`.
  - Added `public/_headers` for Cloudflare Pages / static edge hosting with a strict design-compatible CSP (no `unsafe-eval`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `HSTS`, and `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Verification:** Verified in `worker/tests/unit/phase9SecurityAudit.test.ts`, strengthened `worker/tests/runtime/workerRuntime.test.ts` (real `workerd`), and live API browser response inspection.

### SEC-003 — Missing Dedicated Rate-Limiting Buckets on Public Guest Invitation Verification & RSVP Submit
- **Severity:** Medium (`OWASP API4:2023` Unrestricted Resource Consumption).
- **Affected Files:** `worker/handlers/invitationHandlers.ts`, `worker/handlers/rsvpHandlers.ts`, `worker/routes/v1.ts`.
- **Evidence (Before):** `POST /api/v1/guest/invitations/verify` (unauthenticated) and `PUT /api/v1/guest/rsvp` relied only on the general `/api/v1/*` rate limit (`60–120 req/min`) without a stricter dedicated abuse bucket. Even though 256-bit invitation tokens cannot be brute-forced, unthrottled verification floods can exhaust PostgreSQL connections and `guest_sessions` writes.
- **Remediation Applied:** Attached dedicated per-IP rate limits (`guest-invite-verify`: `30` per `15 min`; `guest-rsvp-submit`: `30` per `15 min`) using the existing `RateLimiter` / `resolveRateLimitKey` infrastructure.
- **Verification:** Verified in `worker/tests/unit/phase9SecurityAudit.test.ts` (31st consecutive call returns `429 RATE_LIMITED`).
- **Remaining Limitation:** Production multi-edge enforcement requires replacing `LocalMemoryRateLimiter` with Cloudflare Rate Limiting / Durable Objects (`SEC-OPS-01`).

### SEC-004 — Unvalidated URL Schemes in `PUT /api/v1/wedding` `registry[].url` & `accommodations[].bookingUrl`
- **Severity:** Medium (`CWE-79` Stored XSS via `javascript:` / `data:` URI if an editor account is compromised).
- **Affected Files:** `worker/schemas/weddingSettings.ts`, `src/components/ui/Button.tsx`.
- **Evidence (Before):** `updateWeddingPayloadSchema` validated `venues[].mapLinks` with `safeHttpsUrlSchema`, but accepted arbitrary `z.record(z.string(), z.unknown())` for `registry` and `accommodations`, whose `url` and `bookingUrl` fields flow into `<ButtonAnchor href={...}>` on the guest website (`Registry.tsx`, `Travel.tsx`).
- **Remediation Applied:**
  - Server-side: Enforced `safeHttpsUrlSchema` (`https://` or `http://` only, allowing empty string when omitted) on `accommodations[].bookingUrl` and `registry[].url` via `.passthrough()` schemas that preserve all editorial fields.
  - Client-side defense-in-depth: Added `sanitizeExternalHref()` in `ButtonAnchor` (`src/components/ui/Button.tsx`) stripping `javascript:`, `data:`, `vbscript:`, and protocol-relative `//` URLs while preserving `target="_blank" rel="noopener noreferrer"`.
- **Verification:** Verified in `worker/tests/unit/phase9SecurityAudit.test.ts` and `tests/phase9ClientSecurity.test.tsx`.

### SEC-005 — Pre-Read `Content-Length` Guard on Signed Resend Webhook Endpoint
- **Severity:** Low (Defense-in-Depth Memory Protection).
- **Affected Files:** `worker/handlers/communicationsHandlers.ts`.
- **Evidence (Before):** `POST /api/v1/webhooks/resend` verified `MAX_WEBHOOK_BODY_BYTES` (`64 KiB`) inside `processSignedResendWebhook()` *after* buffering `await c.req.text()`.
- **Remediation Applied:** Added an upfront `Content-Length` header check in `createResendWebhookHandler()` that immediately throws `413 PAYLOAD_TOO_LARGE` before reading the request body, while retaining the exact post-read byte-length check for chunked transfers.
- **Verification:** Verified in `worker/tests/unit/phase9SecurityAudit.test.ts`.

### SEC-006 — Expanded Structured Log Redaction Patterns
- **Severity:** Low (Defense-in-Depth Privacy / Secret Hygiene).
- **Affected Files:** `worker/logging/logger.ts`.
- **Evidence (Before):** `SENSITIVE_KEY_PATTERN` and `sanitizeString` covered cookies, JWTs, Bearer headers, emails, passwords, tokens, and dietary fields, but did not explicitly cover `otpauth://` URIs, `qrCode`, `recoveryCode`, `webhookSecret`, `svixSignature`, or email/message body keys in both camelCase and snake_case.
- **Remediation Applied:** Expanded `SENSITIVE_KEY_PATTERN` (supporting both camelCase and snake_case) and added `OTPAUTH_URI_PATTERN` redaction in `sanitizeString()`.
- **Verification:** Verified in `worker/tests/unit/phase9SecurityAudit.test.ts`.

### SEC-007 — `README.md` Cookie Attribute Accuracy
- **Severity:** Informational.
- **Evidence:** `README.md` previously described administrative BFF cookies as `SameSite=Lax`, whereas `worker/auth/cookies.ts` enforces the stronger `SameSite=Strict` on admin BFF cookies (and `SameSite=Lax` only on isolated guest invitation sessions so email links work).
- **Remediation Applied:** Updated `README.md` to accurately reflect `SameSite=Strict` (admin) and `SameSite=Lax` (guest).

### SEC-INFRA-01 — Supabase CLI Local Docker Container Host Binding (`0.0.0.0`)
- **Severity:** Low (Local Developer Environment Only — Not a Production Application Bug).
- **Evidence:** Direct `docker ps` inspection during Phase 9 confirmed that Supabase CLI `v3.4.0` binds local Docker containers (`kong`, `db`, `studio`, `inbucket`/Mailpit) to `0.0.0.0:<port>` on Windows Docker Desktop (whereas our Cloudflare Worker `--ip 127.0.0.1` and Vite dev server bind strictly to loopback).
- **Mitigation & Guidance:** Documented explicitly; developers should run `npm run db:stop` when local backend testing is not active and rely on host firewall isolation when working on untrusted local networks.

### SEC-INFRA-02 — Windows Dynamic Port Overlap & Local Port Discovery Portability
- **Severity:** Informational (Local Developer Experience).
- **Evidence:** Windows Hyper-V / HNS dynamically reserved TCP `54278–54477`, overlapping standard Supabase ports (`54320–54329`). Previously, four local dev/test helper points hardcoded `54321` or `54325`.
- **Remediation Applied:** Added shared, loopback-validated `scripts/local-supabase-config.mjs` (preserving standard `54321–54329` defaults and rejecting any non-loopback host or invalid port) and wired `dev-full.mjs`, `setup-local-auth.mjs`, `studio-mfa-reset.mjs`, `localMailpitSmtp.ts`, and `wranglerHarness.ts` to use configured local ports safely. Standard ports remain restored in `supabase/config.jsonc`.

### SEC-008 — Low-Severity Hono Advisory (`GHSA-fchq-xxfc-3c5m` / `CVE-2026-154431`)
- **Severity:** Low (CVSS `3.7`, `CWE-20` / `CWE-1286`) — AWS Lambda and Lambda@Edge adapters only (`< 4.13.26`).
- **Reachability Check:** Codebase scan confirmed **0** imports of `aws-lambda` or `lambda-edge` adapters; this repository runs Hono exclusively on Cloudflare Workers (`workerd`).
- **Remediation Applied (Phase 11B):** Upgraded pinned dependency `hono` from `4.13.23` to `4.13.28` (`npm install --save-exact hono@4.13.28` — same `4.13.x` minor line, no `--force`, no major jump to `5.x`).
- **Verification:** `npm audit` and `npm audit --omit=dev` both report **`found 0 vulnerabilities`**, verified alongside the full `616`-check regression suite.

### False Positives / Verified Non-Issues Checked During Phase 9
- **DOM XSS Sinks:** Full recursive scan across `src/**/*.{ts,tsx,html}` confirmed **0** occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `eval`, `new Function`, or `document.write`.
- **PostgreSQL `search_path` / View Invoker Security:** Full scan of all 14 migrations confirmed **100%** of `SECURITY DEFINER` and `SECURITY INVOKER` functions pin `SET search_path = ''`, and all 3 dashboard views declare `WITH (security_invoker = true)`.
- **Browser Storage Secret Exposure:** Full scan confirmed **0** `localStorage` or `sessionStorage` storage of auth JWTs, MFA secrets, QR payloads, or raw guest invitation bearer tokens in API-backed mode.
- **Lockfile Supply-Chain Integrity:** All 340 lockfile packages resolve exclusively from `https://registry.npmjs.org/` with valid SHA-512 integrity hashes; install scripts are limited strictly to `esbuild`, `fsevents` (macOS optional), and `workerd`.
