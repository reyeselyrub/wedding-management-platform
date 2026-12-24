# Cloudflare Worker BFF & Secure API Architecture (Phase 2C)

This document defines the Cloudflare Worker Backend-for-Frontend (BFF) architecture, security middleware pipeline, Supabase integration model, local development workflow, testing strategy, and proposed Phase 3A/3B authentication architecture.

> **Scope note:** Phase 2C implements the API infrastructure, security middleware, typed local Supabase connectivity, minimal verification endpoints, and fail-closed gates. Full authentication and session cookies belong to **Phase 3A**; mandatory TOTP MFA, account provisioning, and full RBAC belong to **Phase 3B**; guest/invitation/RSVP/email business endpoints belong to **Phases 4–7**.

---

## 1. High-Level Architecture

```mermaid
flowchart LR
    Browser["Browser (React 19 + Vite 7 SPA)"]
    ViteProxy["Vite Dev Server (127.0.0.1:5173)\nSame-Origin /api/v1 Proxy (API mode only)"]
    Worker["Cloudflare Worker BFF (127.0.0.1:8787)\nHono + Zod + Security Middleware"]
    SupaGW["Local Supabase Gateway (127.0.0.1:54321)\nPostgREST + GoTrue Auth"]
    PG["Local PostgreSQL 17.12 (127.0.0.1:54322)\n21 Tables + Forced RLS + AAL2 + RPCs"]

    Browser -->|"Same-Origin /api/v1/*"| ViteProxy
    ViteProxy -->|"Loopback HTTP (Origin preserved)"| Worker
    Worker -->|"Anon Client (Public Projection RPC)"| SupaGW
    Worker -.->|"Phase 3A+: Request-Scoped User JWT (RLS + AAL2)"| SupaGW
    SupaGW --> PG
```

### Module Structure (`worker/`)

| Module | Responsibility |
|---|---|
| `worker/index.ts` | Cloudflare Worker `ExportedHandler` entry point |
| `worker/app.ts` | Hono application assembly, global middleware chain, `notFound`, and centralized `onError` |
| `worker/config/env.ts` | Fail-closed Zod server configuration validator (blocks hosted DB URLs in `local`/`development`) |
| `worker/errors/apiError.ts` | Standardized `ApiError` & non-leaking JSON serializer aligned with `src/services/api/httpClient.ts` |
| `worker/logging/logger.ts` | Structured JSON logger with deep recursive redaction of secrets, tokens, cookies, PII, and dietary notes |
| `worker/auth/types.ts` | Phase 3A/3B interfaces (`AuthenticatedPrincipal`, `ServerSessionRecord`, `SessionStore`, `SessionResolver`) + Phase 2C `failClosedSessionResolver` |
| `worker/auth/authorization.ts` | 5-role × 8-permission matrix matching `src/domain/permissions.ts` + `requireAuthenticated`, `requireAal2`, `requirePermission`, `assertTenantAccess` |
| `worker/db/supabaseClient.ts` | Typed `@supabase/supabase-js` client factories (`createPublicSupabaseClient`, `createRequestScopedSupabaseClient`, segregated `createAdminSupabaseClient`) using `src/types/database.generated.ts` |
| `worker/middleware/*` | `requestId`, `securityHeaders`, `originAndCors`, `csrf`, `requestValidation` (body size/Content-Type/JSON/methods), `rateLimit` |
| `worker/schemas/*` | Strict Zod route param schemas (`weddingSlugSchema`, `uuidSchema`) and defense-in-depth `publicWeddingSiteSchema` |
| `worker/services/*` | `healthService` (liveness + least-privilege DB readiness) and `publicWeddingService` |
| `worker/handlers/*` | Thin HTTP handlers (`healthHandlers`, `publicWeddingHandlers`, `protectedHandlers`) |
| `worker/routes/v1.ts` | Versioned `/api/v1` routes with explicit HTTP method allowlists (`405 Method Not Allowed`) |

---

## 2. API Request Lifecycle

