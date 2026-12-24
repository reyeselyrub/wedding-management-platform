# Invitation Architecture (`INVITATION_ARCHITECTURE.md`)

This document describes the Phase 4B personalized guest invitation system implemented across PostgreSQL/Supabase (`supabase/migrations/20261128000008_phase4b_invitations_and_guest_sessions.sql`), the Cloudflare Worker BFF (`worker/`), and the React frontend (`src/`).

---

## 1. Security Goals & Scope Boundaries

- **Implemented in Phase 4B:** Cryptographically secure 256-bit invitation tokens, SHA-256 verification digests, AES-256-GCM authenticated encryption with dedicated separated keys, stable authorized link copying, atomic revocation and rotation, isolated server-managed guest-access sessions, household personalization, private-wedding access gating, sensitive URL scrubbing, audit logging, and local Mailpit test email delivery.
- **Deferred to Phase 5:** Real guest/admin RSVP submission persistence and transactional meal/plus-one RSVP writes (`PUT /api/v1/invitations/:token/rsvp` remains controlled `501 NOT_IMPLEMENTED`).
- **Deferred to Phase 7:** Production transactional email delivery via Resend and hosted delivery webhooks (local development uses local loopback Mailpit only; production email dispatch fails closed with `501 NOT_IMPLEMENTED`).

---

## 2. Invitation Lifecycle & Cardinality Policy

Each household may hold **at most one active (non-revoked) invitation at a time**, enforced structurally by the PostgreSQL partial unique index:

```sql
CREATE UNIQUE INDEX invitations_one_active_per_household_uidx
  ON public.invitations (wedding_id, household_id)
  WHERE revoked_at IS NULL;
```

### Status Definitions

| Status | Meaning | Truthfulness & Limitation |
|---|---|---|
| `not_sent` | Active credential generated; no delivery recorded yet. | Generating or copying a link never marks an invitation as delivered. |
| `sent` | Local Mailpit test delivery (or future Phase 7 Resend dispatch) succeeded. | Delivery acceptance does not guarantee the recipient read the message. |
| `opened` | Verified guest session invoked `POST /api/v1/guest/invitations/opened` with guest CSRF token. | Automated HTTP GET link scanners do not trigger `opened`; requires SPA verification and explicit open event. |
| `rsvp_complete` | Reserved for Phase 5 persisted RSVP submission. | Never marked in Phase 4B without persisted RSVP data. |
| `declined` | Reserved for Phase 5 persisted declined RSVP. | Never marked in Phase 4B without persisted RSVP data. |
| `delivery_failed` | Local/provider delivery attempt failed. | Safe to retry or share manually via Copy Link. |
| `revoked` | Permanently disabled by authorized team member; all guest sessions invalidated. | Irreversible (`enforce_invitation_lifecycle_rules` trigger blocks un-revoking). |
| `replaced` | Atomically superseded via token rotation; `replaced_by_invitation_id` points to the successor. | Old token and all old guest sessions fail immediately with `410 REVOKED`. |

---

## 3. Token Generation, Hashing, Encryption & Key Separation

### Token Format & Hashing
- **Generation:** `generateInvitationToken()` draws **32 bytes (256 bits)** from `crypto.getRandomValues` and encodes them as 43-character URL-safe base64url (`^[A-Za-z0-9_-]{43}$`). Tokens never embed wedding slugs, household IDs, guest names, emails, or sequential counters.
- **Verification Digest:** `token_hash` stores the 32-byte raw `SHA-256(token)` digest (`UNIQUE`, `CHECK (octet_length(token_hash) = 32)`). Plaintext tokens are **never** stored in PostgreSQL.

