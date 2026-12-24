# RSVP Architecture — Transactional Persistence, Concurrency & Attendance Tracking

> **Scope:** Phase 5 implements real guest RSVP retrieval, transactional submission and editing, authorized plus-one management, server-side deadline enforcement, idempotency and optimistic concurrency control, administrative response overrides, and live dashboard attendance synchronization across PostgreSQL, Supabase RLS, the Cloudflare Worker BFF, and the React frontend.
>
> **Important Boundary:** Production email delivery (Resend) belongs to Phase 7; full meals/menu CRUD belongs to Phase 6A; seating management belongs to Phase 6B; song/message moderation belongs to Phase 6C; spreadsheet imports and exports belong to Phase 6D.

---

## 1. RSVP Domain Model & Status Semantics

The RSVP system models **individual guest attendance inside a household invitation**, while keeping household-level status derived strictly from persisted PostgreSQL records:

- **Individual Guest Status (`public.rsvps.status`):**
  - `pending` — No authoritative response yet (unsubmitted drafts are never counted as confirmed responses).
  - `attending` — Confirmed attendance for the target wedding event (`public.events`), optionally paired with a `public.meal_selections` row and `dietary_restrictions`.
  - `declined` — Confirmed non-attendance. Trigger `app_security.cleanup_declined_rsvp()` automatically removes any `public.meal_selections` and `public.seating_assignments` when a guest declines.
- **Household-Level Projection (`RSVP`):**
  - Constructed server-side via `app_security.build_household_rsvp_projection(...)` and `worker/services/rsvpProjection.ts`.
  - Supports **mixed household responses** (for example, 2 attending and 1 declined in a household of 3).
  - Returns `null` when no active household member has a non-pending response (`attending` or `declined`), preserving an exact distinction between *no response yet* and *declined*.
  - Carries server-generated `submittedAt`, `updatedAt`, monotonically increasing `revision`, `eventId`, and `source` (`guest | team | system`).
- **Invitation Lifecycle Synchronization (`public.invitations.status`):**
  - Opening an invitation marks `opened_at` and transitions `not_sent` / `sent` → `opened` (never counted as a completed RSVP; automated link scanners cannot submit an RSVP).
  - Committing a transactional RSVP transitions the active invitation to:
    - `rsvp_complete` when at least one household member (or authorized plus-one) is `attending`.
    - `declined` when zero household members are attending and at least one member has `declined`.
  - Revoking or replacing an invitation (`revoked` / `replaced`) immediately cascades to `app_security.guest_sessions` and blocks all subsequent guest RSVP mutations while keeping already-recorded responses visible and manageable by authorized team members.

---

## 2. Guest Authorization & Least-Privilege Isolation

Every guest RSVP operation builds strictly on the Phase 4B isolated guest-access architecture:

1. **No Raw Token in URL or Storage:** The guest verifies their invitation once via `POST /api/v1/guest/invitations/verify`, receives an `HttpOnly` guest session cookie (`__Host-wedding_guest_session` in production / `wedding_guest_session_dev` locally), and receives a domain-separated HMAC-SHA256 `X-Guest-CSRF-Token` held strictly in JavaScript memory.
2. **Dedicated Least-Privilege Database Role (`guest_access_manager`):**
   - Has **zero** direct `SELECT` / `INSERT` / `UPDATE` / `DELETE` privileges on `public.rsvps`, `public.guests`, `public.invitations`, `app_security.guest_sessions`, or `app_security.rsvp_idempotency_keys`.
   - Can execute ONLY the narrow guest RPCs (`guest_verify_invitation_and_create_session`, `guest_session_validate`, `guest_invitation_mark_opened`, `guest_session_revoke`, and `guest_submit_rsvp_atomic`).
   - Completely isolated from `bff_session_manager` (administrative sessions) and never uses `service_role`.
3. **Transactional Re-Validation:** Inside `guest_submit_rsvp_atomic`, PostgreSQL locks the `households` and `invitations` rows `FOR UPDATE` and re-verifies guest session validity, invitation revocation/replacement/expiration, wedding non-archived status, current active household membership, event eligibility, plus-one entitlement, and deadlines before writing a single row.

---

## 3. Event Eligibility & Plus-One Rules

