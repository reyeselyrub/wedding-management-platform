# Import, Export & Analytics Architecture (Phase 6D)

This document describes the production-oriented architecture for **Real Guest Imports**, **Secure Purpose-Specific Data Exports**, **Reporting Authorization**, and **Real Dashboard Analytics** in the Alexander & Isabelle wedding management platform.

> **Scope notice:** All examples use strictly fictional names and placeholder domains (`example.test`). No real guest data, credentials, or production secrets are included.

---

## 1. Existing Functionality Inventory

| Surface | Prior State (Through Phase 6C) | Phase 6D Live Architecture |
| :--- | :--- | :--- |
| **Import guests** (`/dashboard/guests/import`) | Client-side CSV/XLSX parser (`importLogic.ts`), 4-step wizard (`Upload -> Map -> Review -> Done`), gated behind `RequirePhaseReady` in API mode | Live AAL2 + `guests.manage` server-side preview (`POST /api/v1/guests/import/preview`), atomic idempotent commit (`POST /api/v1/guests/import/commit`), server CSV template (`GET /api/v1/guests/import/template`), and persisted import history (`GET /api/v1/guests/imports`). Standalone demo mode preserved untouched. |
| **Export data** (`/dashboard/exports`) | 7 client-side CSV/XLSX datasets + combined workbook, gated behind `RequirePhaseReady` in API mode | Live role-filtered 16-report catalog (`GET /api/v1/exports/catalog`) and server-authorized, formula-neutralized, audited report downloads (`GET /api/v1/exports/:reportKey?format=csv|json`), plus client-side XLSX generation from server-authorized JSON rows. |
| **Dashboard Overview** (`/dashboard`) | Live Phase 5 RSVP stats, tasks, recent responses, and audit timeline | Upgraded to unified `getEnrichedDashboardOverview` reusing Phase 4B, 5, 6A, 6B, and 6C calculators + additive **Planning progress** bars (`Invitations prepared`, `Meal selections`, `Seating assigned`, `Table capacity used`) and permission-filtered `GET /api/v1/dashboard/activity`. |

---

## 2. Supported Import Formats & Processing Limits

| Format | Parsing Boundary | Validation & Limits |
| :--- | :--- | :--- |
| **CSV (`.csv`)** | Parsed natively in browser (for column mapping) AND via `parseCsvBounded` on Worker (`worker/services/spreadsheetSafety.ts`) | Extension + structure validation (never trusting browser MIME type alone), UTF-8 BOM stripped, RFC 4180 quotes/CRLF, max file `2 MB`, max `1,000` rows, max `30` columns, max `1,000` chars/cell, NUL byte & unclosed-quote rejection, duplicate header rejection. |
| **XLSX (`.xlsx`)** | Lazily parsed in browser via `read-excel-file` (zero main-bundle impact, read-only XML parser, no macro/formula execution); mapped rows are sent as untrusted JSON to the Worker and fully revalidated on both Worker and PostgreSQL | Same `2 MB` / `1,000` row / field-length / formula-prefix limits enforced server-side. Legacy `.xls`, macro-enabled `.xlsm`, and arbitrary `.zip` files are rejected. |

---

## 3. Spreadsheet Parsing Safety & Formula Defense

- **Untrusted Input Assumption:** Every uploaded file and cell is treated as untrusted. Neither formulas nor macros nor external references are ever executed or fetched.
- **Import Validation Rules:**
  - Rejects ASCII control characters (`\u0000-\u0008`, `\u000B`, `\u000C`, `\u000E-\u001F`, `\u007F`).
  - Rejects formula-leading characters (`=`, `+`, `-`, `@`, control chars, Unicode equivalents `＝`, `＋`, `－`, `＠`, `−`) in identity fields (`firstName`, `lastName`, `householdName`, `email`, `tags`, `notes`).
  - Preserves legitimate multilingual Unicode names (`Léonie`, `O'Connor`, accents) and international telephone prefixes (`+33 6 12 34 56 78`, leading zeros `0039...`) as text while rejecting formula-like phone strings (`+CMD|...`, `=1+1`).
