# Security Architecture & Threat Model

This document describes the implemented defensive security architecture, trust boundaries, cryptographic controls, multi-tenant isolation model, and production-activation prerequisites for the **Alexander & Isabelle** multi-tenant wedding platform.

> [!NOTE]
> This architecture reflects code and local runtime controls verified during Phase 9. It does **not** constitute an independent third-party penetration test or formal OWASP ASVS certification, and hosted commercial deployment / Resend email activation remain intentionally deferred (**Phase 7B**).

---

## 1. Trust Boundaries & Threat Model

```mermaid
flowchart LR
  subgraph Untrusted["Untrusted Client & Internet Zone"]
    PubGuest["Anonymous Public Visitor"]
    InvGuest["Invited Guest Browser (Private Token)"]
    AdminUI["Admin / Couple Browser (14-Section Dashboard)"]
    Webhook["External Resend / Svix Webhook"]
  end

  subgraph EdgeBFF["Cloudflare Worker BFF (workerd / Hono / Zod)"]
    MW["Security Headers + Strict CORS/Origin + Rate Limit + JSON Guard"]
    AdminAuth["Opaque BFF Session Resolver (AAL1/AAL2 + Session-Bound CSRF)"]
    GuestAuth["Isolated Guest Session Resolver (Guest Cookie + Guest CSRF)"]
    WebhookAuth["Raw-Body Size Guard + Svix HMAC-SHA256 Verifier"]
    Crypto["Web Crypto AES-256-GCM (Disjoint Key Rings) + SHA-256"]
  end

  subgraph DataZone["Supabase Auth & PostgreSQL 17 (FORCE RLS)"]
    GoTrue["Supabase GoTrue Auth (Passwords + Native TOTP MFA)"]
    AdminDB["Tenant Tables (authenticated + AAL2 RLS Policies)"]
    BffDB["app_security.bff_sessions (bff_session_manager ONLY)"]
    GuestDB["app_security.guest_sessions (guest_access_manager ONLY)"]
    OutboxDB["email_deliveries / webhooks (email_dispatch_manager ONLY)"]
  end

  subgraph EmailZone["Email Transport"]
    Mailpit["Local Loopback Mailpit SMTP (Dev Only)"]
    Resend["Resend HTTPS API (Deferred Phase 7B)"]
  end

  PubGuest -->|"GET /public/weddings/:slug"| MW
  InvGuest -->|"POST /guest/invitations/verify & /guest/rsvp"| MW
  AdminUI -->|"HttpOnly SameSite=Strict Cookie + X-CSRF-Token"| MW
  Webhook -->|"POST /webhooks/resend + svix-* headers"| MW

  MW --> AdminAuth
  MW --> GuestAuth
  MW --> WebhookAuth

  AdminAuth --> Crypto
  AdminAuth --> GoTrue
  AdminAuth -->|"Request-scoped user JWT"| AdminDB
  AdminAuth -->|"Least-privilege role"| BffDB

  GuestAuth --> Crypto
  GuestAuth -->|"Narrow SECURITY DEFINER RPCs"| GuestDB

  WebhookAuth -->|"Least-privilege role"| OutboxDB
  OutboxDB --> Mailpit
  OutboxDB -.->|"Disabled in prod until Phase 7B"| Resend
```

### Principal Threat Actors Considered
1. **Unauthenticated Internet Attacker:** Probing public wedding slugs, brute-forcing invitation tokens, flooding webhooks/RSVP endpoints, or attempting SSRF/XSS/CSRF against guest or admin flows.
2. **Malicious or Curious Wedding Guest:** Possessing a valid household invitation token and attempting to access other households, other weddings, private wedding settings, administrative routes, or other guests' dietary/message data.
3. **Compromised or Over-Privileged Staff Member:** Holding a valid `viewer`, `coordinator`, or `planner` account and attempting privilege escalation (e.g., accessing private guest messages, managing team roles, modifying owner settings, or injecting `javascript:` links via the Website Editor).
4. **Cross-Tenant Attacker:** Legitimate owner of Wedding B attempting to read, mutate, import into, export from, or send emails on behalf of Wedding A by swapping `weddingId`, `guestId`, `householdId`, `invitationId`, or `tableId`.
5. **Source-Code Inspector:** An attacker with full read access to this public portfolio repository. Authorization and cryptography never rely on source-code secrecy.

---

## 2. Authentication, Mandatory MFA & BFF Sessions

