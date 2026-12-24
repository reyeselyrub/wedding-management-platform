# Multi-Tenant Database Architecture (Phase 2B)

This document describes the PostgreSQL / Supabase database foundation for the Alexander & Isabelle wedding invitation and management platform. It is designed to serve multiple independent paying wedding clients while keeping the fictional portfolio wedding publicly demonstrable and keeping `npm run dev` completely credential-free.

---

## 1. Approved Architecture Commitments

1. **Multi-tenant isolation (`wedding_id`) from Day 1:** Every tenant-owned record carries `wedding_id`. Composite foreign keys `(wedding_id, <entity_id>)` structurally prevent cross-tenant references even for privileged roles, and BEFORE UPDATE triggers make `wedding_id` immutable.
2. **Mandatory MFA (AAL2) for all 5 dashboard roles:** `owner`, `partner`, `planner`, `coordinator`, and `viewer` all require `auth.jwt()->>'aal' = 'aal2'` at the RLS layer. Only a minimal AAL1 bootstrap exists so newly signed-in users can read their own `profiles` row and active `wedding_members` row to prompt TOTP enrollment/verification. Guests do not require MFA.
3. **Invitation token security:** Plaintext invitation tokens are never stored in PostgreSQL. `public.invitations` stores a 32-byte SHA-256 `token_hash` (lookup), AES-256-GCM `token_ciphertext`, globally unique 96-bit `token_nonce`, and `key_version`. Encryption keys remain strictly outside the database and browser. Column-level privileges prevent `anon` and `authenticated` from reading or writing credential columns.
4. **Central studio sending domain + verified per-wedding Reply-To:** Stored on `public.wedding_settings` (`reply_to_email`, `reply_to_verified_at`) and snapshotted onto `public.email_deliveries`.
5. **Private-by-default websites:** `public.wedding_settings.is_public` defaults to `false`. Public website access goes exclusively through `public.get_public_wedding_site(p_slug)` which returns `NULL` for private or unknown slugs and never exposes guest, household, invitation, RSVP, or audit data.

---

## 2. Entity Relationship Diagram

```mermaid
erDiagram
    weddings ||--|| wedding_settings : "has settings"
    weddings ||--|| website_content : "has editorial JSON"
    weddings ||--o{ wedding_members : "has team"
    profiles ||--o{ wedding_members : "belongs to"
    weddings ||--o{ events : "schedules"
    weddings ||--o{ households : "invites"
    households ||--o{ guests : "contains"
    guests ||--o| guests : "plus_one_of"
    households ||--o{ invitations : "issued"
    invitations ||--o| invitations : "replaced_by"
    households ||--o{ event_invitations : "invited to"
    events ||--o{ event_invitations : "includes"
    event_invitations ||--o{ rsvps : "authorizes"
    guests ||--o{ rsvps : "submits"
    invitations ||--o{ rsvps : "via"
    rsvps ||--o| meal_selections : "selects"
    meal_options ||--o{ meal_selections : "chosen in"
    weddings ||--o{ meal_options : "offers"
    weddings ||--o{ seating_tables : "arranges"
    seating_tables ||--o{ seating_assignments : "seats"
    guests ||--o| seating_assignments : "assigned to"
    households ||--o| song_requests : "requests"
    households ||--o| guest_messages : "leaves note"
    weddings ||--o{ email_templates : "customizes"
    weddings ||--o{ email_deliveries : "tracks sends"
    weddings ||--o{ import_jobs : "logs imports/exports"
    weddings ||--o{ audit_logs : "records events"
```

---

## 3. Domain Model, Service Contract & Table Mapping

