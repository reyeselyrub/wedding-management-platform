# Authentication & Server-Side Session Architecture (Phase 3A)

This document details the real Supabase Auth + Cloudflare Worker BFF + PostgreSQL ACID session architecture implemented in Phase 3A.

> **Scope note:** Phase 3A implements email/password authentication, server-managed opaque sessions in `app_security.bff_sessions`, AES-256-GCM token encryption, host-only cookies, session-bound CSRF protection, coordinated concurrent refresh-token rotation, and strict AAL1 vs AAL2 enforcement. Full TOTP MFA enrollment/verification, studio owner provisioning, password recovery, and team invitations belong to **Phase 3B**.

---

## 1. Architecture Overview

- **Identity Provider:** Supabase Auth (GoTrue) handles password hashing, credential verification, JWT signing, and refresh-token rotation. The application never stores or logs passwords and never implements custom password auth.
- **Zero Tokens in Browser JavaScript:** Supabase `access_token` and `refresh_token` never leave the Cloudflare Worker. The browser holds only an opaque 256-bit CSPRNG session identifier inside an `HttpOnly`, `SameSite=Strict` cookie (and an in-memory CSRF token).
- **ACID Session Store:** `app_security.bff_sessions` in PostgreSQL stores SHA-256 hashed session IDs, SHA-256 hashed CSRF tokens, AES-256-GCM encrypted upstream tokens, bounded refresh leases, and monotonic version counters.
- **Least-Privilege Database Access:** Session CRUD runs exclusively through `SECURITY DEFINER` RPCs (`public.bff_session_*`, pinned `SET search_path = ''`) granted to a dedicated PostgreSQL role **`bff_session_manager`** (which has **zero** privileges on `guests`, `households`, `invitations`, `rsvps`, `weddings`, `audit_logs`, or direct queries on `app_security.bff_sessions`). Ordinary authenticated business queries use request-scoped user-JWT Supabase clients preserving PostgreSQL RLS and `aal2`.
- **Mandatory MFA Separation:** All 5 dashboard roles (`owner`, `partner`, `planner`, `coordinator`, `viewer`) require verified `aal2`. Password-only sign-in produces a verified `aal1` session (`status: 'mfa_required'`, `permissions: []`) that cannot access any protected wedding dashboard route or data. Wedding guests never create accounts or enroll in MFA to RSVP.

---

## 2. Session Database Schema & Access Restrictions

Defined in `supabase/migrations/20261128000004_bff_sessions.sql`:

| Column | Type / Constraint | Purpose |
|---|---|---|
| `id` | `uuid PK` | Internal session UUID |
| `session_id_hash` | `bytea UNIQUE NOT NULL` (`octet_length = 32`) | SHA-256 digest of the 256-bit CSPRNG opaque cookie identifier (raw ID never stored) |
| `user_id` | `uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` | Verified Supabase Auth user ID |
| `supabase_session_id` | `text` | Upstream GoTrue `session_id` claim for correlation |
| `aal` | `text CHECK (aal IN ('aal1', 'aal2'))` | Verified authentication assurance level |
| `csrf_token_hash` | `bytea NOT NULL` (`octet_length = 32`) | SHA-256 digest of session-bound synchronizer CSRF token |
| `access_token_ciphertext` / `access_token_nonce` | `bytea` (`>= 24B`) / `bytea UNIQUE` (`12B`) | AES-256-GCM encrypted Supabase access token + unique 96-bit nonce |
| `refresh_token_ciphertext` / `refresh_token_nonce` | `bytea` (`>= 24B`) / `bytea UNIQUE` (`12B`) | AES-256-GCM encrypted Supabase refresh token + unique 96-bit nonce |
| `key_version` | `smallint NOT NULL DEFAULT 1` | Key ring version identifier for zero-downtime key rotation |
| `access_token_expires_at` | `timestamptz NOT NULL` | Triggers coordinated proactive refresh before expiry |
| `created_at` / `last_active_at` | `timestamptz NOT NULL` | Lifecycle tracking |
| `idle_expires_at` | `timestamptz NOT NULL` (`<= absolute_expires_at`) | Sliding idle deadline (default **30 minutes**; capped at `absolute_expires_at`) |
| `absolute_expires_at` | `timestamptz NOT NULL` (`> created_at`) | Hard session lifetime (default **12 hours**; NEVER extended by refreshes) |
| `revoked_at` / `revoked_reason` | `timestamptz` / `text` | Immediate BFF-level revocation timestamp and reason |
| `version` | `integer NOT NULL DEFAULT 1` | Monotonic fencing version incremented on token/session rotation |
| `refresh_lease_id` / `refresh_lease_expires_at` | `uuid` / `timestamptz` | Bounded refresh lease (default **15 seconds**) coordinating concurrent refreshes |