```mermaid
sequenceDiagram
    participant Client
    participant ReqID as RequestID & SecurityHeaders
    participant Config as Config & Logger
    participant CORS as Origin / CORS / Cross-Site
    participant RL as Rate Limiter
    participant Auth as SessionResolver (Fail-Closed)
    participant Route as Route Method & Body Guard
    participant Handler as Service & Typed Supabase
    participant Error as Centralized onError

    Client->>ReqID: HTTP Request (/api/v1/*)
    ReqID->>Config: Assign CSPRNG X-Request-Id
    Config->>CORS: Validate WorkerBindings (fail-closed except /health/live)
    CORS->>RL: Reject untrusted Origin or Sec-Fetch-Site: cross-site (403)
    RL->>Auth: Check bucket & set X-RateLimit-* (429 if exceeded)
    Auth->>Route: Phase 2C -> { kind: 'anonymous' } (ignores forged headers)
    Route->>Handler: Enforce Allow methods (405), Content-Type (415), size (413), JSON (400), auth (401)
    Handler-->>Client: Safe JSON + Security Headers + Cache-Control + X-Request-Id
    Route--xError: Any ApiError / unexpected exception
    Error-->>Client: Sanitized { code, message, requestId, fieldErrors? } + no-store
```

---

## 3. API Endpoint Inventory (Phase 2C)

| Method & Path | Status | Auth / Access | Cache-Control | Behavior |
|---|---|---|---|---|
| `GET /api/v1/health/live` | **Implemented** | Public | `no-store` | Returns minimal `{ status: 'ok', requestId }`; zero credentials/versions/infra details. |
| `GET /api/v1/health/ready` | **Implemented** | Public | `no-store` | Validates config + real PostgreSQL round-trip via `anon` RPC `get_public_wedding_site('__readiness_probe__')`. Returns `200` or controlled `503`. |
| `GET /api/v1/public/weddings/:slug` | **Implemented** | Public | `public, max-age=60, stale-while-revalidate=30` on `200`; `no-store` on errors | Validates slug, rejects arbitrary query params (`400`), calls `public.get_public_wedding_site(slug)` via `anon` client, strips output via `publicWeddingSiteSchema`. Private weddings and unknown slugs both return identical `404 NOT_FOUND`. |
| `GET /api/v1/dashboard/me` | **Implemented (Fail-Closed)** | Protected (`requireAuthenticated` + `requireAal2`) | `no-store` | Representative protected endpoint. Always returns `401 UNAUTHENTICATED` in Phase 2C, ignoring forged `Authorization`, role, MFA, or wedding-ID headers. |
| `GET /api/v1/session`, `POST /api/v1/auth/*` | **Planned (Phase 3A)** | Fail-closed / `501` | `no-store` | Protected session returns `401`; unimplemented auth actions validate JSON/size/Content-Type then return `501 NOT_IMPLEMENTED`. |
| `/api/v1/dashboard/*`, `/guests*`, `/households*`, `/rsvps*`, `/meal-options*`, `/tables*`, `/seats*`, `/emails*`, `/songs`, `/messages`, `/team*`, `PUT /wedding` | **Planned (Phases 3B–7)** | Protected (Fail-Closed) | `no-store` | Always return `401 UNAUTHENTICATED` in Phase 2C (zero mock fallback). |
| `/api/v1/invitations/:token*`, `GET /api/v1/wedding` | **Planned (Phases 4–5)** | Public / Token-scoped | `no-store` | Return controlled `501 NOT_IMPLEMENTED` (never fabricate success or mock data). |

### Standardized Error Contract
All errors match `src/services/api/httpClient.ts`:
```json
{
  "code": "VALIDATION | UNAUTHENTICATED | FORBIDDEN | NOT_FOUND | METHOD_NOT_ALLOWED | PAYLOAD_TOO_LARGE | UNSUPPORTED_MEDIA_TYPE | RATE_LIMITED | NOT_CONFIGURED | NOT_IMPLEMENTED | DEPENDENCY_UNAVAILABLE | INTERNAL_ERROR",
  "message": "Safe user-facing description",
  "requestId": "uuid",
  "fieldErrors": { "slug": "optional field-level error" }
}
```
Stack traces, raw SQL/PostgREST diagnostics, environment variables, and credentials are never serialized.

---

## 4. Security Middleware Inventory