- **Export Formula-Injection Protection:**
  - Server-side `sanitizeSpreadsheetCell` (`worker/services/spreadsheetSafety.ts`) and client-side `sanitizeSpreadsheetCell` (`src/utils/csv.ts`) prefix `'` before any cell whose raw or leading-whitespace/control/bidi-stripped text starts with a formula trigger (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, or Unicode equivalents), without mutating authoritative PostgreSQL records.
  - CSV exports include a UTF-8 BOM (`0xEF 0xBB 0xBF`) and RFC 4180 quoting (`[",;\t\r\n]`).
  - XLSX exports write every untrusted text cell explicitly with `type: String` AND pass it through `sanitizeSpreadsheetCell`.

---

## 4. Import Template, Column Mapping & Normalization

Official downloadable template (`GET /api/v1/guests/import/template`):

```csv
Household,First name,Last name,Email,Phone,Child,Plus one,Tags,Notes
```

| Column | Required | Limits & Normalization |
| :--- | :---: | :--- |
| `Household` | Yes | Trimmed, `1..120` chars. Matched case-insensitively (`lower(btrim(name))`) within the active wedding; creates a new household if unmatched. |
| `First name` | Yes | Trimmed, `1..80` chars. Original valid casing & Unicode preserved. |
| `Last name` | Yes | Trimmed, `1..80` chars. Original valid casing & Unicode preserved. |
| `Email` | No | Trimmed, RFC-safe regex validated; shared household emails are permitted. |
| `Phone` | No | Kept strictly as text (`<= 40` chars, `^[+\d][\d\s().-]{5,39}$`). |
| `Child` | No | `child`/`kid`/`yes`/`y`/`true`/`1` -> `'child'`, otherwise `'adult'`. |
| `Plus one` | No | `yes`/`y`/`true`/`1`/`x`/`allowed` -> `true`, otherwise `false`. |
| `Tags` | No | Split on `,` or `;`, trimmed, deduplicated (`<= 12` tags, `<= 40` chars each). |
| `Notes` | No | Trimmed, `<= 500` chars. |

Guest spreadsheets can **never** create authentication accounts, assign administrative roles, generate invitation tokens, or trigger outbound emails.

---

## 5. Import Preview, Duplicate Detection & Household Resolution

### Preview Architecture (`POST /api/v1/guests/import/preview`)
- Executes via caller's AAL2 RLS client (`guests.manage`).
- Queries live `public.households` and active `public.guests` for the active wedding without mutating any guest, household, or invitation records.
- Persists ONLY a 30-minute bounded record in private `app_security.guest_import_previews` containing SHA-256 `payload_hash`, wedding `snapshot_fingerprint`, and row counts (zero raw spreadsheet rows or contact PII). Expired previews for the wedding are automatically purged.

### Duplicate Classification
1. `same_household_duplicate` (`conflict`): Same normalized `(firstName, lastName)` already exists in the **same** household (blocked in PostgreSQL unless explicitly confirmed via `allowSameNameDuplicates`).
2. `existing_guest_name` (`warning`): Matches an existing active guest in a **different** household (admin may uncheck skip to import a legitimate same-name guest).
3. `within_file_name` (`warning` / `conflict`): Repeated normalized full name inside the uploaded file.
4. `shared_email` (`info` inside same household, `warning` across different households): Explicitly supports shared family email addresses without falsely treating email as a globally unique person identifier.

### Household Resolution
- Matching an existing household by explicit `householdId` (validated strictly within `p_wedding_id` — cross-wedding UUIDs fail with `42501` and roll back the entire transaction) or case-insensitive `householdName` reuses that household, preserves its existing primary guest, recalculates `seats_allocated` safely (`1..20`), and merges tags.
- Unmatched household names create a new household with `is_primary = true` on its first imported member and auto-generated salutation.