### Access Control
- `app_security` schema is excluded from PostgREST (`api.schemas = ["public"]`).
- `app_security.bff_sessions` has `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with zero permissive policies and `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`, and even direct queries by `bff_session_manager`.
- All 10 `public.bff_session_*` RPCs are revoked from `PUBLIC`, `anon`, and `authenticated` and granted exclusively to `bff_session_manager` and `service_role`.
- **Cloudflare Production Connectivity:** In production, the Worker continues using `bff_session_manager` over HTTPS PostgREST with a Worker-only secret `BFF_SESSION_DB_KEY` (or a dedicated least-privilege PostgreSQL login role over Cloudflare Hyperdrive), keeping `service_role` completely out of ordinary session traffic.

---

## 3. Cookie Policy & Expiration Defaults

| Environment | Session Cookie Name | Pre-Login CSRF Cookie | Attributes |
|---|---|---|---|
| **Production** (`APP_ENV=production`) | `__Host-wedding_session` | `__Host-wedding_csrf_pre` | `HttpOnly; Secure; Path=/; SameSite=Strict; Max-Age=43200` (no `Domain` -> host-only) |
| **Local / Dev** (`APP_ENV=local\|development`) | `wedding_session_dev` | `wedding_csrf_pre_dev` | `HttpOnly; Path=/; SameSite=Strict; Max-Age=43200` |

- **Why `SameSite=Strict`:** Dashboard sign-in is exclusively same-site (no external OAuth callback redirects directly into `/dashboard`). `SameSite=Strict` maximizes cross-site cookie defense alongside origin checks and synchronizer CSRF tokens.
- **Production Enforcement:** `APP_ENV=production` unconditionally enforces `__Host-` + `Secure` and rejects `ALLOW_INSECURE_LOCAL_COOKIES=true` at configuration validation time.
- **Application Expiration Defaults:** 30-minute sliding idle timeout (`SESSION_IDLE_TIMEOUT_SECONDS=1800`) and 12-hour hard absolute lifetime (`SESSION_ABSOLUTE_LIFETIME_SECONDS=43200`), enforced server-side in PostgreSQL (`idle_expires_at = LEAST(absolute_expires_at, now() + idle_interval)`).

---

## 4. Token Encryption & Key Management

Implemented in `worker/crypto/sessionCrypto.ts` using the Web Crypto API (`AES-GCM`, 256-bit keys, 128-bit authentication tag):
- **Key Ring (`SESSION_ENCRYPTION_KEYS`):** Versioned comma-separated 32-byte base64 keys (`1:<base64>,2:<base64>`) with `SESSION_ENCRYPTION_CURRENT_KEY_VERSION`. Strictly separate from future Phase 4 `INVITATION_TOKEN_ENCRYPTION_KEYS`.
- **Unique Nonces:** Fresh 96-bit (`12-byte`) CSPRNG nonce generated per encryption (`access_token_nonce` and `refresh_token_nonce` are also constrained `UNIQUE` and `access_token_nonce <> refresh_token_nonce` in PostgreSQL).
- **Immutable Associated Data (AAD):** `bff-session:v1|user:<userId>|purpose:<access|refresh>|kv:<keyVersion>` prevents ciphertext transplantation across users or swapping between access and refresh columns.
- **Key Rotation Strategy:** Add key version `N+1` to `SESSION_ENCRYPTION_KEYS`, set `SESSION_ENCRYPTION_CURRENT_KEY_VERSION=N+1` (new encryptions/refreshes use `N+1`, existing active sessions decrypt with `N` until refreshed or expired after ≤12h), then remove retired key `N` after 12h+ grace window.

---

## 5. Authentication Sequence Diagrams

### 5.1 Login Flow (`GET /auth/csrf` -> `POST /auth/login`)

```mermaid
sequenceDiagram
    participant Browser
    participant Worker as Cloudflare Worker BFF
    participant GoTrue as Supabase Auth
    participant PG as PostgreSQL (bff_session_manager)

    Browser->>Worker: GET /api/v1/auth/csrf (Origin)
    Worker-->>Browser: 200 { csrfToken } + Set-Cookie pre-login HttpOnly CSRF cookie

    Browser->>Worker: POST /api/v1/auth/login { email, password } + X-CSRF-Token + pre-CSRF cookie
    Worker->>Worker: Verify Origin, Sec-Fetch-Site, pre-login CSRF, Zod schema, IP+email rate limits
    Worker->>GoTrue: signInWithPassword(email, password)
    GoTrue-->>Worker: access_token + refresh_token
    Worker->>GoTrue: getUser(access_token) (verify signature/iss/aud/exp/aal)
    GoTrue-->>Worker: Verified user + aal (aal1)
    Worker->>Worker: Generate fresh 256-bit opaque sessionId, derive HMAC CSRF (v1), AES-256-GCM encrypt tokens
    Worker->>PG: bff_session_create(sha256(sessionId), encrypted tokens, sha256(csrf))
    PG-->>Worker: Created session (version=1, idleExpiresAt, absoluteExpiresAt)
    Worker-->>Browser: 200 { status: "mfa_required", aal: "aal1", permissions: [], csrfToken } + Set-Cookie opaque HttpOnly cookie