1. **Request Correlation (`requestId.ts`):** Generates a fresh CSPRNG `crypto.randomUUID()` per request; never trusts unvalidated client IDs.
2. **Security Response Headers (`securityHeaders.ts`):** Applied to normal responses, `404`, and `onError` responses: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `X-Robots-Tag: noindex, nofollow, noarchive`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-origin`, default `Cache-Control: no-store`, and `Strict-Transport-Security` in `production`.
3. **Trusted-Origin & Strict CORS (`originAndCors.ts`):** Rejects untrusted `Origin` headers (`403`) and `Sec-Fetch-Site: cross-site` on mutating requests (`403`); emits `Access-Control-Allow-Origin` + `Access-Control-Allow-Credentials: true` + `Vary: Origin` strictly for exact allowlisted origins (never `*`).
4. **CSRF Infrastructure (`csrf.ts`):** Constant-time `X-CSRF-Token` comparison and `Sec-Fetch-Site` check ready for Phase 3A session-bound double-submit tokens.
5. **Request Validation (`requestValidation.ts`):** Explicit HTTP method allowlists (`405` + `Allow`), `Content-Type: application/json` check (`415`), streaming byte-count cap enforcing `MAX_BODY_BYTES` even on chunked requests (`413`), and malformed JSON handling (`400`).
6. **Rate-Limiting Interface (`rateLimit.ts`):** `RateLimiter` interface with `LocalMemoryRateLimiter` for local development. **Important:** In-memory rate limiting is single-isolate only and does **not** provide reliable distributed protection across Cloudflare's global edge; production must pair this with Cloudflare WAF Rate Limiting Rules and/or Durable Object token buckets.
7. **Log Redaction (`logger.ts`):** Recursively scrubs keys matching credentials, cookies, tokens, passwords, TOTP, emails, phones, and dietary notes, plus Bearer/JWT/email regex scrubbing inside string messages.
8. **Fail-Closed Auth & Authorization (`auth/types.ts`, `auth/authorization.ts`):** Rejects all unauthenticated and forged-header requests; defines the exact 5-role × 8-permission matrix and mandatory `aal2` check for all 5 dashboard roles.

---

## 5. Environment Variables & Local Ports

### Local Ports (Loopback by Default)
| Service | Address | Purpose |
|---|---|---|
| Vite Frontend (`npm run dev` / `npm run dev:api`) | `http://127.0.0.1:5173` | SPA dev server (proxies `/api/v1` to `:8787` in API mode only) |
| Cloudflare Worker (`npm run worker:dev`) | `http://127.0.0.1:8787` | Local `workerd` API BFF |
| Local Supabase API Gateway | `http://127.0.0.1:54321` | PostgREST + Supabase Auth (GoTrue) |
| Local Supabase PostgreSQL | `127.0.0.1:54322` | PostgreSQL 17.12 database |
| Local Supabase Studio / Mailpit | `127.0.0.1:54323` / `54324` | Local DB studio & email catcher |

### Separation of Configuration
- **Frontend public demo (`.env.demo`, committed):** `VITE_APP_MODE=demo`, `VITE_DATA_SOURCE=mock`, `VITE_DEMO_MODE=true`. Used exclusively by `npm run dev` / `npm run build:demo`.
- **Frontend API development (`.env.development.example` -> copy to gitignored `.env.development.local`):** `VITE_APP_MODE=development`, `VITE_DATA_SOURCE=api`, `VITE_API_BASE_URL=/api/v1`, `VITE_DEMO_MODE=false`. Never place private secrets in `VITE_*` variables.
- **Worker non-secret defaults (`wrangler.jsonc`):** `APP_ENV=local`, loopback `TRUSTED_ORIGINS`, limits. No remote bindings.
- **Worker local secrets (`.dev.vars.example` -> copy to gitignored `.dev.vars`):** `SUPABASE_URL=http://127.0.0.1:54321`, `SUPABASE_ANON_KEY=<from npm run db:status>`.
- **Hosted-DB safety guard:** In `APP_ENV=local` or `APP_ENV=development`, `resolveWorkerConfig` **rejects** any non-loopback `SUPABASE_URL`, preventing local development from accidentally contacting hosted production databases.

---

## 6. Database Integration & RLS Preservation