### AES-256-GCM Authenticated Encryption & AAD Binding
- **Purpose:** Enables authorized administrators to copy stable links and send future reminder emails without silently rotating tokens.
- **Nonce:** Fresh CSPRNG 96-bit (12-byte) `token_nonce` per encryption (`UNIQUE`, `CHECK (octet_length(token_nonce) = 12)`).
- **Additional Authenticated Data (AAD):** Every ciphertext is cryptographically bound to:
  ```text
  v1|invitation|<weddingId>|<householdId>|<invitationId>|k<keyVersion>
  ```
  Transplanting a ciphertext across weddings, households, or invitation rows fails GCM authentication immediately.

### Strict Key Separation & Key Rotation Strategy
- Administrative session tokens use `SESSION_ENCRYPTION_KEYS`; invitation tokens use **`INVITATION_ENCRYPTION_KEYS`** (and `INVITATION_ENCRYPTION_CURRENT_KEY_VERSION`).
- `resolveWorkerConfig()` executes constant-time cross-ring comparison (`assertDisjointKeyRings`) and **fails closed** if any key overlaps between the two key rings, if a key is missing/placeholder, or if any key is not exactly 32 bytes.
- **Zero-Downtime Key Rotation Runbook:**
  1. Generate a new 256-bit key (`k2`) outside the repository and append it to `INVITATION_ENCRYPTION_KEYS=1:<k1>,2:<k2>`.
  2. Set `INVITATION_ENCRYPTION_CURRENT_KEY_VERSION=2`.
  3. All newly created/rotated invitations encrypt under `k2` (`key_version = 2`), while existing `key_version = 1` invitations decrypt seamlessly for authorized link retrieval.
  4. Once active `key_version = 1` rows are re-encrypted or expired, remove `1:<k1>` from `INVITATION_ENCRYPTION_KEYS`.

---

## 4. Canonical Invitation URL Strategy

- Canonical URLs are constructed exclusively from validated **`PUBLIC_APP_ORIGIN`**:
  ```text
  https://wedding.example.com/invite/<43-char-token>
  ```
- Local development uses `PUBLIC_APP_ORIGIN=http://127.0.0.1:5173`.
- Production enforces `https://` and non-loopback hostnames, supporting future per-client custom domains.
- Untrusted `Host`, `X-Forwarded-Host`, and query redirect parameters are **never** used to construct invitation links, eliminating host-header injection and open redirects.

---

## 5. Isolated Guest-Access Session Architecture

Guest sessions are completely isolated from administrative BFF sessions across every layer:

| Dimension | Admin BFF Session (Phase 3A/3B) | Guest Invitation Session (Phase 4B) |
|---|---|---|
| **Cookie Name (Prod / Local)** | `__Host-wedding_session` / `wedding_session_dev` | `__Host-wedding_guest_session` / `wedding_guest_session_dev` |
| **Cookie Attributes** | `HttpOnly; SameSite=Strict; Path=/; Secure` (prod) | `HttpOnly; SameSite=Lax; Path=/; Secure` (prod) |
| **Storage Table** | `app_security.bff_sessions` | `app_security.guest_sessions` |
| **PostgreSQL Role** | `bff_session_manager` | `guest_access_manager` (zero direct table privileges) |
| **CSRF Header** | `X-CSRF-Token` | `X-Guest-CSRF-Token` (in-memory only, ready for Phase 5) |
| **Expiration Bound** | Idle 30m / Absolute 12h | `LEAST(now() + GUEST_SESSION_TTL_SECONDS, invitation.expires_at)` |
| **Cross-Use Possible?** | **No** — rejected by guest endpoints (`active: false`) | **No** — rejected by all admin endpoints (`401 UNAUTHENTICATED`) |

- Opening an invitation multiple times is supported (ordinary wedding invitations are not single-use).
- Every `GET /api/v1/guest/session` call re-validates live invitation status, revocation, expiration, wedding archival state, and **current eligible household members** in PostgreSQL—never trusting a stale snapshot.

---

## 6. Wedding Privacy, Household Personalization & Lifecycle Matrix