```

### 5.2 Session Validation Flow (`GET /api/v1/auth/session`)

```mermaid
sequenceDiagram
    participant Browser
    participant Worker as Cloudflare Worker BFF
    participant PG as PostgreSQL (bff_session_manager & RLS)
    participant GoTrue as Supabase Auth

    Browser->>Worker: GET /api/v1/auth/session + opaque HttpOnly cookie
    Worker->>Worker: Validate 43-char base64url format & compute SHA-256(sessionId)
    Worker->>PG: bff_session_get(sessionIdHash)
    PG-->>Worker: Encrypted session row (or NULL)
    Worker->>Worker: Enforce revoked_at IS NULL, idle_expires_at > now, absolute_expires_at > now
    Worker->>Worker: Decrypt access_token with AES-256-GCM + AAD (or run coordinated refresh if expiring)
    Worker->>GoTrue: getUser(access_token) (verify upstream JWT & aal)
    GoTrue-->>Worker: Verified identity + aal
    Worker->>PG: bff_session_touch (slide idle window capped at absolute_expires_at)
    Worker->>PG: Request-scoped user JWT query on wedding_members (RLS enforced)
    Worker-->>Browser: 200 { status: "mfa_required"|"authenticated", aal, user, permissions, csrfToken }
```

### 5.3 Concurrent Token-Refresh Coordination

```mermaid
sequenceDiagram
    participant ReqA as Worker Request A
    participant ReqB as Worker Request B
    participant PG as PostgreSQL (app_security.bff_sessions)
    participant GoTrue as Supabase Auth

    par Simultaneous requests on expired access_token (version=1)
        ReqA->>PG: bff_session_acquire_refresh_lease(hash, ver=1, leaseA, 15s) [FOR UPDATE]
        ReqB->>PG: bff_session_acquire_refresh_lease(hash, ver=1, leaseB, 15s) [FOR UPDATE]
    end
    PG-->>ReqA: status = "acquired" (holds bounded 15s lease)
    PG-->>ReqB: status = "locked" (backs off briefly, does NOT call GoTrue)
    ReqA->>GoTrue: refreshSession(decrypted refresh_token)
    GoTrue-->>ReqA: New access_token + New refresh_token (rotated)
    ReqA->>GoTrue: getUser(new access_token)
    ReqA->>PG: bff_session_complete_refresh(ver=1, leaseA, new ciphertexts, new nonces) [FOR UPDATE]
    PG-->>ReqA: status = "completed", version = 2 (lease cleared, absolute_expires_at unchanged)
    ReqB->>PG: bff_session_get(hash) -> sees version = 2
    ReqB->>ReqB: Decrypts fresh access_token (zero duplicate GoTrue refresh!)
