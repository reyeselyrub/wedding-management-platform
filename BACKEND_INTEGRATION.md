# Backend integration (Phase 2)

Phase 1 ships the complete frontend against **mock services** that behave like an API. They add latency, validate input, enforce permissions and deadlines, fail on demand and write an audit trail. This document is the brief for Phase 2: replace them with a real backend (the planned build in Google Antigravity) **without changing UI code**.

> Nothing in Phase 1 is a security control. Demo sign-in has no credentials, permissions are checked in the browser, and the data sits in `localStorage`. Everything in the "Security requirements" section below must be done on the server.

## 1. How the swap works

1. Write HTTP implementations of each interface in `src/services/contracts.ts` under `src/services/api/` (for example `apiGuestService.ts`). Use the existing `http<T>()` helper in `src/services/api/httpClient.ts`. It already sends cookies (`credentials: 'include'`), adds `X-CSRF-Token` to non-GET requests, and maps HTTP status codes to `ServiceError` codes.
2. Register them in `src/services/index.ts` for the `api` branch. That branch currently throws on purpose, so a half-configured app fails loudly instead of quietly using mock data.
3. Set `VITE_DATA_SOURCE=api`, `VITE_API_BASE_URL=…` and `VITE_DEMO_MODE=false`.
4. Replace `signInDemo(role)` in `AuthService` and `LoginPage` with real sign-in (see §4). This is the only planned UI change.
5. Delete or stop bundling `src/data/demo` and `src/services/mock` in production builds once the API is live.

**Recommended:** write one contract test suite per service and run it against both the mock and the HTTP implementation. The mock then remains a faithful fixture for UI work.

## 2. Error contract

Errors are returned as JSON `{ "code": string, "message": string, "fieldErrors"?: { [field]: string } }`.

| HTTP | `code` | UI behaviour |
| --- | --- | --- |
| 400 | `VALIDATION` | Field errors mapped onto the form (the RSVP flow jumps to the right step) |
| 401 | `UNAUTHENTICATED` | Redirect to the dashboard login |
| 403 | `FORBIDDEN` | Toast or permission notice |
| 404 | `NOT_FOUND` | "We couldn't find this invitation" |
| 409 | `CONFLICT` | Toast with the server message (for example, removing a confirmed plus-one) |
| 410 | `EXPIRED` / `REVOKED` | Matching invitation error page (send `code` in the body to tell them apart) |
| 422 | `DEADLINE_PASSED` | "RSVPs have closed" |
| 429 | `RATE_LIMITED` | Friendly retry message |
| network | `NETWORK` | Retry button |

Field names in `fieldErrors` follow `domain/rsvpValidation.ts → fieldKey()`, for example `attendance.<guestId>`, `meal.<guestId>` and `plusOne.name`.

## 3. Endpoints

These are the proposed REST endpoints. The method names match `contracts.ts`.

### Public (guest)

| Method | Path | Contract | Notes |
| --- | --- | --- | --- |
| GET | `/wedding` | `WeddingService.getWedding` | Public content only |
| GET | `/invitations/:token` | `resolveToken` | Returns `InvitationContext` (guest-safe fields only). Rate-limited. |
| POST | `/invitations/:token/opened` | `markOpened` | Idempotent. Sets `openedAt` once. |
| PUT | `/invitations/:token/rsvp` | `submitRsvp` | Full validation, deadline check, `If-Match: <revision>` for optimistic concurrency |

### Dashboard (authenticated)

