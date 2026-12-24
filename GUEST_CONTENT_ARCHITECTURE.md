# Guest Content Architecture — Song Requests & Private Guest Messages (Phase 6C)

This document describes the real multi-tenant song request management and private guest message architecture built on top of the existing Phase 5 transactional RSVP system.

---

## 1. Existing Functionality Inventory & Scope

- **Guest RSVP input (`src/rsvp/RsvpFlow.tsx`):** Guests optionally submit one household song suggestion (`title`, `artist`) and one personal message (`body`) during the existing RSVP flow (`PUT /api/v1/guest/rsvp`). Submitting empty/cleared fields deletes that household's song or message record cleanly; declining attendance preserves personal notes left with a declined reply.
- **Songs dashboard (`src/dashboard/pages/SongsPage.tsx`):** Displays grouped song requests sorted by vote count (`Votes`, `Requested by`, `Latest request`), search across title/artist/guest, filter chips (`All active`, `Approved playlist`, `Suggestions`, `Declined`, `Archived`), moderation controls (`Approve`, `Decline`, `Archive`, `Restore`, `Delete`), and formula-injection-safe CSV export (`Export CSV` / `Export DJ playlist`).
- **Messages dashboard (`src/dashboard/pages/MessagesPage.tsx`):** Displays private notes in an editorial masonry letter wall with search, newest/oldest sort, filter chips (`All active`, `Unread`, `Read`, `Archived`), shared team read/unread toggle, recoverable archival, and permanent deletion behind confirmation.
- **Explicit non-goals (Phase 6C):** No Spotify/Apple Music/YouTube Music integration, no streaming/audio download changes, no public guestbook wall, and no chat/notification system.

---

## 2. Database Schema, RLS & Lifecycle Rules (Migration 012)

Migration `supabase/migrations/20261128000012_phase6c_songs_and_messages.sql` extends `public.song_requests` and `public.guest_messages` without adding extra `public` tables or weakening Phase 2B direct-DML deny policies:

- **`public.song_requests` additive columns:** `moderation_status` (`pending` | `approved` | `rejected`), `moderated_at`, `moderated_by`, `archived_at`, `version` (`>= 1`).
- **`public.guest_messages` additive columns:** `read_at` (shared team read state), `read_by`, `archived_at`, `version` (`>= 1`).
- **Private message RLS hardening:** `guest_messages_select` is tightened to `app_security.has_permission(wedding_id, 'guests.manage')` (`owner`, `partner`, `planner`). Day-of `coordinator` and read-only `viewer` roles are denied private message access at BOTH the Worker BFF and PostgreSQL RLS layers.
- **Direct DML deny preserved:** `INSERT`/`UPDATE`/`DELETE` RLS policies on `song_requests` and `guest_messages` remain `false` for `authenticated`. Guest writes occur exclusively via Phase 5 `submit_household_rsvp_atomic` (`guest_access_manager`), and admin moderation/state/deletion occur exclusively via four narrowly scoped `SECURITY DEFINER` RPCs (`SET search_path = ''`, explicit AAL2 + RBAC + tenant + `expected_version` checks, granted ONLY to `authenticated` & `service_role`):
  1. `public.moderate_song_request_atomic` (`rsvps.manage`)
  2. `public.delete_song_request_atomic` (`guests.manage`)
  3. `public.update_guest_message_state_atomic` (`guests.manage`)
  4. `public.delete_guest_message_atomic` (`guests.manage`)
- **Guest-edit lifecycle triggers:**
  - `app_security.maintain_song_request_lifecycle()` bumps `version` on every update and resets `moderation_status` to `pending` whenever a guest materially changes `title` or `artist` (requiring renewed couple review while preserving admin archival).
  - `app_security.maintain_guest_message_lifecycle()` bumps `version` on every update and resets `read_at` to `NULL` when a guest edits their note text (marking the updated note unread again while preserving admin archival).

---

## 3. Grouping, Moderation, Read State & Retention