```

### 5.4 Logout & Immediate Revocation (`POST /api/v1/auth/logout`)

```mermaid
sequenceDiagram
    participant Browser
    participant Worker as Cloudflare Worker BFF
    participant PG as PostgreSQL (bff_session_manager)
    participant GoTrue as Supabase Auth

    Browser->>Worker: POST /api/v1/auth/logout + opaque cookie + X-CSRF-Token
    Worker->>Worker: Verify Origin, Sec-Fetch-Site, session validity, constant-time SHA-256(X-CSRF-Token)
    Worker->>PG: bff_session_revoke(sessionIdHash, "logout")
    PG-->>Worker: revoked = true (immediate BFF-level lockout)
    Worker->>GoTrue: POST /auth/v1/logout?scope=local (best-effort upstream revocation)
    Worker-->>Browser: 200 { status: "signed_out" } + Set-Cookie Max-Age=0
```

*Revocation distinction:* BFF-level revocation is **immediate** (`revoked_at` rejects every subsequent cookie lookup at once). Upstream Supabase access tokens are short-lived stateless JWTs; calling GoTrue `/auth/v1/logout?scope=local` revokes the upstream session/refresh token immediately while any already-issued JWT cannot be reused through the BFF because the BFF never exposes JWTs to the browser.

---

## 6. CSRF Protection

- **Authenticated state-changing requests (`POST /api/v1/auth/logout`, future Phase 3B–7 mutations):** Require trusted `Origin`, non-`cross-site` `Sec-Fetch-Site`, AND session-bound `X-CSRF-Token` derived via `HMAC-SHA256(CSRF_SIGNING_SECRET, "bff-csrf:v1|sid:<hash>|ver:<version>")` and verified in constant time against `app_security.bff_sessions.csrf_token_hash`. Tokens never appear in URLs, never expose the session ID, fail if used with another session, and rotate automatically on session version rotation.
- **Pre-login (`POST /api/v1/auth/login`):** Protected by trusted `Origin`, `Sec-Fetch-Site`, `Content-Type: application/json`, and signed `HttpOnly; SameSite=Strict` pre-login CSRF cookie echoed in `X-CSRF-Token`.
- **Safe methods (`GET`, `HEAD`):** Strictly read-only (no business mutations).

---

## 7. Local Development, Provisioning & Testing Commands (Windows PowerShell)

```powershell
# 1. Credential-free portfolio demo (NO Docker, NO Supabase, NO Worker required)
npm run dev

# 2. Local Supabase + Phase 3A auth stack
npm run db:start
npm run db:reset              # Applies Migrations 001–004 + fictional dev seed
npm run auth:setup-local      # Generates gitignored .dev.vars & .env.development.local (secrets never printed)
npm run auth:provision-test-user  # Optional: provisions fictional @example.com GoTrue test user locally
npm run dev:full              # Runs Worker (127.0.0.1:8787) + Vite API mode (127.0.0.1:5175/5173)

# 3. Full verification suites
npm run typecheck
npm test                      # 53 frontend Vitest tests
npm run test:worker           # 22 backend unit tests + 7 real workerd runtime tests
npm run db:test               # 110 real PostgreSQL pgTAP assertions (incl. 24 bff_sessions assertions)
npm run test:integration      # 9 real workerd/GoTrue/Postgres integration & concurrency tests
npm run build
npm run verify:prod-bundle