| Frontend Domain Type (`src/types/*`) | Service Contract (`src/services/contracts.ts`) | PostgreSQL Table(s) / View / RPC | Notes & Constraints |
|---|---|---|---|
| `Wedding`, `Couple`, `Venue`, `EditorialCopy`, `TravelInfo` | `WeddingService.getWedding`, `updateWedding` | `weddings`, `wedding_settings`, `website_content`, `events`, `meal_options`, RPC `get_public_wedding_site(slug)` | Public site reads strictly via `get_public_wedding_site(slug)`; private weddings return `NULL`. |
| `User`, `Session`, `Role` | `AuthService.getSession`, `signIn`, `listTeam`, `updateTeamMemberRole` | `auth.users`, `profiles`, `wedding_members` | `profiles` holds identity only (no roles); `wedding_members` supports multi-wedding users with distinct roles per wedding. |
| `Household` | `GuestService.listHouseholds`, `setPlusOneAllowed`, `createGuests` | `households`, RPC `set_household_plus_one` | `UNIQUE (wedding_id, lower(btrim(name)))`; trigger blocks disabling `plus_one_allowed` while active plus-one exists. |
| `Guest`, `GuestRow` | `GuestService.listGuestRows`, `updateGuest`, `archiveGuest`, `restoreGuest` | `guests` | Soft-archive via `archived_at` (hard DELETE revoked); at most 1 active primary guest per household & 1 active plus-one per host. |
| `Invitation`, `InvitationContext`, `InvitationRow` | `InvitationService.resolveToken`, `markOpened`, `listInvitations`, `resendInvitation` | `invitations`, `event_invitations` | SHA-256 `token_hash` (32B) + AES-256-GCM `token_ciphertext` + unique 12B `token_nonce` + `key_version`. At most 1 active non-revoked invitation per household. |
| `RSVP`, `GuestResponse`, `RsvpSubmission` | `RsvpService.submitRsvp`, `listRsvps`, `GuestService.updateGuestResponse` | `rsvps`, `meal_selections`, `song_requests`, `guest_messages` | `UNIQUE (wedding_id, event_id, guest_id)`; composite FK to `event_invitations` blocks RSVPing to uninvited events; declining auto-clears meal & seat. |
| `MealOption`, `MealOptionWithUsage`, `MealSummary` | `MealService.*`, `DashboardService.getMealSummary` | `meal_options`, `meal_selections`, view `v_meal_summary`, RPC `reassign_and_delete_meal_option` | `ON DELETE RESTRICT` prevents deleting in-use meals; triggers block `children_only` for adults, deactivated meals on insert, and meals on declined RSVPs. |
| `Table`, `SeatAssignment` | `SeatingService.*` | `seating_tables`, `seating_assignments` | `UNIQUE (wedding_id, guest_id)` prevents double-seating; trigger rejects seating archived/declined guests or exceeding table capacity seat numbers. |
| `SongRequest` | `DashboardService.listSongRequests` | `song_requests`, view `v_song_request_counts` | 1 per household; read-only for dashboard users (written atomically during guest RSVP). |
| `GuestMessage` | `DashboardService.listMessages` | `guest_messages` | 1 private note per household; read-only for dashboard users; never exposed publicly. |
| `EmailRecord`, `EmailPreview`, `ReminderKind` | `EmailService.*` | `email_templates`, `email_deliveries` | Resend `provider_message_id` unique; webhook updates via `service_role` only. |
| `ImportGuestRow`, `ImportResult` | `GuestService.importGuests` + CSV/XLSX exports | `import_jobs` | Logs both `guest_import` (requires `guests.manage`) and `data_export` (requires `data.export`). |
| `AuditEvent`, `DashboardOverview` | `DashboardService.getOverview`, `getHistory` | `audit_logs`, view `v_dashboard_stats` | Append-only; `UPDATE` and `DELETE` blocked by privileges, RLS, and trigger. |

---

## 4. Five-Role Permission Matrix (Database Enforced)

Enforced in `app_security.has_permission(p_wedding_id, p_permission)` alongside mandatory `app_security.is_aal2()`:

| Permission | `owner` | `partner` | `planner` | `coordinator` | `viewer` |
|---|:---:|:---:|:---:|:---:|:---:|
| Dashboard Read (AAL2 required) | Yes | Yes | Yes | Yes | Yes |
| `guests.manage` | Yes | Yes | Yes | No | No |
| `rsvps.manage` | Yes | Yes | Yes | Yes | No |
| `seating.manage` | Yes | Yes | Yes | Yes | No |
| `website.edit` | Yes | Yes | Yes | No | No |
| `communications.send` | Yes | Yes | Yes | No | No |
| `data.export` | Yes | Yes | Yes | Yes | No |
| `users.manage` | Yes | Yes | No | No | No |
| `settings.manage` (privacy, Reply-To, retention) | Yes | No | No | No | No |

Additional trigger guardrails (`Migration 002`):
- Users can never change their own role or membership status (`42501`).
- Only an active `owner` may grant, modify, or remove an `owner` membership (`42501`).
- The last active `owner` on any wedding cannot be demoted, revoked, or deleted (`23514`).
- Only an active `owner` may modify `is_public`, `reply_to_email`, `reply_to_verified_at`, or `retention_days_after_wedding` on `wedding_settings` (`42501`).

---

## 5. Row Level Security, Grants & Sensitive Field Protection

