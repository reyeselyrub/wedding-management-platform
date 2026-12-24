# Seating Management Architecture (Phase 6B)

This document describes the real multi-tenant interactive seating management, table configuration, authoritative capacity enforcement, attendance synchronization, and table-level catering architecture for the Alexander & Isabelle wedding platform.

---

## 1. Existing Seating Functionality Inventory & Scope

The approved luxury seating interface (`src/dashboard/pages/SeatingPage.tsx`, `src/types/seating.ts`, `src/services/contracts.ts`) models **reception table seating** per wedding:

- **Table configuration:** Table `name` (`1–40` chars, unique case-insensitively among active tables), `capacity` (`1–30`), `shape` (`round` | `long`), optional `notes` (`<= 300`), `sortOrder`, `eventId` (defaulting to the wedding's `reception` event), and optimistic concurrency `version`.
- **Guest assignment model:** Accessible one-shot selector controls (`GuestSelect`) assign attending guests to tables, transfer guests atomically between tables, or unassign them cleanly. Individual `seat_number` is supported in the database schema (`1..capacity`, unique per table when specified), while the primary UI assigns guests at table granularity without requiring manual seat numbers.
- **Floor-plan limitation (transparently documented):** The approved visual design renders a responsive editorial two-column layout (sticky `Unassigned` panel with search + responsive grid of table cards with occupancy progress meters and table-level catering strips). Arbitrary X/Y canvas drag-and-drop floor-plan coordinates are **not** part of the approved design and are intentionally not claimed as implemented.

---

## 2. Database Schema & Invariants (Migration 011)

Migration `supabase/migrations/20261128000011_phase6b_seating_management.sql` reuses the existing Phase 2B tables (`public.seating_tables`, `public.seating_assignments`, `public.guests`, `public.rsvps`, `public.events`, `public.audit_logs`) without duplicating guest/RSVP/meal records or weakening RLS:

- **Additive columns on `public.seating_tables`:**
  - `event_id uuid` referencing `public.events(wedding_id, id) ON DELETE RESTRICT` (auto-populated on insert to the wedding's primary `reception` event via `app_security.default_seating_table_event()`).
  - `sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0)`
  - `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)` (auto-incremented by `app_security.maintain_seating_table_lifecycle()`).
  - `archived_at timestamptz NULL` (soft-archival on table deletion so historical audit references remain intact while active queries and active-only name uniqueness treat the table as removed).
- **Active-only uniqueness & seat bounds:**
  - `seating_tables_wedding_name_uidx` on `(wedding_id, lower(btrim(name))) WHERE archived_at IS NULL`.
  - `seating_assignments_wedding_table_seat_uidx` on `(wedding_id, table_id, seat_number) WHERE seat_number IS NOT NULL`.
  - Maximum `100` active seating tables per wedding; capacity `1–30` per table.
- **Authoritative triggers:**
  - `app_security.maintain_seating_table_lifecycle()` blocks capacity reduction below current occupancy (`23514`), blocks direct archival of occupied tables (`23514`), and increments `version`.
  - `app_security.enforce_seating_assignment_integrity()` locks the target `seating_tables` row (`FOR UPDATE`), verifies the table is active, verifies the guest is active and **confirmed attending for the table's event scope** (blocking pending, declined, archived, and ceremony-only guests), and enforces capacity strictly under lock (`40001`).
  - `app_security.cleanup_declined_rsvp()` and `app_security.cleanup_archived_guest()` (`SECURITY DEFINER`, `SET search_path = ''`) record append-only `seating.auto_unassigned` entries in `public.audit_logs` before releasing active seats whenever an RSVP leaves `attending`, a guest is archived, or a plus-one is removed.

---

## 3. Guest Eligibility, Plus-Ones & Attendance Synchronization

- **Eligibility policy:** Strict **confirmed attendance only** (no provisional seating of pending guests). Only non-archived guests (including confirmed authorized plus-ones) with `rsvps.status = 'attending'` for the table's event (`reception`) may hold an active assignment.
- **Plus-one integration:** Confirmed plus-ones are persisted as first-class `public.guests` rows (`plus_one_of IS NOT NULL`) with their own RSVP and meal selection, consuming exactly one seat at their assigned table without double-counting. Removing a plus-one archives the guest row and triggers `seating.auto_unassigned`, releasing the seat atomically.
- **Decline & re-acceptance policy:** Changing a seated guest to `declined` (or `pending`) releases their seat and writes `seating.auto_unassigned` history. If the guest later re-accepts, the platform does **not** silently restore the old table assignment (preventing stale overbooking); the guest re-enters the `Unassigned` pool.

---

## 4. Transactional RPCs, Concurrency & Deadlock Prevention

All five seating RPCs use `SECURITY INVOKER` with pinned `SET search_path = ''` and execute strictly under the caller's verified AAL2 JWT and PostgreSQL RLS:

1. `public.create_seating_table_atomic` — enforces `seating.manage`, max 100 tables, default reception event, writes `seating.table_created`.
2. `public.update_seating_table_atomic` — locks table `FOR UPDATE`, validates `p_expected_version` (`40001`), blocks capacity reduction below occupancy (`40001`), writes `seating.table_updated`.
3. `public.delete_seating_table_atomic` — locks table `FOR UPDATE`, deletes active `seating_assignments` (preserving guests, RSVPs, and meals), marks `archived_at = now()`, writes `seating.table_deleted` with `unassignedGuestIds`.
4. `public.assign_guest_seat_atomic` — acquires transaction-scoped advisory lock `pg_advisory_xact_lock` on `(wedding_id, guest_id)` (allowing `coordinator` roles without `guests.manage` UPDATE RLS to serialize per-guest writes safely), locks source and destination tables in deterministic `ORDER BY id ASC FOR UPDATE` order (eliminating cross-transfer deadlocks), validates capacity/eligibility, applies atomic assign/transfer/unassign, and writes `seating.assigned` / `seating.transferred` / `seating.unassigned`.
5. `public.bulk_assign_seating_atomic` — all-or-nothing atomic household/multi-guest assignment (1–30 unique guests); aborts the entire transaction if any guest is ineligible or net required seats exceed destination capacity.

---

## 5. Seating Statistics, Catering Integration & Dietary Privacy

`computeSeatingPlan()` (`worker/services/seatingService.ts`) computes all seating totals and per-table catering aggregates deterministically from persisted PostgreSQL records:

- `confirmedAttendees` = unique non-archived guests with `attending` reception RSVP (including confirmed plus-ones).
- `seatedAttendees` = active assignments for eligible confirmed attendees across active tables.
- `unassignedAttendees` = `confirmedAttendees - seatedAttendees`.
- `totalCapacity` = sum of active table capacities; `remainingSeats = max(0, totalCapacity - occupiedSeats)`.
- **Table-level catering & dietary privacy:**
  - `GET /api/v1/tables/:tableId/catering` and `GET /api/v1/seating/plan` aggregate confirmed seated guests' real Phase 6A `meal_selections` (including archived/hidden meal flags and missing-meal counts).
  - Contact PII (`email`, `phone`, private guest notes, invitation tokens) is **never** included in seating responses.
  - Free-text dietary/allergy descriptions are returned **only** to AAL2 roles holding `rsvps.manage` (`owner`, `partner`, `planner`, `coordinator`). Read-only `viewer` accounts receive `dietaryCount` and `dietaryRedacted: true` with an empty `dietary: []` array.
  - Audit logs (`public.audit_logs`) record non-sensitive IDs/counts only — never free-text allergy descriptions.

---

## 6. Administrative Permissions & API Endpoint Inventory

All endpoints enforce authenticated session, mandatory **AAL2 MFA**, active wedding membership, `Cache-Control: no-store`, strict Zod schemas (`.strict()`), and session-bound CSRF on every mutating method:

| Method & Path | Permission | Operation |
| --- | --- | --- |
| `GET /api/v1/seating/plan` | AAL2 member | Full seating plan, server stats, table catering, eligible/unassigned guests & recent history |
| `GET /api/v1/seating/summary` | AAL2 member | Server seating statistics & export-ready table/catering breakdown |
| `GET /api/v1/seating/history` | AAL2 member | Recent append-only seating audit history (secret- and allergy-free) |
| `GET /api/v1/tables` | AAL2 member | List active seating tables with occupancy & optimistic `version` |
| `POST /api/v1/tables` | AAL2 + `seating.manage` + CSRF | Create seating table (`201`) |
| `PATCH /api/v1/tables/:tableId` | AAL2 + `seating.manage` + CSRF | Update table configuration/capacity with optional `expectedVersion` (`200` / `409`) |
| `DELETE /api/v1/tables/:tableId` | AAL2 + `seating.manage` + CSRF | Soft-archive table & unassign seated guests atomically (`200`) |
| `GET /api/v1/tables/:tableId/catering` | AAL2 member | Table-level meal quantities & role-scoped dietary summary (`200`) |
| `GET /api/v1/seats` | AAL2 member | List active seating assignments |
| `PUT /api/v1/seats/:guestId` | AAL2 + `seating.manage` + CSRF | Assign, atomically transfer, or unassign (`tableId: null`) one guest (`200` / `409`) |
| `POST /api/v1/seats/bulk` | AAL2 + `seating.manage` + CSRF | Atomic multi-guest / household assignment (`200` / `409`) |

---

## 7. Sequence Diagrams

### 7.1 Table Creation

```mermaid
sequenceDiagram
  autonumber
  actor Admin as AAL2 Admin (seating.manage)
  participant UI as SeatingPage / TableDialog
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + RPC)

  Admin->>UI: Submit new table (name, capacity, shape)
  UI->>BFF: POST /api/v1/tables (Cookie + X-CSRF-Token)
  BFF->>BFF: Verify AAL2 session, seating.manage, CSRF & Zod schema
  BFF->>PG: RPC create_seating_table_atomic(...) as authenticated
  PG->>PG: Check seating.manage, <=100 tables, reception event_id
  PG->>PG: INSERT seating_tables + INSERT audit_logs (seating.table_created)
  PG-->>BFF: Created table JSON (version: 1)
  BFF-->>UI: 201 Created (Cache-Control: no-store)
  UI-->>Admin: Render table card & updated capacity stats
```

### 7.2 Guest Assignment

```mermaid
sequenceDiagram
  autonumber
  actor Admin as AAL2 Admin (seating.manage)
  participant UI as SeatingPage
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + Triggers)

  Admin->>UI: Select table for unassigned guest
  UI->>BFF: PUT /api/v1/seats/:guestId { tableId }
  BFF->>PG: RPC assign_guest_seat_atomic(weddingId, guestId, tableId)
  PG->>PG: Advisory lock (wedding, guest) + FOR UPDATE lock on table
  PG->>PG: Trigger verifies active guest, confirmed reception RSVP & occupancy < capacity
  PG->>PG: INSERT seating_assignments + INSERT audit_logs (seating.assigned)
  PG-->>BFF: Action result + updated assignments
  BFF-->>UI: 200 OK
  UI->>BFF: GET /api/v1/seating/plan (revalidate stats & table catering)
  BFF-->>UI: Authoritative SeatingPlan
```

### 7.3 Atomic Guest Transfer

```mermaid
sequenceDiagram
  autonumber
  actor Admin as AAL2 Admin (seating.manage)
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + ACID TX)

  Admin->>BFF: PUT /api/v1/seats/:guestId { tableId: tableB }
  BFF->>PG: RPC assign_guest_seat_atomic(weddingId, guestId, tableB)
  PG->>PG: Lock [tableA, tableB] in ORDER BY id ASC FOR UPDATE
  alt Destination tableB has open capacity
    PG->>PG: UPDATE seating_assignments SET table_id = tableB
    PG->>PG: INSERT audit_logs (seating.transferred)
    PG-->>BFF: 200 OK (guest moved atomically)
  else Destination tableB is full
    PG-->>BFF: SQLSTATE 40001 (full TX rollback; tableA assignment preserved)
    BFF-->>Admin: 409 Conflict (original seat untouched)
  end
```

### 7.4 Concurrent Final-Seat Assignment

```mermaid
sequenceDiagram
  autonumber
  actor Admin1 as Owner (Guest X)
  actor Admin2 as Coordinator (Guest Y)
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (Table FOR UPDATE)

  par Simultaneous requests for last open seat at Table 1 (1/2)
    Admin1->>BFF: PUT /api/v1/seats/guestX { tableId: T1 }
    Admin2->>BFF: PUT /api/v1/seats/guestY { tableId: T1 }
  end
  BFF->>PG: TX1 acquires FOR UPDATE lock on Table 1
  BFF->>PG: TX2 waits on FOR UPDATE lock on Table 1
  PG->>PG: TX1 sees occupancy 1 < 2 -> INSERT guestX -> COMMIT
  PG->>PG: TX2 resumes, sees occupancy 2 >= 2 -> RAISE 40001 -> ROLLBACK
  PG-->>BFF: TX1 succeeds (200), TX2 conflicts (409)
  BFF-->>Admin1: 200 OK (Table 1 now 2/2)
  BFF-->>Admin2: 409 Conflict (no overbooking)
```

### 7.5 RSVP Decline After Seating

```mermaid
sequenceDiagram
  autonumber
  actor Actor as Guest or Admin
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RSVP + Cleanup Trigger)

  Actor->>BFF: Update RSVP status -> declined (or remove plus-one)
  BFF->>PG: Atomic RSVP / guest archive update
  PG->>PG: AFTER trigger cleanup_declined_rsvp / cleanup_archived_guest
  PG->>PG: INSERT audit_logs (seating.auto_unassigned, actor=system)
  PG->>PG: DELETE active seating_assignments row (capacity released)
  PG-->>BFF: COMMIT
  BFF-->>Actor: 200 OK (guest no longer consumes active seat)
```

### 7.6 Table Deletion (Soft-Archival)

```mermaid
sequenceDiagram
  autonumber
  actor Admin as AAL2 Admin (seating.manage)
  participant UI as SeatingPage / ConfirmDialog
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + RPC)

  Admin->>UI: Confirm table deletion
  UI->>BFF: DELETE /api/v1/tables/:tableId?expectedVersion=N
  BFF->>PG: RPC delete_seating_table_atomic(...)
  PG->>PG: Lock table FOR UPDATE + check version
  PG->>PG: Collect seated guest IDs + DELETE seating_assignments
  PG->>PG: UPDATE seating_tables SET archived_at = now()
  PG->>PG: INSERT audit_logs (seating.table_deleted, unassignedGuestIds)
  PG-->>BFF: { tableId, unassignedCount, unassignedGuestIds }
  BFF-->>UI: 200 OK (guests returned to Unassigned; guests/RSVPs/meals intact)
```

### 7.7 Table-Level Catering Retrieval

```mermaid
sequenceDiagram
  autonumber
  actor User as AAL2 Team Member
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (AAL2 RLS)

  User->>BFF: GET /api/v1/tables/:tableId/catering
  BFF->>PG: Request-scoped SELECT tables, assignments, guests, rsvps, meals
  PG-->>BFF: Tenant-scoped rows (RLS enforced)
  BFF->>BFF: computeSeatingPlan(includeDietaryDetails = hasPermission('rsvps.manage'))
  alt Owner / Partner / Planner / Coordinator
    BFF-->>User: 200 OK (meal counts + dietary details + caterer disclaimer, zero contact PII)
  else Read-Only Viewer
    BFF-->>User: 200 OK (meal counts + dietaryCount + dietaryRedacted: true, dietary: [])
  end
```

---

## 8. Local Verification & Future Phase 6D Exports

- **Local verification commands:** `npm run db:reset`, `npm run db:types`, `npm run db:test`, `npm test`, `npm run test:worker`, `npm run test:integration`, `npm run typecheck`, `npm run build`, `npm run verify:prod-bundle`, `npx wrangler deploy --dry-run`.
- **Standalone portfolio demo (`npm run dev`):** Runs entirely in-browser via `mockSeatingService` with zero Docker, Worker, Supabase, or credentials required.
- **Phase 6D export readiness:** `GET /api/v1/seating/summary` and `GET /api/v1/seating/plan` already provide normalized, contact-free table/occupancy/meal/dietary projections ready for Phase 6D CSV/XLSX exports with spreadsheet formula-injection sanitization (`sanitizeSpreadsheetCell`).