# 4. Clean shutdown
npm run db:stop
```

---

## 8. Known Limitations & Phase 3B Handoff

- **Rate limiting:** Login and API rate limits use `LocalMemoryRateLimiter` (single-isolate only). Production requires Cloudflare WAF Rate Limiting Rules and/or Durable Object token buckets.
- **MFA Enrollment & Verification (Phase 3B):** Real password sign-in currently stops cleanly at verified `aal1` (`mfa_required`). Phase 3B will implement TOTP enrollment, 6-digit challenge verification, `bff_session_rotate_id` for AAL1 -> AAL2 session rotation, recovery codes, studio owner provisioning, password recovery, and team invitations.
- **Host-resolved public `/api/v1/wedding`:** Unauthenticated `/dashboard/login` no longer depends on public `GET /api/v1/wedding`, ensuring private-by-default weddings can always reach dashboard sign-in cleanly.


---

## Phase 3B — Mandatory TOTP MFA, Secure Account Provisioning, Team Management & RBAC

> **Status:** Implemented and verified locally against Supabase GoTrue `v2.198.0`, PostgreSQL `17.12`, Mailpit (`127.0.0.1:54324`), and Cloudflare Workers (`workerd`). **Not yet production-ready** — transactional email provider integration (Resend), edge distributed rate limiting, and hosted wedding business endpoints belong to Phase 4–7.

### 1. Mandatory TOTP MFA Architecture & Session Rotation
- **Universal Role Mandate:** All five wedding dashboard roles (`owner`, `partner`, `planner`, `coordinator`, `viewer`) must hold a cryptographically verified **AAL2** Supabase session before accessing any protected wedding API endpoint or PostgreSQL RLS policy. Wedding guests never create accounts or enroll in MFA to RSVP.
- **Native Provider Operations:** All MFA operations call real Supabase Auth GoTrue (`v2.198.0`) endpoints through the Worker BFF (`/auth/v1/factors`, `/challenge`, `/verify`, `DELETE /factors/:id`). No custom TOTP secret generation or fabricated AAL2 claims exist.
- **Atomic Elevation (`public.bff_session_elevate_aal2`):**
  1. Re-verifies the newly issued Supabase JWT via `getUser(accessToken)` and asserts `aal === 'aal2'` and matching `userId`.
  2. Mints a new 256-bit CSPRNG opaque session ID and new AES-256-GCM encrypted token pair (unique 96-bit nonces + immutable AAD).
  3. Locks `app_security.bff_sessions` `FOR UPDATE`, atomically replaces `session_id_hash` (immediately invalidating the old AAL1 cookie), updates encrypted tokens, rotates the session-bound CSRF hash, clears any in-flight refresh lease, increments `version`, and preserves original `absolute_expires_at`.
  4. Any obsolete concurrent AAL1 refresh attempting `bff_session_complete_refresh` on the old session hash or lease receives `not_found`/`fenced` and can never overwrite or downgrade the AAL2 session.

```mermaid
sequenceDiagram
  autonumber
  participant Browser as React SPA
  participant Worker as Cloudflare Worker BFF
  participant GoTrue as Supabase Auth (GoTrue v2.198.0)
  participant PG as PostgreSQL (app_security.bff_sessions)

  Browser->>Worker: POST /api/v1/auth/mfa/enroll (AAL1 cookie + X-CSRF-Token)
  Worker->>GoTrue: POST /auth/v1/factors { factor_type: "totp" }
  GoTrue-->>Worker: { factorId, qr_code SVG, secret, uri }
  Worker-->>Browser: 200 (Cache-Control: no-store, zero logging, zero browser storage)
  Browser->>Worker: POST /api/v1/auth/mfa/challenge { factorId }
  Worker->>GoTrue: POST /auth/v1/factors/{id}/challenge
  GoTrue-->>Worker: { challengeId, expiresAt }
  Browser->>Worker: POST /api/v1/auth/mfa/verify { factorId, challengeId, code }
  Worker->>GoTrue: POST /auth/v1/factors/{id}/verify
  GoTrue-->>Worker: { access_token (aal2), refresh_token }
  Worker->>GoTrue: GET /auth/v1/user (cryptographic JWT + aal2 verification)
  Worker->>PG: bff_session_elevate_aal2 (FOR UPDATE, rotate hash+CSRF, clear lease, keep absolute_expires_at)
  PG-->>Worker: { status: "elevated", version: N+1, aal: "aal2" }
  Worker-->>Browser: 200 + Set-Cookie (new opaque AAL2 cookie) + rotated csrfToken + memberships