| Method | Path | Contract | Permission |
| --- | --- | --- | --- |
| PUT | `/wedding` | `updateWedding` | `website.edit` |
| GET | `/invitations` | `listInvitations` | any team member |
| POST | `/invitations/:id/resend` | `resendInvitation` | `communications.send` |
| GET | `/rsvps` | `listRsvps` | any |
| GET | `/guests` | `listGuestRows` | any |
| GET | `/households` | `listHouseholds` | any |
| PATCH | `/guests/:id` | `updateGuest` | `guests.manage` |
| POST | `/guests/:id/archive` · `/restore` | `archiveGuest` / `restoreGuest` | `guests.manage` |
| PUT | `/households/:id/plus-one` | `setPlusOneAllowed` | `guests.manage`. 409 if a confirmed plus-one would be removed. |
| POST | `/guests/import` | `importGuests` | `guests.manage`. Re-validate every row server-side and apply them in one transaction. |
| POST | `/guests` | `createGuests` (Update 2: manual "Add guest") | `guests.manage`. One transaction: new household + invitation, or join an existing household (seats += guests). 409 `CONFLICT` with `fieldErrors["guest.<i>"]` for likely duplicates (same full name or email, case-insensitive) unless `allowDuplicates`. |
| PATCH | `/guests/:id/response` | `updateGuestResponse` (status, meal, dietary set by the team) | `rsvps.manage`. Upserts the household RSVP the same way a guest submission does (revision, invitation status, audit `rsvp.updated` with a team actor). |
| GET | `/meal-options` | `listMealOptions` (with live `selections` count) | any |
| POST | `/meal-options` | `createMealOption` | `website.edit`. Unique label per wedding. |
| PATCH | `/meal-options/:id` | `updateMealOption` (label, description, category, children-only, `active`) | `website.edit` |
| PUT | `/meal-options/order` | `reorderMealOptions` (full id list) | `website.edit`. 409 if the list doesn't match the stored options. |
| DELETE | `/meal-options/:id?reassignTo=<id>\|none` | `deleteMealOption` | `website.edit`. 409 if any RSVP uses it and no `reassignTo` is given; otherwise move or clear the selections and delete in one transaction. |
| GET | `/dashboard/overview` | `getOverview` | any |
| GET | `/households/:id/history` | `getHistory` | any |
| GET | `/songs` · `/messages` | `listSongRequests` / `listMessages` | any |
| GET | `/meals/summary` | `getMealSummary` | any |
| GET/POST | `/tables` | `listTables` / `createTable` | read any / `seating.manage` |
| PATCH/DELETE | `/tables/:id` | `updateTable` / `deleteTable` | `seating.manage` |
| GET | `/seats` | `listAssignments` | any |
| PUT | `/seats/:guestId` | `assignGuest` (`{ tableId \| null }`) | `seating.manage`. Reject guests who declined. |
| POST | `/emails/preview` | `previewReminder` | any |
| POST | `/emails/send` | `sendReminder` | `communications.send` |
| POST | `/emails/test` | `sendTest` | `communications.send` |
| GET | `/emails` | `listHistory` | any |
| GET | `/session` | `getSession` | none |
| POST | `/auth/sign-in` · `/auth/verify` · `/auth/sign-out` | replaces `signInDemo` / `signOut` | none |
| GET | `/team` | `listTeam` | any |
| PATCH | `/team/:userId` | `updateTeamMemberRole` | `users.manage`. Only owners grant owner. You can't change your own role, and the last owner can't be demoted. |

Exports are generated client-side from the list endpoints today. If exports grow large or need auditing, add `GET /exports/:dataset?format=csv|xlsx` (`data.export`) and log each call.

## 4. Authentication and sessions

- Email and password (argon2id) or passwordless magic links, plus **TOTP or WebAuthn second factor** for owners and planners.
- The session is an **httpOnly, Secure, SameSite=Lax cookie**. Never put it in localStorage or a URL. `Session.kind` becomes `'server'`.
- CSRF uses the double-submit pattern. The server returns a token from `GET /session`, and the client calls `setCsrfToken()`.
- Sessions are short-lived (for example 8 hours, rolling) and revoked on sign-out and on role change.
- Team invitations are single-use, expiring email links.

## 5. Invitation tokens

- At least **128 bits from a CSPRNG**, base64url. `utils/ids.ts → createInvitationToken()` shows the format.
- **Store only a hash** (SHA-256) of each token, and compare in constant time.
- A token identifies the invitation only. **Never put names, emails or IDs in the URL** or in query parameters.
- Supports `expiresAt` and `revokedAt`. Revoking and reissuing a link is an audited action.
- Rate-limit `GET /invitations/:token` per IP to stop token enumeration.
- Demo aliases (`demo-sophia`) must not exist in production. Remove the `demoAlias` field.

## 6. Suggested schema (relational)

```
weddings        (id, content jsonb, time_zone, rsvp_deadline, rsvp_editable_until, updated_at, updated_by)
users           (id, name, email unique, password_hash?, mfa_secret?, status, last_active_at)
memberships     (wedding_id, user_id, role)                         -- role ∈ owner|partner|planner|coordinator|viewer
households      (id, wedding_id, name, salutation, seats_allocated, plus_one_allowed, tags text[])
guests          (id, household_id, first_name, last_name, email?, phone?, age_group, is_primary,
                 plus_one_of?, notes?, archived_at?, created_at)
invitations     (id, household_id, token_hash unique, status, sent_at?, opened_at?, last_reminder_at?,
                 expires_at, revoked_at?)
rsvps           (id, invitation_id unique, household_id, song_title?, song_artist?, message,
                 submitted_at, updated_at, revision)
rsvp_responses  (rsvp_id, guest_id, attending, meal_option_id? references meal_options, dietary?)
meal_options    (id, wedding_id, label unique per wedding, description, category, children_only,
                 active, sort_order)                                -- Update 2; today wedding.meals[]
song_requests   (id, household_id, requested_by, title, artist, created_at)    -- or derive from rsvps
guest_messages  (id, household_id, author_name, body, created_at)              -- or derive from rsvps
tables          (id, wedding_id, name unique per wedding, capacity, shape, notes?)
seat_assignments(guest_id pk, table_id)
email_records   (id, wedding_id, kind, subject, recipient_count, status, provider_id?, created_at, created_by)
email_recipients(email_record_id, household_id, status, delivered_at?, bounced_at?)
audit_events    (id, wedding_id, type, at, actor_kind, actor_id?, actor_name, household_id?, invitation_id?, summary)
```