1. **Default-Deny Privileges:** All privileges in `public` are revoked from `PUBLIC`, `anon`, and `authenticated` (including `ALTER DEFAULT PRIVILEGES`). `app_security` is never exposed in PostgREST (`supabase/config.jsonc` exposes `["public"]` only and sets `auto_expose_new_tables: false`).
2. **RLS Enabled AND Forced:** Every one of the 21 tables runs both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with explicit `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies.
3. **Anonymous (`anon`) Surface:** Zero direct table grants and zero view grants. `anon` may execute only `public.get_public_wedding_site(p_slug)`.
4. **Column-Level Credential Protection (`public.invitations`):**
   - Granted to `authenticated`: `SELECT` on safe metadata columns (`id, wedding_id, household_id, status, sent_at, opened_at, last_reminder_at, expires_at, revoked_at, revoked_reason, replaced_by_invitation_id, created_at, updated_at`) and narrow `UPDATE` on lifecycle metadata (`status, sent_at, last_reminder_at, revoked_at, revoked_reason`).
   - **Never granted** to `anon` or `authenticated`: `token_hash`, `token_ciphertext`, `token_nonce`, `key_version`. All token issuance, rotation, lookup, and decryption occur exclusively in the future server-side Cloudflare Worker BFF using `service_role` + server-only encryption keys.
5. **Security-Invoker Views:** `v_dashboard_stats`, `v_meal_summary`, and `v_song_request_counts` are declared `WITH (security_invoker = true)`, ensuring PostgreSQL evaluates caller RLS and AAL2 policies on every query.

---

## 6. Local Development, Migration, Seed & Test Workflows

### Credential-Free Frontend Demo (Zero Docker / Zero Supabase)
```powershell
npm run dev
```
Runs the existing Alexander & Isabelle demo workspace with in-memory/localStorage mock services. Requires no Docker Desktop, no Supabase, and no credentials.

### Database-Backed Local Development (Requires Docker Desktop)
Prerequisites:
- Node.js 20+ (verified on v24.18.0)
- Project-local Supabase CLI (`supabase@3.4.0` installed in `devDependencies`)
- Docker Desktop running locally (WSL2 backend on Windows)

Commands:
```powershell
# 1. Start local Supabase containers (restricted to 127.0.0.1 / ::1)
npm run db:start

# 2. Check local endpoints and status
npm run db:status

# 3. Apply all SQL migrations from scratch and load the deterministic two-wedding dev seed
npm run db:reset

# 4. Run real PostgreSQL pgTAP security (RLS/MFA/RBAC) and data integrity suites
npm run db:test

# 5. Regenerate TypeScript database types from the local schema
npm run db:types

# 6. Stop local Supabase containers
npm run db:stop
```

### Local Network Hardening (`supabase/config.jsonc`)
- `db.network_restrictions.enabled = true`, configured with `127.0.0.1/32` and `::1/128`. Note: on Windows Docker Desktop, Supabase CLI's local container orchestration publishes ports `54321–54324` on host interfaces (`0.0.0.0` / `::`) while targeting `127.0.0.1`; ensure Windows Defender Firewall blocks unsolicited inbound LAN traffic to these development ports and run `npm run db:stop` whenever local database services are not actively needed.
- `api.schemas = ["public"]`, `api.auto_expose_new_tables = false`.
- `auth.enable_signup = false`, `minimum_password_length = 12`, `mfa.totp` enroll + verify enabled, `sessions.timebox = "24h"`, `inactivity_timeout = "8h"`.
- Unneeded local services (`realtime`, `storage`, `edge_runtime`, `analytics`) disabled to reduce attack surface and container overhead.

---

## 7. Production Migration & Key Rotation Strategy (Future Phases)

- **Versioned Migrations Only:** All schema changes live in timestamped files under `supabase/migrations/`. Never mutate production schemas manually.
- **Seed Isolation:** `supabase/seeds/dev_seed.sql` is local-only and contains an explicit guard rejecting execution whenever `current_setting('app.environment', true) = 'production'`. Production onboarding will provision real client weddings via dedicated server-side provisioning jobs (Phase 2C+).
- **Invitation Key Rotation:** `invitations.key_version` tracks which server-side AES-256-GCM key encrypted each `token_ciphertext`. Rotating keys introduces `key_version = N+1` in Cloudflare Worker secrets, decrypts with old key version `N`, re-encrypts with a fresh CSPRNG 96-bit `token_nonce` under `N+1`, and leaves `token_hash` unchanged so printed/emailed guest links stay valid.
- **Database Retention & GDPR Purge:** `weddings.retention_delete_at` and `wedding_settings.retention_days_after_wedding` drive scheduled retention purges. Only a privileged maintenance transaction setting `SET LOCAL app.allow_audit_purge = 'on'` may delete expired `audit_logs` rows.