---

## 6. Transactional Execution, Idempotency, Concurrency & History

- **Transaction Strategy:** `public.execute_guest_import_atomic` executes all approved rows (bounded `1..1000`) inside a **single PostgreSQL transaction** under `pg_advisory_xact_lock(hashtextextended('guest_import:' || p_wedding_id::text, 0))`. Any validation, cross-wedding reference, formula, or seat-cap error rolls back **100%** of the batch (zero partial/orphaned households or guests).
- **Idempotency:** Callers send `Idempotency-Key` (header or body). The unique partial index `import_jobs_wedding_idempotency_uidx` on `(wedding_id, job_kind, idempotency_key)` guarantees:
  - Same key + same SHA-256 `payload_hash` -> returns original result with `idempotentReplay: true` and `0` duplicate rows.
  - Same key + different `payload_hash` -> `409 CONFLICT` (`SQLSTATE 40001`).
- **Stale Preview Fencing:** Comparing `snapshot_fingerprint` against live `app_security.wedding_guest_snapshot_fingerprint(p_wedding_id)` rejects commits (`409 CONFLICT`) whenever guests or households changed after preview, or if a preview expired (`> 30 min`) or was already consumed.
- **History & Retention:** Non-sensitive run metadata (`file_name`, counts, `idempotency_key`, `payload_hash`, `request_id`, `created_by`, timestamps) is appended to `public.import_jobs` (immutable: direct `UPDATE`/`DELETE` denied by RLS) and audited in `public.audit_logs` (`guest.imported`, zero emails/phones/raw rows).

---

## 7. Export Inventory, Field Allowlists & Authorization Matrix

Every export enforces **AAL2 MFA** + **`data.export`** + **source-module permission** at BOTH the Worker BFF and PostgreSQL (`record_data_export_audit` + RLS):

| Report Key | Required Permissions | Workbook? | Exact Field Allowlist |
| :--- | :--- | :---: | :--- |
| `guests` | `data.export` + `guests.manage` | Yes | `Name, Household, Email, Phone, Age group, Plus-one of, RSVP, Meal, Dietary, Table, Notes` |
| `attending` | `data.export` + `rsvps.manage` | Yes | `Name, Household, Age group, Plus-one of, RSVP, Meal, Dietary, Table` *(adds `Email, Phone, Notes` only if caller also holds `guests.manage`)* |
| `pending` | `data.export` + `guests.manage` | Yes | `Name, Household, Email, Phone, Invitation status` |
| `households` | `data.export` + `guests.manage` | Yes | `Household, Salutation, Active guests, Seats allocated, Plus-one allowed, Tags` |
| `invitations` | `data.export` + `guests.manage` | Yes | `Household, Primary guest, Guests, Status, Sent at, Opened at, Expires at` *(ZERO raw tokens/links)* |
| `rsvps` | `data.export` + `rsvps.manage` | Yes | `Household, Attending, Declined, Plus-one, Revision, Submitted at, Updated at` |
| `plus_ones` | `data.export` + `rsvps.manage` | Yes | `Household, Plus-one allowed, Confirmed plus-one, Meal, Dietary, Table` |
| `meals` | `data.export` + `rsvps.manage` | Yes | `Menu option, Category, Status, Count` |
| `dietary` | `data.export` + `rsvps.manage` | Yes | `Guest, Household, Restriction, Meal, Table` |
| `seating` | `data.export` + `seating.manage` | Yes | `Table, Capacity, Seat, Guest, Household, Meal, Dietary` |
| `tables` | `data.export` + `seating.manage` | Yes | `Table, Shape, Capacity, Occupied, Remaining, Status` |
| `table_catering` | `data.export` + `seating.manage` + `rsvps.manage` | Yes | `Table, Occupied, Meal breakdown, Missing meals, Dietary notes` |
| `songs` | `data.export` + `rsvps.manage` | Yes | `Title, Artist, Votes, Approved votes, Requested by` |
| `dj_playlist` | `data.export` + `rsvps.manage` | Yes | `Title, Artist, Approved votes` *(ZERO guest PII)* |
| `messages` | `data.export` + `guests.manage` | **No** | `Author, Message, Read status, Submitted at` *(strictly Owner/Partner/Planner only)* |
| `summary` | `data.export` | Yes | `Section, Metric, Value` *(message rows omitted unless `guests.manage`)* |