```

### 2. Restricted Studio Owner Provisioning & Scanner-Safe Account Activation
- **No Unrestricted Public Registration:** `auth.enable_signup = false` in `supabase/config.jsonc`. Eva Coding Studio provisions each paying client's wedding via the restricted server-side workflow (`worker/services/provisioningService.ts` / `scripts/provision-wedding-owner.mjs`) using `service_role`-only RPCs (`studio_provision_begin`, `studio_provision_complete`, `studio_provision_compensate`).
- **Private by Default & Compensating Rollback:** Every provisioned wedding starts with `wedding_settings.is_public = false`. Operations are idempotent via `idempotency_key` (`app_security.provisioning_operations`). If external Supabase Auth invitation fails after database creation, `studio_provision_compensate` cleanly removes partially created wedding rows and deletes any newly created unconfirmed Auth user.
- **Email-Scanner Safety:** Custom templates (`supabase/templates/invite.html`, `recovery.html`) link to `/dashboard/activate?invite=...&token_hash=...` rather than `/auth/v1/verify`. Opening the URL via `GET` only loads the SPA and calls read-only `POST /api/v1/auth/invitations/inspect`, which **never** consumes the one-time token. Tokens are scrubbed from the URL bar via `window.history.replaceState` and consumed only on explicit human `POST` submission with Origin + CSRF protection.
- **Limitation of Bearer Email Links:** Any link delivered by email carries bearer risk if forwarded before acceptance. Mitigations include 72-hour expiration, one-time consumption, strict email identity verification (`verifyOtp` + `lower(verifiedEmail) === lower(invitedEmail)`), recipient-mismatch rejection for existing accounts (`403`), immediate token rotation on resend, and mandatory TOTP MFA enrollment before dashboard entry.

```mermaid
sequenceDiagram
  autonumber
  participant Studio as Eva Coding Studio CLI (server-only)
  participant PG as PostgreSQL (Migrations 005 & 006)
  participant GoTrue as Supabase Auth + Local Mailpit
  participant Owner as Client Owner Browser
  participant Worker as Cloudflare Worker BFF

  Studio->>PG: studio_provision_begin (private wedding + owner_provisioning invite + SHA-256 token)
  Studio->>GoTrue: admin.inviteUserByEmail (redirectTo=/dashboard/activate?invite=...)
  GoTrue-->>Owner: Activation email (invite token + token_hash)
  Studio->>PG: studio_provision_complete (audit owner.provisioned)
  Owner->>Worker: POST /api/v1/auth/invitations/inspect (read-only, scanner-safe)
  Worker-->>Owner: { valid: true, weddingTitle, role: "owner", maskedEmail }
  Owner->>Worker: POST /api/v1/auth/activate (CSRF + fullName + 12+ char password + accept: true)
  Worker->>GoTrue: verifyOtp(token_hash, "invite") + PUT /auth/v1/user (set password)
  Worker->>PG: bff_invitation_accept (consume token, activate owner membership, audit)
  Worker->>PG: bff_session_create (AAL1 encrypted BFF session)
  Worker-->>Owner: 200 + AAL1 cookie -> redirect to Mandatory TOTP MFA Enrollment