- **Typed Client (`worker/db/supabaseClient.ts`):** Consumes generated `Database` types from `src/types/database.generated.ts`.
- **Ordinary Public Requests:** Use `createPublicSupabaseClient(config)` (`anon` key). PostgreSQL grants allow `anon` zero table access and only `public.get_public_wedding_site(p_slug)`.
- **Future Authenticated Requests (Phase 3A+):** Use `createRequestScopedSupabaseClient(config, principal.verifiedAccessToken)` constructed fresh per request and discarded when the request ends (never shared across users). Because the user's verified Supabase JWT is sent on `Authorization: Bearer <token>`, PostgreSQL evaluates `auth.uid()`, `auth.jwt()->>'aal' = 'aal2'`, active `wedding_members`, and every Phase 2B RLS policy automatically.
- **Administrative Access (`createAdminSupabaseClient`):** Explicitly isolated, fails closed when `SUPABASE_SERVICE_ROLE_KEY` is absent, and never used by ordinary Phase 2C routes.

---

## 7. Proposed Future Authentication & Session Architecture (Phases 3A & 3B)

### 7.1 Design Goals
- Use **Supabase Auth** for password hashing, email verification, password recovery, and RFC 6238 TOTP MFA (never build custom password auth).
- Keep Supabase access & refresh tokens **strictly server-side** — never stored in browser `localStorage` or `sessionStorage`.
- Issue a CSPRNG opaque session identifier (256-bit random token, SHA-256 hashed at rest) inside a host-only cookie:
  - Production: `__Host-wedding_session=<opaque-id>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800` (omitting `Domain` enforces host-only binding and prevents subdomain cookie-tossing).
  - Local HTTP loopback: `wedding_session_dev=<opaque-id>; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800` (enabled only when `APP_ENV !== 'production'`).
- Enforce **mandatory TOTP MFA (`aal2`) for ALL five dashboard roles** (`owner`, `partner`, `planner`, `coordinator`, `viewer`) at both Worker middleware and PostgreSQL RLS layers. **Wedding guests** use opaque invitation links and never create accounts or enroll in MFA to RSVP.

### 7.2 Server-Side Session Storage Evaluation

| Option | Consistency | Immediate Revocation | Concurrent Refresh Safety | Cost & Ops | Worker Compatibility | Verdict |
|---|---|---|---|---|---|---|
| **Cloudflare KV** | Eventual (up to ~60s propagation) | **Weak** (revoked session may remain valid briefly across pops) | **Weak** (last-write-wins races on refresh token rotation can log out users) | Low cost, simple | Native | **Rejected as primary store** without strong lock/revocation layer |
| **Stateless Encrypted Cookie Only** | N/A | **None** without server revocation list (stolen cookie valid until expiry) | Poor (parallel tabs racing refresh-token rotation invalidate each other) | Zero storage cost | Native | **Rejected** (fails immediate revocation & concurrent refresh requirements) |
| **PostgreSQL Transactional `auth_sessions` Table (via Supabase)** | **Strong (ACID)** | **Immediate** (`revoked_at` / `DELETE` visible globally at once) | **Strong** (`SELECT ... FOR UPDATE` row lock serializes concurrent tab token refreshes!) | Zero extra infra beyond Supabase | High (HTTPS RPC from Worker) | **Recommended Primary Option (Phase 3A)** |
| **Cloudflare Durable Objects (SQLite-backed)** | **Strong per-session/user** | **Immediate** (single-threaded actor per session/user) | **Strong** (in-actor mutex serializes concurrent refresh calls natively) | Paid Workers plan required | Native (lowest edge latency) | **Strong Alternative / Scale-Up Option** |

**Recommendation for Phase 3A:** Implement server-managed sessions in a dedicated, RLS-locked **`app_security.bff_sessions`** PostgreSQL table (accessible exclusively via narrow server-side RPCs using `service_role`), encrypting stored Supabase refresh/access tokens at rest with AES-256-GCM using a Worker-only `SESSION_ENCRYPTION_KEY`. This guarantees **ACID consistency**, **instant global revocation** (on sign-out, password reset, role change, or membership revocation), **serialized concurrent refresh-token rotation** via `SELECT ... FOR UPDATE` with a short 10-second grace window for in-flight parallel tab requests, and **zero additional Cloudflare paid bindings** during local dev or early production. If global edge latency demands it later, the `SessionStore` interface in `worker/auth/types.ts` allows swapping to Cloudflare Durable Objects without touching routes or handlers.

