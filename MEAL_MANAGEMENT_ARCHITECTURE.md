# Meal Management Architecture — Menu Configuration, Dietary Privacy & Catering Quantities

> **Scope:** Phase 6A connects menu option management, guest meal selection overrides, guest-reported dietary requirements, historical selection preservation, and server-derived catering calculations to PostgreSQL, Supabase RLS, the Cloudflare Worker BFF, and the existing React `MealsPage` without duplicating the Phase 5 RSVP model or redesigning the approved UI.
>
> **Phase Boundaries:** Seating arrangements belong to Phase 6B; song requests and guest messages belong to Phase 6C; cross-dashboard CSV/XLSX catering exports and full analytics belong to Phase 6D; production email delivery (Resend) belongs to Phase 7.

---

## 1. Menu Domain Model & Single Source of Truth

The platform models a **single-course main-entree menu per wedding** (`public.meal_options`) paired 1:1 with each attending guest RSVP (`public.meal_selections`), matching the approved `MealsPage`, `MenuOptionsCard`, `GuestMealDialog`, and `RsvpFlow` interfaces:

- **Menu Option (`public.meal_options`):**
  - Scoped strictly by `wedding_id` (`UNIQUE (wedding_id, id)` and case-insensitive `UNIQUE (wedding_id, lower(btrim(label)))`).
  - Supported categories: `chicken`, `beef`, `fish`, `vegetarian`, `vegan`, `kids`, `other`.
  - `children_only` boolean restricts adult and plus-one guests from selecting children's options (enforced in `enforce_meal_selection_integrity()`, `maintain_meal_option_lifecycle()`, `guest_submit_rsvp_atomic`, and `admin_update_guest_response_atomic`).
  - `active` + `archived_at`: `active = false` hides an option from new RSVPs while preserving all historical guest selections and catering counts.
  - `sort_order` controls display order in both the dashboard and guest RSVP dropdowns.
  - `version` (additive in Migration 010) provides optimistic concurrency control against simultaneous administrative edits.
- **Guest Meal Selection (`public.meal_selections`):**
  - Strictly derived from and coupled 1:1 to `public.rsvps` (`UNIQUE (wedding_id, rsvp_id)`, `ON DELETE CASCADE` from `rsvps`, `ON DELETE RESTRICT` from `meal_options`).
  - There is **no second conflicting copy** of guest meal selections: both guest RSVP submissions (`PUT /api/v1/guest/rsvp`) and administrative overrides (`PATCH /api/v1/guests/:guestId/response`) write to the exact same `public.rsvps` + `public.meal_selections` rows.

---

## 2. Menu Lifecycle: Editing, Archiving (Deactivating) vs. Permanent Deletion

| Operation | Database Behavior | Historical Selection & Catering Impact |
|---|---|---|
| **Rename / Edit Description / Edit Category** | Updates `public.meal_options` in place, bumps `version`, logs `meal.updated`. Blocks `children_only = true` if any active attending adult currently holds the option (`23514`). | Existing `meal_selections` remain attached by UUID (`meal_option_id`). Guests and catering summaries immediately show the updated label without losing selections. |
| **Deactivate / Archive (`active = false`)** | Sets `active = false`, records `archived_at = now()`, bumps `version`, logs `meal.deactivated`. | Hidden from new guest RSVPs and other guests; guests who already chose it keep their selection and can retain or change it when editing. Remains visible in `byOption` and `GuestSelections` with a `"Hidden from guests"` badge so administrators can identify affected guests. |
| **Reactivate (`active = true`)** | Sets `active = true`, clears `archived_at = NULL`, bumps `version`, logs `meal.reactivated`. | Immediately offered again to eligible guests. |
| **Permanent Deletion (`DELETE /api/v1/meal-options/:id`)** | Executed via `delete_meal_option_atomic`: succeeds directly when `0` selections reference it. If `> 0` selections reference it without an explicit `reassignTo` query parameter, fails safely with `409 CONFLICT` (`40001`). With explicit `reassignTo=<activeOptionId>` or `reassignTo=none`, atomically reassigns (verifying active + non-`children_only` conflict) or clears selections, bumps affected `rsvps.revision` (`updated_by_actor = 'team'`), logs per-household `rsvp.admin_updated` + wedding `meal.deleted`, and deletes the option. | Never silently drops or cascade-deletes historical RSVP records. |