- **Download Privacy & Residual Risk:** All export responses send `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and sanitized ASCII `Content-Disposition` filenames. Export rows are bounded (`MAX_EXPORT_ROWS = 5000`; exceeding returns a controlled `400 VALIDATION` error instead of silent truncation) and represent a `bounded_read` of live wedding state. **Residual risk:** once an authorized user downloads a file locally, the platform cannot remotely revoke that copy.

---

## 8. Dashboard Analytics Formulas, Timezone & Query Efficiency

`GET /api/v1/dashboard/overview` executes bounded parallel RLS queries and delegates calculations to existing authoritative pure functions (`buildHouseholdRsvpMap`, `computeCateringSummary`, `computeSeatingPlan`, `computeSongsSummary`, `computeMessagesSummary`):

- **Response rate:** `householdsResponded / householdsInvited` (`0` when `householdsInvited = 0`).
- **Acceptance rate:** `invitedAttending / (invitedAttending + declinedInvited)` (`0` when denominator is `0`).
- **Meals selected %:** `round((attendingWithMeal / confirmedAttendees) * 100)` (`0` when `0`).
- **Seating assigned %:** `round((seatedAttendees / confirmedAttendees) * 100)` (`0` when `0`).
- **Invitations prepared %:** `round((activeGeneratedInvitations / eligibleHouseholds) * 100)` (`0` when `0`).
- **Timezone:** All timestamps are server-generated UTC ISO strings; deadline display formatting uses `weddings.time_zone` (never the browser clock).
- **Privacy:** Private message bodies and detailed dietary notes are NEVER returned in overview analytics; `messageCount` / `unreadMessageCount` return `null` when caller lacks `guests.manage`. `GET /api/v1/dashboard/activity` filters out `auth.*`/`mfa.*`/`session.*` internals and hides `message.*` and `data.exported` from unauthorized roles.

---

## 9. Mermaid Sequence Diagrams

### 9.1 Guest Import Preview
```mermaid
sequenceDiagram
  participant Admin as Admin Browser (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + RPC)
  Admin->>Worker: POST /api/v1/guests/import/preview (rows/csv + CSRF)
  Worker->>Worker: Verify AAL2 + guests.manage + CSRF + Zod + formula check
  Worker->>PG: SELECT active households & guests (request-scoped RLS)
  PG-->>Worker: Wedding A households & guests
  Worker->>Worker: Validate rows, classify duplicates & household matches, SHA-256 hash
  Worker->>PG: RPC create_guest_import_preview_record(hash, counts)
  PG-->>Worker: { previewId, expiresAt (30m), snapshotFingerprint }
  Worker-->>Admin: 200 OK Preview (zero guests/households/invitations created)