```

### 3. Team Invitation Acceptance (New & Existing Multi-Wedding Users)

```mermaid
sequenceDiagram
  autonumber
  participant Admin as AAL2 Owner/Partner (users.manage)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + app_security)
  participant Invitee as Invited Team Member

  Admin->>Worker: POST /api/v1/team/invitations { name, email, role != owner }
  Worker->>PG: INSERT public.team_invitations (via user RLS client) + bff_invitation_issue_token
  Worker-->>Invitee: Local email (GoTrue invite for new user, or Mailpit invite for existing user)
  alt New User
    Invitee->>Worker: POST /api/v1/auth/activate -> AAL1 session -> Mandatory TOTP MFA -> AAL2
  else Existing Multi-Wedding User
    Invitee->>Worker: Sign in + TOTP MFA (AAL2) -> POST /api/v1/auth/invitations/accept
    Worker->>PG: bff_invitation_accept (FOR UPDATE: verify email match, consume token, add wedding_members)
    PG-->>Worker: Preserves all unrelated wedding memberships
  end
```

### 4. Password Recovery Without MFA Bypass

```mermaid
sequenceDiagram
  autonumber
  participant User as Account Holder
  participant Worker as Cloudflare Worker BFF
  participant GoTrue as Supabase Auth + Local Mailpit
  participant PG as PostgreSQL (app_security)

  User->>Worker: POST /api/v1/auth/recovery/request (pre-login CSRF + email)
  Worker->>GoTrue: resetPasswordForEmail (scanner-safe token_hash template)
  Worker-->>User: 200 Generic message (zero account enumeration)
  User->>Worker: POST /api/v1/auth/recovery/confirm (CSRF + tokenHash + new 12+ char password)
  Worker->>GoTrue: verifyOtp(token_hash, "recovery") + update password
  Worker->>PG: bff_session_revoke_user (immediately revoke ALL BFF sessions)
  Worker->>GoTrue: POST /auth/v1/logout?scope=global
  Worker->>PG: bff_record_security_audit ("password.recovery_completed")
  Worker-->>User: 200 Clear cookie + mfaRequiredOnNextSignIn: true
  Note over User,GoTrue: Next sign-in with new password starts at AAL1; existing TOTP MFA remains mandatory!
```

### 5. Immediate Wedding-Scoped Membership Revocation

```mermaid
sequenceDiagram
  autonumber
  participant Owner as AAL2 Owner (Wedding A)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + FOR UPDATE lock)
  participant Member as Multi-Wedding Member (Active AAL2 Cookie)

  Owner->>Worker: DELETE /api/v1/team/members/{memberId} (CSRF + users.manage)
  Worker->>PG: UPDATE wedding_members SET status='revoked', revoked_at=now() (FOR UPDATE wedding lock)
  PG-->>Worker: Last-owner check passed; only Wedding A revoked
  Member->>Worker: POST /api/v1/auth/active-wedding { weddingId: Wedding A } (still holds valid AAL2 cookie)
  Worker->>PG: Live RLS query on wedding_members (status='active', revoked_at IS NULL)
  PG-->>Worker: 0 rows for Wedding A -> 403 FORBIDDEN immediately
  Member->>Worker: GET /api/v1/dashboard/me (Wedding B)
  PG-->>Worker: Active Wedding B membership intact -> 200 OK