---

## 3. RSVP Integration, Guest Categories, Event Eligibility & Plus-Ones

- **Guest RSVP Retrieval (`GET /api/v1/guest/rsvp`, `GET /api/v1/guest/session`):** `app_security.build_guest_authorized_payload` loads every active `meal_options` row for the guest's wedding **plus** any deactivated option already chosen by a member of that household, so returning guests never lose an existing selection when reopening `/rsvp`.
- **Guest RSVP Submission (`PUT /api/v1/guest/rsvp`):** `guest_submit_rsvp_atomic` validates every `mealOptionId` server-side against `public.meal_options` in the guest's `wedding_id`, rejecting deactivated newly-chosen options, cross-wedding meal IDs, and `children_only` options for adults or plus-ones, while respecting `event_invitations` scoping and Phase 5 idempotency + `expectedRevision` checks.
- **Plus-One Meal Handling:** Authorized plus-ones (`public.guests.plus_one_of IS NOT NULL`) are modeled as guest records with `age_group = 'adult'`. Their confirmed attendance and meal selection are stored in `public.rsvps` + `public.meal_selections`, counted once in `confirmedAttendees` and `confirmedPlusOnes` (never double-counted), and automatically cleaned up when a plus-one is removed or declined (`cleanup_declined_rsvp()`).

---

## 4. Dietary Information Privacy & Allergy Limitations

- **Collection & Preservation:** Guest-reported dietary restrictions and allergies are persisted verbatim in `public.rsvps.dietary_restrictions` / `public.meal_selections.dietary_notes` (plus guest-level `public.guests.dietary_notes`) without inferring medical conditions, diagnoses, or religious affiliation.
- **Strict Access & Non-Leakage:**
  - Accessible ONLY to authenticated AAL2 wedding team members via RLS (`rsvps_select`, `guests_select`, `meal_selections_select`) and to the household's own isolated guest session.
  - NEVER exposed in public wedding payloads (`get_public_wedding_site`), unrelated guest responses, URLs, browser `localStorage`, Worker logs, or `public.audit_logs`.
  - Catering summaries (`GET /api/v1/meals/summary`) return only operational catering fields (`guestId`, `guestName`, `householdName`, `restriction`, `mealLabel`, `tableName`) — **zero** guest emails, phones, or auth data.
- **Allergen Safety Boundary:** Menu labels (e.g., `"Vegetarian"`, `"Vegan"`) are descriptive categories for catering counts only. The platform never claims a dish is medically allergen-free; `MealsPage` explicitly instructs couples to confirm ingredients, allergens, and kitchen cross-contact controls directly with their caterer.

---

## 5. Catering Calculation Formulas & Missing Selections

All catering statistics are computed server-side in `worker/services/mealService.ts` (`computeCateringSummary`) from live PostgreSQL rows (`Cache-Control: no-store`):

1. **Active Guest Scope:** Only `public.guests` rows with `archived_at IS NULL`.
2. **Per-Guest Deduplication:** Multi-event RSVP rows are deduplicated per `guest_id` (preferring `attending`, then latest `updated_at`) so no guest or plus-one is ever double-counted.
3. **Confirmed Attendees (`confirmedAttendees`):** Count of unique active guests (invited members + confirmed plus-ones) with RSVP status `attending`. Declined (`declinedGuests`) and unresponded (`pendingGuests`) guests are strictly excluded from confirmed catering counts.
4. **Per-Option & Per-Category Totals (`byOption`, `totals`):** Count of `confirmedAttendees` whose `meal_selections.meal_option_id` matches each option/category. `byOption` retains inactive options whenever `count > 0` (`active || count > 0`) so historical selections remain counted and visible.
5. **Archived Selections (`archivedSelectionsCount`):** Count of `confirmedAttendees` whose selected meal has `active = false`.
6. **Missing Selections (`missingSelections`):** `confirmedAttendees - attendingWithMeal` (attending guests—members or plus-ones—with no `meal_selections` row; declined and pending guests are never flagged as missing meals).
7. **Dietary Reporting (`dietary`):** Each attending guest with a non-empty `rsvp.dietary_restrictions ?? guest.dietary_notes` appears once (`dietary.length` counts unique attending guests reporting dietary requirements, distinct from individual restrictions listed inside their note).