```

### 9.2 Transactional Guest Import
```mermaid
sequenceDiagram
  participant Admin as Admin Browser (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (Single Transaction)
  Admin->>Worker: POST /api/v1/guests/import/commit (Idempotency-Key + previewId + rows + CSRF)
  Worker->>Worker: Revalidate all rows & formula rules, compute SHA-256 hash
  Worker->>PG: RPC execute_guest_import_atomic(...)
  PG->>PG: pg_advisory_xact_lock(wedding) + verify AAL2/guests.manage
  PG->>PG: Verify previewId freshness + snapshot_fingerprint
  PG->>PG: Upsert/reuse wedding households + insert guests (rollback all on any error)
  PG->>PG: Mark preview consumed + insert import_jobs + audit_logs (no PII)
  PG-->>Worker: { importId, guestsCreated, householdsCreated, householdsReused }
  Worker-->>Admin: 201 Created authoritative result
```

### 9.3 Import Retry & Idempotency
```mermaid
sequenceDiagram
  participant Admin as Admin Browser (Retry / Double-Click)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (import_jobs)
  Admin->>Worker: POST /api/v1/guests/import/commit (same Idempotency-Key + same rows)
  Worker->>PG: RPC execute_guest_import_atomic(...)
  PG->>PG: Acquire wedding advisory lock + lookup (wedding_id, idempotency_key)
  alt Matching payload_hash
    PG-->>Worker: Original result + idempotentReplay: true (zero duplicates)
    Worker-->>Admin: 200 OK idempotentReplay
  else Different payload_hash
    PG-->>Worker: SQLSTATE 40001 conflict
    Worker-->>Admin: 409 CONFLICT
  end
```

### 9.4 Authorized Report Generation
```mermaid
sequenceDiagram
  participant Admin as Admin Browser (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + Audit RPC)
  Admin->>Worker: GET /api/v1/exports/dietary?format=csv
  Worker->>Worker: Verify AAL2 + data.export + rsvps.manage + filter allowlist
  Worker->>PG: Request-scoped RLS queries (Phase 6A computeCateringSummary)
  PG-->>Worker: Wedding A confirmed dietary records
  Worker->>Worker: Enforce MAX_EXPORT_ROWS + neutralize formulas + UTF-8 BOM CSV
  Worker->>PG: RPC record_data_export_audit('dietary', 'csv', rowCount)
  PG-->>Worker: Audit recorded in import_jobs & audit_logs
  Worker-->>Admin: 200 OK CSV (Cache-Control: no-store, safe Content-Disposition)
```

### 9.5 Sensitive Report Authorization Rejection
```mermaid
sequenceDiagram
  participant Coord as Coordinator Browser (AAL2, no guests.manage)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL RLS
  Coord->>Worker: GET /api/v1/exports/messages?format=csv
  Worker->>Worker: Check data.export (pass) + guests.manage (FAIL)
  Worker-->>Coord: 403 FORBIDDEN (Missing required permission: guests.manage)
  Note over PG: Even direct SQL SELECT on guest_messages or RPC record_data_export_audit('messages') denies Coordinator via RLS & 42501
```

### 9.6 Dashboard Analytics Retrieval
```mermaid
sequenceDiagram
  participant Admin as Admin Browser (AAL2)
  participant Worker as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS)
  Admin->>Worker: GET /api/v1/dashboard/overview
  Worker->>PG: Bounded parallel RLS queries (households, guests, invs, rsvps, meals, seats, songs, messages*, audit)
  Note over Worker,PG: *guest_messages queried ONLY when caller holds guests.manage
  Worker->>Worker: Reuse Phase 5/6A/6B/6C calculators + zero-denominator guards + activity filtering
  Worker-->>Admin: 200 OK { stats, recentResponses, tasks, activity, analytics } (Cache-Control: no-store)
```

---

## 10. Local Development, Testing & Phase 7 Handoff

- **Standalone credential-free portfolio demo:** `npm run dev` (no Docker, Supabase, Worker, or credentials required).
- **Automated verification:** `npm run typecheck`, `npm run build`, `npm run verify:prod-bundle`, `npm test`, `npm run test:worker`, `npm run db:reset`, `npm run db:test`, `npm run test:integration`.
- **Known Limitations & Phase 7 Scope:** Exports represent a bounded read (`<= 5,000` rows) rather than a long-lived `SERIALIZABLE` snapshot; historical time-series snapshots are not manufactured; transactional email reminders/communications (`/dashboard/communications`) and hosted Resend integration remain scheduled for **Phase 7**.