- **Repeated song grouping:** `normalizeSongText()` applies Unicode NFKC normalization, lowercasing, punctuation collapsing, and trimming so repeated submissions from distinct households group accurately (`votes = N`) while preserving every individual database row and keeping distinct remixes/versions separate.
- **Suggestions vs Approved playlist:** Guest suggestions start as `pending` and do **not** appear in `GET /api/v1/songs/playlist` until explicitly `approved`. The DJ playlist returns strictly minimal fields (`title`, `artist`, `votes`) with zero guest emails, phone numbers, dietary notes, or private messages.
- **Shared read state:** `guest_messages.read_at` represents shared team review state across authorized couple/planner members (explicitly labeled in the UI rather than implying per-user individual read receipts).
- **Archival vs permanent deletion:** Archiving (`archived_at`) hides items from active views, counts, and exports while remaining recoverable. Permanent deletion (`DELETE`) removes ONLY the `song_requests` or `guest_messages` row without cascading to `households`, `guests`, `invitations`, or `rsvps`, and records a strictly non-sensitive `audit_logs` entry (`song.deleted` / `message.deleted`) with **zero message body content retained**.

---

## 4. Text Safety, Privacy & Audit Logging

- All song titles, artists, and messages are validated server-side for length bounds and control characters, stored verbatim (preserving multilingual Unicode and emojis), and rendered in React strictly as plain text (`<blockquote>{m.body}</blockquote>` — zero `dangerouslySetInnerHTML`, zero automatic URL/image/music link fetching).
- CSV exports sanitize untrusted spreadsheet cells against formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`).
- Private guest messages are never exposed via `/api/v1/public/weddings/:slug`, unrelated guest sessions, `/api/v1/rsvps` for unauthorized roles, application logs, `audit_logs`, or browser `localStorage` in API mode.
- Routine message read/unread toggles are intentionally **not** logged to `audit_logs` to prevent audit noise, while moderation, archival, restore, and permanent deletion are recorded cleanly.

---

## 5. Administrative Permissions & API Endpoint Inventory

All endpoints enforce authenticated session, mandatory **AAL2 MFA**, `Cache-Control: no-store`, strict Zod schemas, rate limiting, body-size guards, and session-bound CSRF on mutations:

| Method & Path | Permission | Operation |
| --- | --- | --- |
| `GET /api/v1/songs` | AAL2 member | List wedding song requests (`?includeArchived`, `?status`, `?q`) |
| `GET /api/v1/songs/summary` | AAL2 member | Song requests, normalized groups, approved DJ playlist & statistics |
| `GET /api/v1/songs/playlist` | AAL2 member | Approved DJ playlist only (`title`, `artist`, `votes` — zero guest PII) |
| `PATCH /api/v1/songs/:songId` | AAL2 + `rsvps.manage` + CSRF | Approve / decline / reset / archive / restore song (`expectedVersion` -> `409`) |
| `DELETE /api/v1/songs/:songId` | AAL2 + `guests.manage` + CSRF | Permanently delete song request record (`expectedVersion` -> `409`) |
| `GET /api/v1/messages` | AAL2 + `guests.manage` | List private wedding guest messages (`?includeArchived`, `?readState`, `?q`) |
| `GET /api/v1/messages/summary` | AAL2 + `guests.manage` | Private guest messages & active read/unread/archived counts |
| `PATCH /api/v1/messages/:messageId` | AAL2 + `guests.manage` + CSRF | Mark read/unread or archive/restore (`expectedVersion` -> `409`) |
| `DELETE /api/v1/messages/:messageId` | AAL2 + `guests.manage` + CSRF | Permanently delete private message (`expectedVersion` -> `409`, zero text in audit) |

---

## 6. Sequence Diagrams

### 6.1 Guest Song and Message Submission

```mermaid
sequenceDiagram
  autonumber
  actor Guest as Verified Guest Session
  participant UI as RsvpFlow
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (submit_household_rsvp_atomic)

  Guest->>UI: Enter attendance, meal, song request & personal message
  UI->>BFF: PUT /api/v1/guest/rsvp (Guest Cookie + X-Guest-CSRF-Token + Idempotency-Key)
  BFF->>BFF: Validate guest session, CSRF, Zod bounds & control chars
  BFF->>PG: RPC submit_household_rsvp_atomic(...) as guest_access_manager
  PG->>PG: Verify active unrevoked/unexpired invitation, deadline & expectedRevision
  PG->>PG: Atomic UPSERT rsvps + song_requests + guest_messages + non-sensitive audit_logs
  PG-->>BFF: Saved RSVP payload
  BFF-->>UI: 200 OK (Cache-Control: no-store)