---

## 6. Permissions, RLS, Concurrency & Audit Logging

- **Role Matrix (AAL2 Mandatory for All Roles):**
  - `owner`, `partner`, `planner`: `website.edit` + `rsvps.manage` — full menu configuration, reordering, archiving, safe deletion/reassignment, and guest meal overrides.
  - `coordinator`: `rsvps.manage` only — may view menu/catering summaries and update individual guest meals (`PATCH /api/v1/guests/:id/response`), but is denied menu CRUD (`403 FORBIDDEN`).
  - `viewer`: read-only AAL2 access to menu options and catering summaries; denied all menu and guest meal writes (`403 FORBIDDEN`).
- **Database Security:** `create_meal_option_atomic`, `update_meal_option_atomic`, and `reorder_meal_options_atomic` use `SECURITY INVOKER` + `SET search_path = ''` (strictly under caller RLS). `delete_meal_option_atomic` uses `SECURITY DEFINER` + `SET search_path = ''` with explicit `website.edit` (+ `rsvps.manage` when modifying guest selections) checks and is revoked from `PUBLIC`, `anon`, `bff_session_manager`, and `guest_access_manager`.
- **Concurrency:**
  - Two admins editing the same option -> `FOR UPDATE` + `expectedVersion` fencing returns `409 CONFLICT` (`40001`).
  - Concurrent reorder during add/delete -> deterministic `ORDER BY id ASC FOR UPDATE` + exact ID set check returns `409 CONFLICT` (`40001`).
  - Guest selecting an option concurrently with admin archival -> `meal_options` / `meal_selections` triggers & `guest_submit_rsvp_atomic` reject deactivated new selections cleanly (`400 VALIDATION`).
  - Guest editing RSVP concurrently with admin meal edit -> Phase 5 `households FOR UPDATE` + `expectedRevision` returns `409 CONFLICT` (`40001`).
- **Audit Events:** `meal.created`, `meal.updated`, `meal.deactivated`, `meal.reactivated`, `meal.reordered`, `meal.deleted`, and `rsvp.admin_updated` — strictly non-sensitive metadata + `requestId`.

---

## 7. Sequence Diagrams

### 7.1 Menu Configuration (Create / Edit / Reorder)

```mermaid
sequenceDiagram
  autonumber
  actor Admin as Owner / Partner / Planner (AAL2)
  participant UI as MealsPage / MenuOptionsCard
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (authenticated RLS)

  Admin->>UI: Add or edit menu option
  UI->>Worker: POST /api/v1/meal-options or PATCH /api/v1/meal-options/:id (Admin cookie + X-CSRF-Token + expectedVersion)
  Worker->>Worker: Verify AAL2 session, CSRF, website.edit & Zod schema
  Worker->>DB: create_meal_option_atomic / update_meal_option_atomic (SECURITY INVOKER)
  DB->>DB: RLS check + FOR UPDATE lock + version check + children_only adult guard
  DB->>DB: Commit meal_options + append meal.created / meal.updated to audit_logs
  DB-->>Worker: Persisted MealOption (updated version)
  Worker-->>UI: 201 Created / 200 OK (Cache-Control: no-store)
  UI->>UI: Reload MealsPage + refresh WeddingContext
```

### 7.2 Guest RSVP Meal Selection

```mermaid
sequenceDiagram
  autonumber
  actor Guest
  participant UI as RsvpFlow
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (guest_access_manager)

  Guest->>UI: Open /rsvp & select meals + dietary notes
  UI->>Worker: GET /api/v1/guest/rsvp (HttpOnly guest cookie)
  Worker->>DB: guest_session_validate -> build_guest_authorized_payload
  DB-->>Worker: Active wedding meal_options + any previously selected option
  Worker-->>UI: 200 OK (Cache-Control: no-store)
  Guest->>UI: Confirm & submit RSVP
  UI->>Worker: PUT /api/v1/guest/rsvp (Guest cookie + X-Guest-CSRF-Token + Idempotency-Key)
  Worker->>DB: guest_submit_rsvp_atomic
  DB->>DB: Lock household + validate active / wedding / children_only meals
  DB->>DB: Atomic upsert rsvps + meal_selections + non-sensitive audit_logs
  DB-->>Worker: Committed RSVP
  Worker-->>UI: 200 OK
```