- **Private Weddings (Default, `is_public = false`):** Unauthenticated visitors receive `404` on `/api/v1/public/weddings/:slug` and a private-invitation notice on `/`. Only a verified invitation unlocks the minimum guest-facing wedding projection (never `replyToEmail`, `guestCapacity`, `retentionDaysAfterWedding`, other households, or admin notes).
- **Public Weddings (`is_public = true`):** General wedding details are viewable publicly, while household personalization and future RSVP actions still require a verified invitation.

| Household Event | Immediate Effect on Existing Invitation & Guest Sessions | Admin Guidance |
|---|---|---|
| Add guest to household | Next verification or session check immediately includes the new active member. | No rotation required. |
| Archive / remove a guest | Archived member disappears immediately; if 0 active non-plus-one guests remain, invitation stops granting access (`unavailable`). | Revoke if household is completely uninvited. |
| Move guest to another household | Transferred guest immediately disappears from old household's projection and appears in target household. | **Rotate** the old household's link if the moved guest still possesses the old bearer URL. |
| Split guest into new household | Guest leaves old household immediately; new household starts without an invitation until generated. | **Rotate** old household's link if needed; generate a new invitation for the split household. |
| Change `plus_one_allowed` | Immediately reflected in live `InvitationContext.household.plusOneAllowed` & `seatsAllocated`. | No rotation required. |
| Delete household | Blocked by `ON DELETE RESTRICT` while invitations exist; revoke first or archive guests. | Revoke invitation before retiring household. |

---

## 7. Expiration, Revocation & Concurrency

- **Expiration Policy:** Separate from `wedding_settings.rsvp_deadline` so guests can still consult venue/travel info after RSVPs close. Default expiration is `max(latestEventEnd + 30 days, now + INVITATION_DEFAULT_VALIDITY_DAYS)` (default 180 days), overridable per invitation.
- **Concurrency Safety:**
  - `create_household_invitation` locks the `public.households` row `FOR UPDATE` and relies on `invitations_one_active_per_household_uidx` so concurrent duplicate generation yields one `201` and one clean `409 CONFLICT`.
  - `rotate_household_invitation` locks `public.households` then `public.invitations` `FOR UPDATE`, atomically marks the old row `replaced` + sets `revoked_at`, inserts the successor, links `replaced_by_invitation_id`, and revokes all active `app_security.guest_sessions` via trigger in one ACID transaction. Concurrent double-rotation yields one `200` and one `409 CONFLICT`.

---

## 8. Role-Based Administrative Permissions & Audit Logging

- **View invitation list & activity history:** All 5 AAL2 wedding roles (`owner`, `partner`, `planner`, `coordinator`, `viewer`) — strictly non-credential metadata only (`link: ''`).
- **Create, bulk-generate, revoke, rotate invitations:** Requires `guests.manage` (`owner`, `partner`, `planner`). Denied (`403`) for `coordinator` and `viewer`.
- **Retrieve usable stable invitation link (`POST /api/v1/invitations/:id/link`):** Explicitly requires `guests.manage` OR `communications.send` (`owner`, `partner`, `planner`). **Explicitly denied for `viewer` and `coordinator`**—read-only metadata access never grants bearer-link retrieval.
- **Send/resend invitation delivery (`POST /api/v1/invitations/:id/resend`):** Requires `communications.send` (`owner`, `partner`, `planner`).
- **Audit Logging:** Records `invitation.created`, `invitation.bulk_created`, `invitation.link_retrieved`, `invitation.sent`, `invitation.resent`, `invitation.delivery_failed`, `invitation.opened`, `invitation.revoked`, and `invitation.rotated` with actor, wedding, household/invitation IDs, and non-sensitive metadata. Raw tokens, full invitation URLs, encryption keys, and guest session IDs are **never** written to logs or audit tables, and `worker/logging/logger.ts` automatically redacts `/invite/<token>` patterns as defense-in-depth.

---

## 9. Sensitive URL Handling & Residual Bearer-Link Risks