### Event Eligibility
- If explicit rows exist in `public.event_invitations` for `(wedding_id, household_id)`, the household is restricted **strictly** to those events. Any submission targeting an unauthorized `event_id` is rejected with SQLSTATE `P0007` (`403 FORBIDDEN`).
- If a household has no explicit `event_invitations` restrictions, it is eligible for the wedding's configured `public.events` (preferring `kind = 'reception'` as primary RSVP event, else the lowest `sort_order`), and implicit `event_invitations` rows are materialized atomically so the composite foreign key `(wedding_id, household_id, event_id)` on `public.rsvps` always holds.

### Plus-One Authorization & Lifecycle
- Enforced exclusively on the server against `public.households.plus_one_allowed` and `seats_allocated` (client claims are never trusted).
- Requires at least one invited household member to be `attending`.
- Creates at most **one** named plus-one guest record (`public.guests.plus_one_of = primary_guest_id`, `age_group = 'adult'`, `is_primary = false`) in the same household and wedding, enforcing `enforce_guest_integrity()` and non-children-only meal rules.
- **Updates & Removal:** Re-submitting with an updated plus-one name updates the existing record in place (zero duplicates). Removing a plus-one marks its RSVP `declined` (triggering automatic `meal_selections` and `seating_assignments` cleanup) and archives the plus-one guest (`archived_at = now()`) so it no longer counts in active attendance totals while preserving audit integrity. Re-adding a plus-one later restores and updates that record cleanly.
- **Relationship to Administratively Created Guests:** Invited members have `plus_one_of IS NULL` and count toward `stats.invited`; guest-managed plus-ones have `plus_one_of IS NOT NULL` and are tracked separately in `stats.plusOnes` and `PlusOnesPage` while being included in `stats.attending`.

---

## 4. Database Schema, Constraints & Transactional Atomicity

Migration 009 (`supabase/migrations/20261128000009_phase5_rsvp_transactional_persistence.sql`) extends the existing Phase 2B normalized schema without duplicating tables or weakening RLS:

| Table | Purpose & Key Invariants |
|---|---|
| `public.rsvps` | Per-guest, per-event response (`UNIQUE (wedding_id, event_id, guest_id)`), tenant-scoped composite FKs to `households`, `invitations`, `guests`, and `event_invitations`, `revision >= 1`, `updated_by_actor` (`guest \| team \| system`), additive `updated_by_user_id` and `deadline_override`. |
| `public.meal_selections` | 1:1 per attending RSVP (`UNIQUE (wedding_id, rsvp_id)`). Trigger `enforce_meal_selection_integrity()` blocks deactivated new assignments, cross-wedding options, non-attending meal selections, and `children_only` meals for adults. |
| `public.song_requests` | 1 optional song request per household (`UNIQUE (wedding_id, household_id)`), atomically upserted or cleared on RSVP commit. |
| `public.guest_messages` | 1 optional private message per household (`UNIQUE (wedding_id, household_id)`), atomically upserted or cleared on RSVP commit. |
| `app_security.rsvp_idempotency_keys` | Private server-managed table (`FORCE RLS`, `REVOKE ALL` from external roles) keyed by `(wedding_id, household_id, idempotency_key)` storing 32-byte SHA-256 `request_hash`, committed `response_payload`, and 24-hour `expires_at`. |
| `public.audit_logs` | Append-only immutable trail (`rsvp.submitted`, `rsvp.updated`, `rsvp.admin_updated`, `rsvp.deadline_override`) storing strictly non-sensitive metadata (`source`, `revision`, `eventId`, counts, `requestId`). |

All multi-table mutations inside `public.guest_submit_rsvp_atomic` and `public.admin_update_guest_response_atomic` run in a single PostgreSQL ACID transaction. Any validation, authorization, meal, capacity, deadline, or concurrency failure rolls back every change automatically—zero partial saves.

---

## 5. Idempotency & Optimistic Concurrency Control