### 7.3 Session Lifecycle, CSRF & Membership Revocation
1. **Session Fixation Prevention:** Always mint a brand-new 256-bit CSPRNG `sessionId` upon sign-in AND rotate `sessionId` again upon AAL1 -> AAL2 MFA elevation, invalidating the prior AAL1 session row immediately.
2. **Expiration:** 8-hour rolling idle timeout (`last_active_at`) and 24-hour absolute lifetime (`expires_at`), aligned with `supabase/config.jsonc`.
3. **CSRF Protection:** `GET /api/v1/session` returns a session-bound `csrfToken` (stored hashed in `bff_sessions.csrf_token_hash`), echoed via `X-CSRF-Token` on every state-changing request and verified via `constantTimeEqual` alongside `Origin` and `Sec-Fetch-Site` checks.
4. **Verified Identity Claims:** Never trust unverified JWT payloads or client headers. Validate the Supabase session via Supabase Auth (`getUser` / verified JWKS signature) and resolve active `wedding_members` role + status from PostgreSQL on every request.
5. **Immediate Membership Revocation Effect:** Because every authenticated DB query forwards the user's JWT through PostgreSQL RLS (`status = 'active' AND revoked_at IS NULL`) AND team-revocation endpoints immediately revoke the target user's `bff_sessions` rows and call Supabase Admin `signOut(userId, 'global')`, revoking a wedding member terminates access immediately across all active sessions.
6. **Phase 3B Provisioning & MFA Lifecycle:**
   - **Owner Provisioning:** Studio-controlled server provisioning script/endpoint (public signup remains disabled); sends single-use expiring activation link.
   - **Email Verification & Password Recovery:** Handled via Supabase Auth + custom Resend SMTP with Turnstile + rate limiting.
   - **Team Invitations:** Single-use SHA-256-hashed 72-hour links (`owner`/`partner` with `users.manage`; only `owner` may invite/modify `owner`).
   - **Mandatory TOTP MFA:** New users at AAL1 can read only their own `profiles` and active `wedding_members` row (Phase 2B AAL1 bootstrap) and are routed to TOTP enrollment (QR + secret + 6-digit verification + hashed single-use recovery codes) before obtaining an AAL2 session cookie.

---

## 8. Local Development & Testing Commands (Windows PowerShell)

```powershell
# 1. Credential-free portfolio demo (NO Docker, NO Supabase, NO Worker required)
npm run dev

# 2. Local Supabase stack (Docker Desktop required)
npm run db:start
npm run db:status     # Copy API_URL and ANON_KEY into gitignored .dev.vars
npm run db:reset      # Recreate DB from scratch + seed Wedding A & Wedding B
npm run db:test       # Run 86 PostgreSQL pgTAP security & integrity assertions

# 3. Local Cloudflare Worker (127.0.0.1:8787, no Cloudflare account required)
Copy-Item .dev.vars.example .dev.vars
Copy-Item .env.development.example .env.development.local
npm run worker:dev

# 4. Run Worker + Vite API-mode frontend together (same-origin /api/v1 proxy)
npm run dev:full

# 5. Automated test suites
npm run typecheck          # Frontend + Worker + generated DB types
npm test                   # 53 frontend Vitest regression tests
npm run test:worker        # 13 backend unit tests + 7 real workerd runtime tests
npm run test:integration   # 4 real workerd -> local Supabase integration tests (requires db:start)
npm run build
npm run verify:prod-bundle

# 6. Clean shutdown
# Press Ctrl+C in dev:full / worker:dev terminals, then:
npm run db:stop
```

---

## 9. Known Limitations (Phase 2C)

- In-memory rate limiting (`LocalMemoryRateLimiter`) applies per isolate only; production requires Cloudflare WAF Rate Limiting Rules / Durable Objects.
- Authentication (`Phase 3A`), MFA enrollment/provisioning (`Phase 3B`), invitation token crypto (`Phase 4`), real RSVP persistence (`Phase 5`), and Resend delivery (`Phase 7`) are intentionally unimplemented and fail closed.
- Local Supabase Docker containers on Windows publish ports `54321–54324`; keep Windows Defender Firewall blocking unsolicited LAN traffic and run `npm run db:stop` when finished.