1. **POST Body Verification:** The frontend extracts `:token` from `/invite/:token` and sends it in a `POST /api/v1/guest/invitations/verify` JSON body rather than a cacheable/logged `GET` API URL.
2. **Immediate URL Scrubbing:** Upon successful verification, the SPA calls `window.history.replaceState(null, '', '/invite')` (or `'/rsvp'`), removing the bearer token from the address bar, browser history, and subsequent screenshots while preserving reload continuity via the `HttpOnly` guest session cookie.
3. **Referrer & Cache Protections:** `index.html` enforces `<meta name="referrer" content="no-referrer" />`; API responses enforce `Cache-Control: no-store`, `Pragma: no-cache`, `X-Robots-Tag: noindex, nofollow, noarchive`, and `Referrer-Policy: same-origin`.
4. **Zero Browser Storage of Tokens:** Neither the invitation token nor the guest session ID nor the guest CSRF token is stored in `localStorage` or `sessionStorage`. The envelope-opened UI flag uses the non-secret `invitationId` UUID.
5. **Honest Residual Risk Disclosure:** Possession-based invitation links do **not** cryptographically prove the physical identity of the recipient. If a guest intentionally forwards their original link, screenshots it before opening, or accesses it on a shared device, anyone holding the active link can view that household's invitation until the couple rotates or revokes it.

---

## 10. Sequence Diagrams

### 10.1 Invitation Generation

```mermaid
sequenceDiagram
  autonumber
  participant Admin as Admin Dashboard (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant Crypto as invitationCrypto (AES-256-GCM)
  participant PG as PostgreSQL (RLS + RPC)

  Admin->>Worker: POST /api/v1/invitations { householdId } + X-CSRF-Token
  Worker->>Worker: Verify AAL2, guests.manage, session CSRF
  Worker->>Crypto: Generate 256-bit token + random invitationId
  Worker->>Crypto: Encrypt(token, INVITATION_ENCRYPTION_KEYS, AAD) + SHA-256(token)
  Worker->>PG: RPC create_household_invitation (RLS caller JWT)
  PG->>PG: Lock household FOR UPDATE, verify >=1 active guest, insert row, write audit_logs
  PG-->>Worker: Safe metadata (no credentials)
  Worker-->>Admin: 201 Created { invitation } (Cache-Control: no-store)
```

### 10.2 Authorized Stable Link Copying

```mermaid
sequenceDiagram
  autonumber
  participant Admin as Admin Dashboard (Owner/Partner/Planner)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + RPC)
  participant Crypto as invitationCrypto (AES-256-GCM)

  Admin->>Worker: POST /api/v1/invitations/:id/link + X-CSRF-Token
  Worker->>Worker: Verify AAL2, guests.manage OR communications.send, CSRF
  Worker->>PG: RPC retrieve_invitation_credential (RLS caller JWT)
  PG->>PG: Verify permission, tenant ownership, active & unexpired; log invitation.link_retrieved
  PG-->>Worker: { ciphertextB64, nonceB64, keyVersion, ids }
  Worker->>Crypto: Decrypt(envelope, INVITATION_ENCRYPTION_KEYS, AAD)
  Worker->>Worker: Build canonical URL from validated PUBLIC_APP_ORIGIN
  Worker-->>Admin: 200 OK { url, expiresAt } (Cache-Control: no-store, no rotation)
```

### 10.3 Guest Invitation Verification & Guest-Access Session Creation

```mermaid
sequenceDiagram
  autonumber
  participant Guest as Guest Browser (/invite/:token)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (guest_access_manager)

  Guest->>Worker: POST /api/v1/guest/invitations/verify { token }
  Worker->>Worker: Validate 43-char token format, compute SHA-256(token)
  Worker->>Worker: Generate 256-bit opaque guestSessionId + guestCsrfToken (SHA-256 hashes)
  Worker->>PG: RPC guest_verify_invitation_and_create_session
  PG->>PG: Match token_hash, verify active/unexpired/wedding/household, insert app_security.guest_sessions
  PG-->>Worker: Minimum guest-facing InvitationContext + guest-safe wedding projection
  Worker-->>Guest: 200 OK + Set-Cookie(__Host-wedding_guest_session, HttpOnly, SameSite=Lax) + guestCsrfToken
  Guest->>Guest: window.history.replaceState(null, "", "/invite") (scrub bearer token)
```