| Scenario | Server Mechanism | Outcome |
|---|---|---|
| Double-click / slow network retry / post-commit timeout | Per-attempt `Idempotency-Key` header + SHA-256 canonical `request_hash` checked inside `households FOR UPDATE` **before** revision comparison | Replays exact committed `RSVP` (`idempotentReplay: true`) with zero duplicate rows, audit logs, or emails |
| Reusing an `Idempotency-Key` with a modified payload | Constant comparison against stored `request_hash` | `409 CONFLICT` (SQLSTATE `P0008`) |
| Two household devices submitting simultaneously | `households FOR UPDATE` row lock + `expectedRevision` vs current DB `revision` | First device commits `revision + 1`; second receives `409 CONFLICT` (SQLSTATE `40001`) with `"Reload latest response"` UX |
| Concurrent guest edit + admin override | Both `guest_submit_rsvp_atomic` and `admin_update_guest_response_atomic` lock `households FOR UPDATE` and increment `revision` | Stale writer receives `409 CONFLICT`; no silent overwrite |

**Trade-offs:** Row-level locking on `public.households` serializes writes *per household* (typically 1–6 guests), which introduces zero cross-household contention while guaranteeing linearizable revision increments and exact idempotency replay semantics.

---

## 6. Deadline, Timezone Enforcement & Administrative Overrides

- **Authoritative Server Time:** PostgreSQL evaluates `now()` against `public.wedding_settings.rsvp_deadline` (for initial guest submission) and `public.wedding_settings.rsvp_editable_until` (for subsequent guest edits).
- **Timezone Handling:** Deadlines are stored as `timestamptz` (UTC instants) in PostgreSQL and formatted in the wedding's configured IANA `time_zone` (`weddings.time_zone`) on the frontend and task summaries.
- **Exact Boundary:** Submissions are permitted up to and including the deadline instant (`now() <= rsvp_deadline` / `now() <= rsvp_editable_until`); strictly after (`now() > deadline`), guest mutations fail with `422 DEADLINE_PASSED` (SQLSTATE `P0004`).
- **Separation from Invitation Expiration:** Guests continue to view their wedding site, schedule, venues, and saved response after `rsvp_deadline` passes, until `invitations.expires_at`.
- **Auditable Administrative Overrides:** Authorized roles holding `rsvps.manage` (`owner`, `planner`, `coordinator` with AAL2 MFA) may record or edit responses past the guest deadline via `PATCH /api/v1/guests/:guestId/response`. PostgreSQL sets `updated_by_actor = 'team'`, `updated_by_user_id = auth.uid()`, `deadline_override = true`, and appends `rsvp.deadline_override` to `public.audit_logs`. `viewer` roles and AAL1 sessions are denied (`403 FORBIDDEN`).

---

## 7. Attendance Aggregation & Dashboard Synchronization

`GET /api/v1/dashboard/overview`, `GET /api/v1/rsvps`, `GET /api/v1/invitations`, and `GET /api/v1/guests` all compute metrics directly from PostgreSQL without double-counting multi-event rows or archived records:

- `invited`: Active (`archived_at IS NULL`) guests with `plus_one_of IS NULL`.
- `plusOnes`: Active guests with `plus_one_of IS NOT NULL` whose RSVP status is `attending`.
- `attending`: Unique active guests (members + confirmed plus-ones) with RSVP status `attending`.
- `declined`: Unique active invited guests (`plus_one_of IS NULL`) with RSVP status `declined`.
- `pending`: Unique active invited guests with no non-pending RSVP row.
- `householdsInvited`: Active households containing at least one active invited guest.
- `householdsResponded`: Active households with a non-null `RSVP` projection.
- `confirmedHouseholds`: Responded households with at least one attending guest.
- `responseRate`: `householdsResponded / householdsInvited` (0 when 0 households).

**Synchronization Behavior:** Dashboard screens query live PostgreSQL endpoints on load and reload after administrative edits (`useAsync`). Real-time WebSocket subscriptions are intentionally omitted in Phase 5 to avoid unnecessary operational complexity; refreshing or navigating between dashboard views reflects newly committed guest RSVPs immediately.

---

## 8. Sensitive Data Handling, Drafts & Local Email Boundaries