### 7.3 Administrative Meal Modification

```mermaid
sequenceDiagram
  autonumber
  actor Admin as Owner / Planner / Coordinator (AAL2)
  participant UI as MealsPage / GuestMealDialog
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (authenticated RLS)

  Admin->>UI: Select attending guest -> change meal or dietary note
  UI->>Worker: PATCH /api/v1/guests/:guestId/response (Admin cookie + X-CSRF-Token)
  Worker->>Worker: Verify AAL2, CSRF & rsvps.manage
  Worker->>DB: admin_update_guest_response_atomic
  DB->>DB: Lock guest + household + verify active/current meal & children_only
  DB->>DB: Update rsvps (updated_by_actor='team', revision+1) + upsert/delete meal_selections + audit rsvp.admin_updated
  DB-->>Worker: Updated GuestRow
  Worker-->>UI: 200 OK
  UI->>UI: Reload catering summary & guest selections
```

### 7.4 Menu Archival with Existing Selections

```mermaid
sequenceDiagram
  autonumber
  actor Admin as Owner / Partner / Planner (AAL2)
  participant UI as MenuOptionsCard & MealsPage
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL

  Admin->>UI: Click "Deactivate" on a selected option
  UI->>Worker: PATCH /api/v1/meal-options/:id ({ active: false, expectedVersion })
  Worker->>DB: update_meal_option_atomic
  DB->>DB: Set active=false, archived_at=now(), version+1 (meal_selections untouched!)
  DB->>DB: Append meal.deactivated to audit_logs
  DB-->>Worker: Updated option (active=false, archivedAt)
  Worker-->>UI: 200 OK
  UI->>Worker: GET /api/v1/meals/summary
  Worker-->>UI: Historical selection count preserved + "Hidden from guests" indicator
```

### 7.5 Catering Statistics Retrieval

```mermaid
sequenceDiagram
  autonumber
  actor Team as Authorized Team Member (AAL2)
  participant UI as MealsPage
  participant Worker as Cloudflare Worker BFF
  participant DB as PostgreSQL (authenticated RLS)

  Team->>UI: Open /dashboard/meals
  UI->>Worker: Parallel GET /api/v1/meals/summary, GET /api/v1/meal-options, GET /api/v1/guests
  Worker->>DB: RLS-scoped queries on meal_options, guests, households, rsvps, meal_selections, seating
  DB-->>Worker: Tenant-scoped rows
  Worker->>Worker: computeCateringSummary() (deduplicated per guest, active attending only)
  Worker-->>UI: 200 OK (Cache-Control: no-store) + totals, byOption, dietary, missingSelections
```

---

## 8. Local Development & Testing Commands (Windows PowerShell)

```powershell
# Start local Supabase & apply Migration 010
npm run db:start
npm run db:reset
npm run db:types

# Generate local .dev.vars & .env.development.local
npm run auth:setup-local

# Run full verification suite
npm run typecheck
npm test
npm run db:test
npm run test:worker
npm run test:integration
npm run build
npm run verify:prod-bundle
npx wrangler deploy --dry-run --outdir .wrangler/dry-run

# Standalone credential-free portfolio demo (zero backend required)
npm run dev
```

---

## 9. Known Limitations & Future Phases

- **Single-Course Entree Menu:** Matches the approved UI (`MealsPage`, `RsvpFlow`); multi-course menus (appetizer/entree/dessert) are intentionally deferred unless required by future product design.
- **Phase 6B (Seating):** `tableName` inside the Dietary restrictions table automatically hydrates from `public.seating_assignments` + `public.seating_tables` as soon as Phase 6B connects real seating management.
- **Phase 6D (Catering Exports):** `GET /api/v1/meals/summary` already produces structured, contact-free catering payloads ready for CSV (formula-injection protected) and XLSX (text-typed cells) exports in Phase 6D.