### 10.4 Guest-Access Session Validation (Reload Persistence)

```mermaid
sequenceDiagram
  autonumber
  participant Guest as Guest Browser (/invite)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (guest_access_manager)

  Guest->>Worker: GET /api/v1/guest/session (Cookie: guest session)
  Worker->>Worker: Validate opaque ID format, hash SHA-256
  Worker->>PG: RPC guest_session_validate
  PG->>PG: Re-verify live session, invitation revocation/expiry, wedding & current eligible members
  alt Valid & Active
    PG-->>Worker: Live InvitationContext + guest-safe wedding projection
    Worker-->>Guest: 200 OK { active: true, invitation, wedding }
  else Revoked / Replaced / Expired
    PG-->>Worker: { status: "revoked" | "expired" }
    Worker-->>Guest: 410 + Clear guest cookie
  end
```

### 10.5 Invitation Revocation

```mermaid
sequenceDiagram
  autonumber
  participant Admin as Admin Dashboard (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + Trigger)

  Admin->>Worker: POST /api/v1/invitations/:id/revoke { reason } + X-CSRF-Token
  Worker->>PG: RPC revoke_household_invitation
  PG->>PG: Lock invitation FOR UPDATE, set status='revoked', revoked_at=now()
  PG->>PG: Trigger immediately revokes all active app_security.guest_sessions
  PG->>PG: Append invitation.revoked to audit_logs
  PG-->>Worker: { status: "revoked", revokedAt }
  Worker-->>Admin: 200 OK
```

### 10.6 Atomic Token Rotation / Replacement

```mermaid
sequenceDiagram
  autonumber
  participant Admin as Admin Dashboard (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant Crypto as invitationCrypto
  participant PG as PostgreSQL (RLS + Trigger)

  Admin->>Worker: POST /api/v1/invitations/:id/rotate { reason } + X-CSRF-Token
  Worker->>Crypto: Generate fresh 256-bit token + newInvitationId + AES-256-GCM ciphertext
  Worker->>PG: RPC rotate_household_invitation
  PG->>PG: Lock household & old invitation FOR UPDATE
  PG->>PG: Mark old row status='replaced', revoked_at=now() -> trigger revokes old guest sessions
  PG->>PG: Insert new invitation row, link replaced_by_invitation_id, log invitation.rotated
  PG-->>Worker: { previousInvitationId, invitation }
  Worker-->>Admin: 200 OK (old link & old guest sessions immediately invalid)
```

---

## 11. Windows PowerShell Verification Commands

```powershell
# 1. Start local Supabase (requires Docker Desktop) and apply all migrations
npm run db:start
npm run db:reset

# 2. Run all PostgreSQL pgTAP suites (including Suite 06 invitations & guest sessions)
npm run db:test

# 3. Generate gitignored local secrets (disjoint session & invitation AES-256 keys + DB role JWTs)
npm run auth:setup-local

# 4. Run frontend, worker unit/runtime, and real Worker-to-Supabase integration suites
npm run typecheck
npm test
npm run test:worker
npm run test:integration

# 5. Verify production bundle isolation and Worker dry-run bundle
npm run build
npm run verify:prod-bundle
npx wrangler deploy --dry-run --outdir .wrangler/dry-run

# 6. Clean up temporary local services and secret files
npm run db:stop
Remove-Item -Force -ErrorAction SilentlyContinue .dev.vars, .env.development.local
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue .wrangler/dry-run
```