- **Draft Privacy (`useRsvpDraft`):** Form draft state (attendance, meals, dietary restrictions, allergies, plus-one name, song, and message) lives strictly in React component memory. Zero invitation tokens, guest session IDs, dietary notes, or private messages are written to `localStorage` or `sessionStorage`. Recoverable network errors preserve the in-memory form so guests can retry safely without losing answers.
- **No Sensitive Leakage in Logs or Audit History:** Neither Worker structured logs nor `public.audit_logs` ever store raw invitation tokens, guest session IDs, dietary/allergy text, or private guest message bodies.
- **Cache Control:** Every guest and administrative RSVP endpoint emits `Cache-Control: no-store`.
- **Local Confirmation Email Testing (Mailpit Only):** On a fresh non-replay guest commit in `local`/`development` modes, if the household's primary contact has a fictional test email, the Worker attempts a decoupled local SMTP delivery to loopback Mailpit (`127.0.0.1:54325`) labeled `[Local Test]`. Email failures are caught independently and never roll back a committed RSVP; idempotent retries never send duplicate confirmation emails. Production sets `mode: "skipped"` until Phase 7 integrates Resend with durable retries and webhook tracking.

---

## 9. Sequence Diagrams

### 9.1 Initial Guest RSVP Submission

```mermaid
sequenceDiagram
  autonumber
  actor Guest
  participant UI as React RsvpFlow
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (guest_access_manager)
  participant Mailpit as Local Mailpit (dev only)

  Guest->>UI: Complete attendance, meals, plus-one & confirm
  UI->>Worker: PUT /api/v1/guest/rsvp (HttpOnly cookie, X-Guest-CSRF-Token, Idempotency-Key, expectedRevision=0)
  Worker->>DB: guest_session_validate(sessionHash)
  DB-->>Worker: ok + csrfTokenHashHex
  Worker->>Worker: Constant-time CSRF check & SHA-256 requestHash
  Worker->>DB: guest_submit_rsvp_atomic(...)
  DB->>DB: Lock household + invitation FOR UPDATE
  DB->>DB: Re-verify invitation, deadline, members, meals & plus-one
  DB->>DB: Atomic upsert rsvps, meal_selections, plus-one guest, song, message, invitation.status, audit_logs, idempotency_key
  DB-->>Worker: Committed RSVP (revision=1) + invitationContext
  opt Fresh commit in local/dev with primary email
    Worker->>Mailpit: Send [Local Test] RSVP received confirmation (non-fatal)
  end
  Worker-->>UI: 200 OK (Cache-Control: no-store) + authoritative RSVP
  UI-->>Guest: Display committed RSVP confirmation summary
```

### 9.2 Guest Response Modification

```mermaid
sequenceDiagram
  autonumber
  actor Guest
  participant UI as React RsvpPage / RsvpFlow
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (guest_access_manager)

  Guest->>UI: Reopen /rsvp & click "Edit response"
  UI->>Worker: GET /api/v1/guest/session (HttpOnly cookie)
  Worker->>DB: guest_session_validate(sessionHash)
  DB-->>Worker: Live InvitationContext + persisted RSVP (revision=1)
  Worker-->>UI: 200 OK + fresh guestCsrfToken
  UI-->>Guest: Prepopulate saved responses, plus-one, song & message
  Guest->>UI: Modify selections & confirm update
  UI->>Worker: PUT /api/v1/guest/rsvp (expectedRevision=1, new Idempotency-Key)
  Worker->>DB: guest_submit_rsvp_atomic(...)
  DB->>DB: Verify now() <= rsvp_editable_until & revision == 1
  DB->>DB: Atomic update to revision=2 + cleanup declined meals/plus-one + audit rsvp.updated
  DB-->>Worker: Committed RSVP (revision=2)
  Worker-->>UI: 200 OK
  UI-->>Guest: Display "Your RSVP has been updated."
```

### 9.3 Concurrent Submission Conflict (Two Devices)