- **No Client-Side Auth Tokens:** The React frontend never receives Supabase `access_token`, `refresh_token`, or database keys. All authentication runs through the Cloudflare Worker BFF (`worker/services/authService.ts`).
- **Opaque Session Cookies (`worker/auth/cookies.ts`):**
  - Production administrative sessions use `__Host-wedding_session` (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`, no `Domain`).
  - Local development uses `wedding_session_dev` (`HttpOnly`, `SameSite=Strict`, `Path=/`).
  - Session identifiers carry 256 bits (32 bytes) of Web Crypto CSPRNG entropy (`43`-char base64url) and are stored in `app_security.bff_sessions` solely as SHA-256 digests (`session_id_hash`).
- **Mandatory Authenticator TOTP MFA (`worker/services/mfaService.ts`):**
  - Applies uniformly to all five administrative roles (`owner`, `partner`, `planner`, `coordinator`, `viewer`).
  - Uses native Supabase Auth (`GoTrue`) TOTP enrollment, challenge, and verification. AAL2 claims are never fabricated.
  - AAL1 sessions are restricted strictly to MFA enrollment/challenge/verification, MFA recovery request, session inspection, and logout.
  - Upon authentic AAL2 elevation, the BFF atomically rotates the opaque session identifier, invalidates the prior AAL1 identifier, binds a fresh CSRF token, and prevents stale concurrent refresh leases from overwriting or downgrading AAL2.
- **Session Lifecycle & Concurrency (`supabase/migrations/20261128000004_bff_sessions.sql`):**
  - Idle timeout (`1800s` default) and absolute lifetime (`43200s` default) are enforced server-side.
  - Concurrent upstream token refreshes are serialized via PostgreSQL lease rows (`session_refresh_lease_seconds`) so six simultaneous requests trigger a single upstream refresh without extending `absolute_expires_at`.
  - Membership removal, password recovery, and studio MFA reset immediately revoke all affected BFF sessions.
- **MFA Recovery:** No email-only AAL2 bypass or permanent recovery password exists. Users submit an audited `mfa_recovery_requests` ticket; out-of-band studio verification executes `scripts/studio-mfa-reset.mjs`, removing the lost factor, revoking all sessions, recording `mfa.recovery_completed`, and sending a security notification.

---

## 3. Multi-Tenant Authorization & PostgreSQL RLS

- **Independent Dual Enforcement:** Every protected wedding-management operation enforces authentication, mandatory AAL2, active wedding membership, and role permissions at **both** the Worker middleware/service layer (`worker/auth/authorization.ts`) and PostgreSQL RLS (`app_security.is_wedding_member`, `app_security.has_permission`, `app_security.is_aal2`).
- **`FORCE ROW LEVEL SECURITY`:** Enabled on all 23 tenant tables in `public`. Direct `anon` access to tenant tables is revoked; public wedding content is exposed solely via the strict `public.get_public_wedding_site(slug)` projection when `wedding_settings.is_public = true`.
- **Views & RPC Hygiene:**
  - Summary views (`v_dashboard_stats`, `v_meal_summary`, `v_song_request_counts`) declare `WITH (security_invoker = true)` and are never granted to `anon`.
  - Every `SECURITY DEFINER` and `SECURITY INVOKER` function across all 14 migrations pins `SET search_path = ''`, uses explicit schema qualification, revokes `PUBLIC` execution, and grants `EXECUTE` strictly to the minimal required role.
- **Least-Privilege Internal Database Roles:**
  - `bff_session_manager`: scoped exclusively to `app_security.bff_sessions` session lifecycle RPCs.
  - `guest_access_manager`: scoped exclusively to isolated guest invitation verification, guest sessions, and transactional guest RSVP RPCs.
  - `email_dispatch_manager`: scoped exclusively to outbox claiming, attempt completion, and signed webhook recording RPCs.
  - None of these roles possess general `service_role` superuser-like bypass across tenant tables.

---

## 4. Cryptography & Key Separation

| Cryptographic Purpose | Algorithm & Construction | Key Ring / Secret | Additional Authenticated Data (AAD) / Binding |
| :--- | :--- | :--- | :--- |
| **Admin BFF Upstream Tokens** | Web Crypto `AES-256-GCM`, 96-bit CSPRNG nonce per write | `SESSION_ENCRYPTION_KEYS` (versioned ring, 256-bit keys) | `userId`, `purpose` (`access`/`refresh`), `keyVersion` |
| **Guest Invitation Credentials** | 256-bit CSPRNG token (`43`-char base64url); `SHA-256` verification hash + `AES-256-GCM` stable link retrieval | `INVITATION_ENCRYPTION_KEYS` (strictly disjoint from session ring; overlap fails closed via `assertDisjointKeyRings`) | `v1\|invitation\|<weddingId>\|<householdId>\|<invitationId>\|k<keyVersion>` |
| **Session-Bound & Pre-Login CSRF** | `HMAC-SHA256` constant-time verified tokens | `CSRF_SIGNING_SECRET` | Bound to opaque admin or guest session ID / signed HttpOnly pre-login cookie |
| **Resend Webhook Signatures** | Svix `HMAC-SHA256` (`v1,<b64>`) over `<svix-id>.<svix-timestamp>.<rawBody>` | `RESEND_WEBHOOK_SECRET` | 5-minute replay tolerance window + idempotent `email_webhook_events` deduplication |

All cryptographic configuration fails closed on missing, short, placeholder, or overlapping keys with zero hardcoded fallbacks.

---

## 5. Browser, API, Injection & File-Safety Controls

- **HTTP Security Headers:**
  - **Worker API (`worker/middleware/securityHeaders.ts`):** Every response (including `404` and centralized `onError` responses) emits `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy`, `X-Robots-Tag: noindex, nofollow, noarchive`, `Cache-Control: no-store`, and `Strict-Transport-Security` in `APP_ENV=production`.
  - **Static Frontend (`public/_headers`):** Production static hosting template sets a strict design-compatible CSP (no `unsafe-eval`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `HSTS`, and `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Origin, CORS & CSRF Protection:**
  - `originAndCorsMiddleware()` rejects untrusted `Origin` headers (including `Origin: null`) with `403`, never emits `*`, and blocks `Sec-Fetch-Site: cross-site` state-changing requests.
  - All authenticated admin mutations require `X-CSRF-Token` bound to the active opaque session; guest RSVP/open/logout mutations require `X-Guest-CSRF-Token` bound to the active guest session; pre-login mutations require the signed pre-login CSRF cookie + header.
- **XSS & URL Scheme Prevention:**
  - Zero `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `eval`, `new Function`, or `document.write` sinks across `src/`.
  - Server-side Zod schemas reject non-HTTP(S) schemes (`javascript:`, `data:`, `vbscript:`) across `venues[].mapLinks`, `accommodations[].bookingUrl`, `registry[].url`, and email CTA links.
  - `ButtonAnchor` (`src/components/ui/Button.tsx`) independently strips unsafe URI schemes and enforces `target="_blank" rel="noopener noreferrer"`.
  - Branded email previews render exclusively inside `<iframe sandbox="" srcDoc={...} />` (`CommunicationsPage.tsx`), and all template variables are HTML-escaped with strict allowlisted placeholders (`worker/services/emailTemplates.ts`).
- **Spreadsheet Import & Export Safety (`worker/services/spreadsheetSafety.ts` & `src/utils/csv.ts`):**
  - Bounded RFC 4180 CSV parser enforces NUL-byte rejection, max rows (`1000`), max columns (`30`), and max cell length (`1000`).
  - Import validation detects and rejects formula triggers (`=`, `+`, `-`, `@`, control chars, Unicode equivalents) in identity fields; all CSV and XLSX exports neutralize formula prefixes.
- **Rate Limiting & Resource Bounds:**
  - Global `/api/v1/*` rate limit plus dedicated per-IP/per-account buckets for login, MFA enroll/challenge/verify/recovery, team invitation inspect/activate, password recovery request/confirm, guest invitation verify (`30 / 15m`), and guest RSVP submit (`30 / 15m`).
  - JSON body guard (`MAX_BODY_BYTES`, default `128 KiB`) and webhook pre-read + post-read `MAX_WEBHOOK_BODY_BYTES` (`64 KiB`) caps.
- **Structured Log Redaction (`worker/logging/logger.ts`):** Deeply redacts cookies, JWTs, Bearer headers, passwords, secrets, TOTP/OTP codes, `otpauth://` URIs, QR codes, recovery codes, invitation URL tokens, emails, phones, dietary/allergy notes, webhook signatures, and email/message bodies.

---

## 6. Explicit Mode & Production Bundle Isolation

- **Standalone Portfolio Demo (`npm run dev` / `npm run build:demo`):** Uses Vite `--mode demo` compile-time aliasing to in-browser mock services and fictional data (`0` backend calls, `0` credentials).
- **Commercial Production Build (`npm run build`):** Compile-time fail-closed isolation eliminates all demo services, fictional seeds, `/demo` routes, and floating demo controls from `dist/`. Verified by `npm run verify:prod-bundle` (`0` source maps, `0` forbidden demo/mock markers).
- **Local Development Safety:** `worker/config/env.ts` and `scripts/local-supabase-config.mjs` reject non-loopback `SUPABASE_URL` values in `local`/`development` modes so local testing cannot accidentally hit a hosted database.

---

## 7. Future Commercial Deployment Activation Checklist (Deferred — Not Active)

Before deploying commercially (Phase 7B+):
1. Provision production Cloudflare Workers + Cloudflare Pages with `APP_ENV=production`, `https://` `TRUSTED_ORIGINS`, and `public/_headers` active.
2. Replace `LocalMemoryRateLimiter` with a distributed Cloudflare Rate Limiting / Durable Object binding for multi-edge consistency.
3. Store distinct production 256-bit `SESSION_ENCRYPTION_KEYS`, `INVITATION_ENCRYPTION_KEYS`, `CSRF_SIGNING_SECRET`, and least-privilege DB JWTs exclusively in Cloudflare encrypted Secrets (never in files).
4. Complete `PRODUCTION_EMAIL_SETUP.md` (verified Resend domain, SPF/DKIM/DMARC, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, and Cloudflare Cron Trigger activation).
5. Enable Supabase production backups, PITR, audit log retention, and alerting.
6. Complete independent asset licensing clearance (`ASSET_LICENSES.md`) and populate a monitored vulnerability contact in `SECURITY.md` prior to public GitHub publication.