`src/services/mock/schema.ts` mirrors these tables, and `src/types/*` holds the exact field types.

Rules to keep from the mock:

- An RSVP submission replaces the household's previous answer in **one transaction**, increments `revision`, updates the invitation status (`rsvp_complete` or `declined`), creates or updates the plus-one guest, and appends `rsvp.submitted` or `rsvp.updated`.
- Meal totals, dietary lists, stats and "needs follow-up" are **derived** (views or queries), never stored counters. See `services/mock/queries.ts` for the exact logic.
- Meal options in use are never hard-deleted silently: deactivate (`active = false`, hidden from new RSVPs but still valid for guests who already chose it, see `domain/meals.ts → mealsOfferedTo`) or reassign first.
- `audit_events` is append-only. The API never offers update or delete for it.

## 7. Email delivery

- Use a transactional provider (Postmark, Resend, SES…) through a **queue**. The send endpoint enqueues work and returns an `EmailRecord` with status `queued`.
- Provider webhooks update the status to `sent`, `delivered` or `bounced` per recipient. A bounce sets the invitation to `delivery_failed`, which the dashboard already shows and lists under "Needs follow-up".
- Templates come from `domain/emailTemplates.ts`. Fill `{{salutation}}` and `{{invitationLink}}` per recipient on the server.
- Set up SPF, DKIM and DMARC on the sending domain. Include unsubscribe handling for reminders, and throttle sends.
- `EmailService.isDeliveryConfigured()` returns `true` only when a provider is configured. The UI then drops the "simulated" wording automatically.

## 8. Security requirements (server)

- Enforce **every permission on every request**, using the `ROLE_PERMISSIONS` matrix in `domain/permissions.ts` as the source.
- **Scope every query to the wedding** the user is a member of. Never trust IDs from the client.
- **Re-validate** every payload with the rules in `domain/rsvpValidation.ts`. Enforce the length limits in `wedding.rsvp.limits`, the deadline in the wedding time zone, the seat allocation and the meal rules (kids' meals only for children).
- **Import:** limit file size (2 MB) and row count (1,000), re-validate every row, apply in a transaction, and audit it.
- **Exports:** permission `data.export`, audit each export, and keep CSV formula-injection escaping (see `utils/csv.ts`).
- Put rate limits on token resolution, RSVP submission, sign-in and email sends.
- Set security headers: CSP (self plus the font and media origins), HSTS, `X-Content-Type-Options`, `Referrer-Policy: same-origin` (invitation tokens must not leak through the Referer header), and `X-Robots-Tag: noindex`.
- Treat guest data as personal data under GDPR. Set retention (delete after the wedding plus N months), honour data export and deletion requests, and process data in a region that fits the couple.
- Keep backups and point-in-time recovery for the database.

## 9. Media uploads (optional)

The website editor currently edits text, dates and links. For photo and music uploads, use pre-signed uploads to object storage, then generate AVIF, WebP and JPEG variants server-side with the same widths as `scripts/optimize-assets.mjs`. Store keys in the media manifest instead of the static `src/config/media.ts`. Music uploads must record the licence or permission (`music.licenseNote`).

## 10. Checklist

- [ ] HTTP implementations of all eight service contracts
- [ ] `services/index.ts` returns them when `VITE_DATA_SOURCE=api`
- [ ] Contract tests pass against both the mock and the API
- [ ] Real sign-in, MFA, cookie session and CSRF; `LoginPage` updated
- [ ] Hashed invitation tokens; demo aliases removed
- [ ] Server-side validation, permissions and wedding scoping
- [ ] RSVP transaction with `revision` concurrency
- [ ] Email provider, queue and webhooks; `isDeliveryConfigured()` returns true
- [ ] Audit log persisted, append-only
- [ ] Security headers, rate limits, backups, retention policy
- [ ] `VITE_DEMO_MODE=false` in production; demo data excluded from the bundle