```mermaid
sequenceDiagram
  autonumber
  participant DeviceA as Guest Device A (rev 1)
  participant DeviceB as Guest Device B (rev 1)
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL

  par Simultaneous Edits
    DeviceA->>Worker: PUT /api/v1/guest/rsvp (expectedRevision=1, idemKey-A)
    DeviceB->>Worker: PUT /api/v1/guest/rsvp (expectedRevision=1, idemKey-B)
  end
  Worker->>DB: Device A acquires household FOR UPDATE
  Worker->>DB: Device B blocks waiting on household FOR UPDATE
  DB->>DB: Device A matches rev=1 -> commits rev=2 & releases lock
  DB-->>DeviceA: 200 OK (revision=2)
  DB->>DB: Device B acquires lock -> sees current rev=2 != expected 1 -> RAISE 40001
  DB-->>Worker: SQLSTATE 40001
  Worker-->>DeviceB: 409 CONFLICT (stale response version)
  DeviceB->>Worker: Guest clicks "Reload latest response" -> GET /api/v1/guest/session
  Worker-->>DeviceB: 200 OK with authoritative revision=2
```

### 9.4 Administrative Response Modification (with Deadline Override)

```mermaid
sequenceDiagram
  autonumber
  actor Admin as Owner / Planner / Coordinator (AAL2)
  participant UI as Dashboard GuestsPage
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (authenticated RLS)

  Admin->>UI: Edit guest RSVP status / meal / dietary & save
  UI->>Worker: PATCH /api/v1/guests/:guestId/response (Admin cookie + X-CSRF-Token)
  Worker->>Worker: Verify AAL2 session, CSRF & rsvps.manage permission
  Worker->>DB: admin_update_guest_response_atomic(...)
  DB->>DB: Verify has_permission(wedding_id, 'rsvps.manage')
  DB->>DB: Lock guest + household + invitation FOR UPDATE
  DB->>DB: Set updated_by_actor='team', updated_by_user_id=auth.uid(), deadline_override=(now()>deadline)
  DB->>DB: Sync meal_selections, invitation.status & append rsvp.admin_updated / rsvp.deadline_override
  DB-->>Worker: Updated metadata
  Worker->>DB: Hydrate GuestRow via RLS
  Worker-->>UI: 200 OK + updated GuestRow
```

### 9.5 Invitation Revocation During Active RSVP Access

```mermaid
sequenceDiagram
  autonumber
  actor Admin as Authorized Owner (AAL2)
  actor Guest
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL

  Guest->>Worker: Active guest session open on /rsvp
  Admin->>Worker: POST /api/v1/invitations/:id/revoke (AAL2 + CSRF)
  Worker->>DB: revoke_household_invitation(...)
  DB->>DB: Mark invitation status='revoked', revoked_at=now()
  DB->>DB: Trigger cascades revoked_at to app_security.guest_sessions
  DB-->>Admin: 200 OK (revoked)
  Guest->>Worker: PUT /api/v1/guest/rsvp (previously valid cookie)
  Worker->>DB: guest_session_validate / guest_submit_rsvp_atomic
  DB-->>Worker: Session/invitation revoked (P0005)
  Worker-->>Guest: 410 REVOKED (zero DB writes)
```

---

## 10. Local Development & Automated Testing Commands (Windows PowerShell)

```powershell
# 1. Start local Supabase (PostgreSQL + GoTrue + Mailpit) and reset migrations
npm run db:start
npm run db:reset

# 2. Generate local auth fixtures, .dev.vars, and .env.development.local
npm run auth:setup-local

# 3. Run all automated verification suites
npm run typecheck
npm test
npm run db:test
npm run test:worker
npm run test:integration

# 4. Run Worker BFF + Vite frontend in API mode locally
npx wrangler dev --port 8787
npm run dev:api

# 5. Standalone credential-free portfolio demo (zero backend required)
npm run dev
```

---

## 11. Known Limitations & Future Phase 6 / 7 Integration

- **Meals Menu Management (Phase 6A):** Newly provisioned weddings start with `0` `meal_options` until Phase 6A adds administrative menu CRUD; `RsvpFlow` gracefully skips the meal dropdown when a wedding has zero active options while enforcing full meal validation whenever options exist.
- **Seating, Songs & Messages Modules (Phases 6B–6C):** Guest song requests and private messages submitted in Phase 5 are persisted to `public.song_requests` and `public.guest_messages` and surfaced in `RsvpTrackingPage`; dedicated Song Requests, Guest Messages, Seating, and Exports dashboard modules connect in Phases 6B–6D.
- **Production Email Delivery (Phase 7):** Local Mailpit confirmation emails are for development verification only; Resend API integration, verified Reply-To headers, delivery status webhooks, and durable email retries belong to Phase 7.