```

### 6.2 Guest RSVP Content Modification

```mermaid
sequenceDiagram
  autonumber
  actor Guest as Verified Guest Session
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RSVP + Lifecycle Triggers)

  Guest->>BFF: PUT /api/v1/guest/rsvp (new song title/artist or updated/cleared message)
  BFF->>PG: RPC submit_household_rsvp_atomic(..., expectedRevision)
  alt Song title or artist materially changed
    PG->>PG: Trigger maintain_song_request_lifecycle resets moderation_status = pending & bumps version
  else Song cleared (null)
    PG->>PG: DELETE household song_requests row cleanly
  end
  alt Message text edited
    PG->>PG: Trigger maintain_guest_message_lifecycle resets read_at = NULL & bumps version
  else Message cleared ("")
    PG->>PG: DELETE household guest_messages row cleanly
  end
  PG-->>BFF: Updated authoritative RSVP state
  BFF-->>Guest: 200 OK
```

### 6.3 Administrative Song Moderation

```mermaid
sequenceDiagram
  autonumber
  actor Admin as AAL2 Admin (rsvps.manage)
  participant UI as SongsPage
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (moderate_song_request_atomic)

  Admin->>UI: Click Approve / Decline / Archive on song
  UI->>BFF: PATCH /api/v1/songs/:songId { moderationStatus, expectedVersion }
  BFF->>BFF: Verify AAL2 session, rsvps.manage & session-bound CSRF
  BFF->>PG: RPC moderate_song_request_atomic(...)
  PG->>PG: Lock row FOR UPDATE + check expectedVersion
  alt Version matches
    PG->>PG: UPDATE song_requests + INSERT audit_logs (song.approved/rejected/archived)
    PG-->>BFF: Updated SongRequest (version + 1)
    BFF-->>UI: 200 OK
  else Concurrent edit detected
    PG-->>BFF: SQLSTATE 40001
    BFF-->>UI: 409 Conflict
  end
```

### 6.4 Administrative Message Management

```mermaid
sequenceDiagram
  autonumber
  actor Admin as AAL2 Owner / Partner / Planner (guests.manage)
  participant UI as MessagesPage
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + Message RPCs)

  Admin->>UI: Open /dashboard/messages -> Mark read / Archive / Delete
  UI->>BFF: PATCH or DELETE /api/v1/messages/:messageId
  BFF->>BFF: Verify AAL2, guests.manage & CSRF
  BFF->>PG: RPC update_guest_message_state_atomic / delete_guest_message_atomic
  PG->>PG: Lock row FOR UPDATE + check expectedVersion
  PG->>PG: Apply state change or delete ONLY message row (no guest/RSVP cascade)
  PG->>PG: Log archive/delete to audit_logs WITHOUT message body text
  PG-->>BFF: Authoritative result
  BFF-->>UI: 200 OK (Cache-Control: no-store)
```

### 6.5 Unauthorized Cross-Wedding & Role Access Rejection

```mermaid
sequenceDiagram
  autonumber
  actor Caller as Viewer / Coordinator / Wedding B Owner
  participant BFF as Cloudflare Worker BFF
  participant PG as PostgreSQL (RLS + RPC Guards)

  Caller->>BFF: GET /api/v1/messages or PATCH /api/v1/songs/:weddingASongId
  alt Viewer or Coordinator requesting /api/v1/messages
    BFF-->>Caller: 403 Forbidden (missing guests.manage; RLS also denies SELECT)
  else Wedding B Owner targeting Wedding A songId/messageId
    BFF->>PG: Request-scoped query/RPC bound to principal.weddingId (Wedding B)
    PG-->>BFF: 0 rows / P0002 Not Found
    BFF-->>Caller: 404 Not Found (zero cross-tenant existence disclosure)
  end
```

---

## 7. Local Verification & Future Phase 6D Exports

- **Local verification commands:** `npm run db:reset`, `npm run db:types`, `npm run db:test`, `npm test`, `npm run test:worker`, `npm run test:integration`, `npm run typecheck`, `npm run build`, `npm run verify:prod-bundle`, `npx wrangler deploy --dry-run`.
- **Standalone portfolio demo (`npm run dev`):** Runs fully in-browser via `mockDashboardService` with zero backend services or credentials required.
- **Phase 6D readiness:** `GET /api/v1/songs/playlist`, `GET /api/v1/songs/summary`, and `GET /api/v1/messages/summary` expose clean, formula-sanitizable structures ready for Phase 6D cross-dashboard exports and analytics.