```

### 6. MFA Recovery Strategy, Threat Model & Limitations
- **Verified Provider Capability:** Local Supabase GoTrue `v2.198.0` supports native TOTP multi-factor enrollment (including enrolling a backup authenticator device while at AAL2) and does **not** expose native single-use backup codes.
- **Preventive Resilience:** Users at AAL2 can enroll a secondary authenticator app. Deleting the final verified TOTP factor is blocked even at AAL2, and removing any verified factor is strictly denied at AAL1 (`403`).
- **Restricted Manual Studio Recovery Procedure:**
  1. Locked-out AAL1 user submits `POST /api/v1/auth/mfa/recovery/request` with a reason, creating an expiring (72h) ticket in `app_security.mfa_recovery_requests` and writing `mfa.recovery_requested` to `public.security_audit_logs`. This **never** grants AAL2 or removes factors.
  2. In production, Eva Coding Studio verifies identity out-of-band (e.g. live video/callback to the contracted client contact). Ordinary wedding staff cannot reset another user's MFA.
  3. Studio runs the server-only command (`scripts/studio-mfa-reset.mjs`) with the ticket ID and audit notes, which removes lost TOTP factors via Supabase Admin API, invokes `studio_mfa_recovery_complete` (revoking **all** active BFF sessions and writing `mfa.recovery_completed`), and sends a security alert email notifying the account holder.
  4. The user must sign in again with their password and complete fresh TOTP MFA enrollment before regaining AAL2 access.
- **Local vs. Production Distinction:** Local demonstration delivers the security alert via loopback Mailpit (`127.0.0.1:54325`); production requires formal support runbooks, dual-operator approval, and verified transactional email delivery (Phase 7).

### 7. Complete 5-Role × 8-Permission Matrix

| Dashboard Capability | Permission Key | Owner | Partner | Planner | Coordinator | Viewer |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| View dashboard & team roster | *(AAL2 active member)* | ✓ | ✓ | ✓ | ✓ | ✓ |
| Guests, households, plus-ones, meals, imports | `guests.manage` | ✓ | ✓ | ✓ | — | — |
| Invitations & RSVP tracking / overrides | `rsvps.manage` | ✓ | ✓ | ✓ | ✓ | — |
| Seating tables & assignments | `seating.manage` | ✓ | ✓ | ✓ | ✓ | — |
| Website content editor & events | `website.edit` | ✓ | ✓ | ✓ | — | — |
| Guest communications & reminders | `communications.send` | ✓ | ✓ | ✓ | — | — |
| CSV / Excel exports | `data.export` | ✓ | ✓ | ✓ | ✓ | — |
| Team invitations, role changes & removal | `users.manage` | ✓ | ✓ | — | — | — |
| Wedding privacy (`is_public`), Reply-To, retention | `settings.manage` | ✓ | — | — | — | — |
| Studio owner provisioning / ownership transfer | *(Studio `service_role` only)* | — | — | — | — | — |

### 8. Phase 3B Security Audit Logging & Windows PowerShell Commands
- **Append-Only Audit Trail (`public.security_audit_logs` + `public.audit_logs`):** Records `owner.provisioned`, `owner.provisioning_failed`, `account.activated`, `mfa.enrolled`, `mfa.verified`, `mfa.factor_removed`, `mfa.recovery_requested`, `mfa.recovery_completed`, `password.recovery_requested`, `password.recovery_completed`, `team.invitation_created`, `team.invitation_resent`, `team.invitation_accepted`, `team.invitation_revoked`, `team.role_changed`, and `team.member_removed`. A database trigger blocks `UPDATE`/`DELETE` and rejects secret-bearing metadata keys (`password`, `secret`, `totp_secret`, `token`, `code`, `qr_code`, `recovery_link`, `session_id`, `cookie`).

```powershell
# Start local Supabase, rebuild all 6 migrations, run all 150 pgTAP assertions & regenerate types
npm run db:start
npm run db:reset
npm run db:test
npm run db:types

# Generate gitignored local .dev.vars & .env.development.local
npm run auth:setup-local

# Provision a local private client wedding & send activation email to local Mailpit (http://127.0.0.1:54324)
npm run studio:provision-owner -- --slug demo-client-wedding --owner-email owner@example.test --owner-name "Client Owner" --partner-one "Clara" --partner-two "Julian"

# Run all 254 automated checks (frontend, worker unit/runtime, real GoTrue/Mailpit/Postgres integration)
npm test
npm run test:worker
npm run test:integration
npm run typecheck
npm run build
npm run verify:prod-bundle
npx wrangler deploy --dry-run --outdir .wrangler/dry-run

# Clean local teardown (also verify credential-free standalone demo with `npm run dev`)
npm run db:stop
Remove-Item -Force -ErrorAction SilentlyContinue .dev.vars, .env.development.local
```
