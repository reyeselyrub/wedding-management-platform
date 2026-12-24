# Email Infrastructure & Transactional Communications Architecture (Phase 7A)

This document describes the production-capable, multi-tenant transactional email architecture implemented in Phase 7A for the Alexander & Isabelle wedding invitation and management platform.

> [!IMPORTANT]
> **Phase 7A Local-Only Boundary:** Phase 7A validates the entire outbox, template renderer, provider abstraction, bounded lease/fencing dispatcher, scheduled reminder lifecycle, suppression list, and signed Svix webhook pipeline end-to-end against **local PostgreSQL + local Cloudflare `workerd` + local Mailpit SMTP (`127.0.0.1:54325`)**, plus mocked HTTP Resend contract tests. Live external sending via Resend, DNS/DKIM/SPF/DMARC verification, and Cloudflare Cron Trigger activation are intentionally deferred to **Phase 7B** (see [PRODUCTION_EMAIL_SETUP.md](./PRODUCTION_EMAIL_SETUP.md)).

---

## 1. Core Architectural Guarantees & Honest Reliability Semantics

1. **At-Least-Once Delivery with Practical Idempotency (Never False "Exactly-Once" Claims):**
   - Distributed SMTP/HTTP networks cannot mathematically guarantee exactly-once delivery across unacknowledged crashes.
   - Instead, the platform combines a **PostgreSQL transactional outbox** (`public.email_deliveries`), **stable idempotency keys**, **`SELECT ... FOR UPDATE SKIP LOCKED` row claiming**, **bounded leases with monotonic `fencing_token`**, **Resend's 24-hour `Idempotency-Key` header**, and **explicit `unknown_outcome` quarantine** when network failures occur outside safe deduplication windows.
2. **Database Transactions Never Span External Provider I/O:**
   - **Transaction 1 (`claim_due_email_jobs`)**: Atomically claims due jobs, increments `attempt_count` and `fencing_token`, sets `lease_owner` and `lease_expires_at`, and commits immediately.
   - **Volatile Memory Dispatch**: Revalidates suppression, RSVP eligibility, and invitation validity; decrypts the household's AES-256-GCM invitation token **only at dispatch time**; renders HTML + plain text; dispatches via `EmailProvider`.
   - **Transaction 2 (`complete_email_job_attempt`)**: Verifies `fencing_token` matches the active lease (`40001` conflict if stale), persists the truthful status (`accepted`, `temporarily_failed`, `permanently_failed`, `cancelled`, or `unknown_outcome`), and records `provider_message_id` and retry schedule.
3. **Least-Privilege Database Role Separation:**
   - Administrative actions run via the authenticated user's **AAL2 JWT** under live **PostgreSQL RLS** (`public.email_templates`, `public.email_deliveries`).
   - Guest RSVP confirmation enqueues run via `guest_access_manager` (`enqueue_rsvp_confirmation_outbox`).
   - Background dispatch and signed provider webhooks execute strictly via the dedicated NOLOGIN role **`email_dispatch_manager`** (`EMAIL_DISPATCH_DB_KEY`), which has zero blanket table grants and invokes only hardened `SECURITY DEFINER` (`SET search_path = ''`) RPCs.
4. **Truthful Delivery Status & Privacy by Design:**
   - Provider acceptance (`accepted`) is never conflated with inbox delivery (`delivered`).
   - Local Mailpit captures are explicitly tagged `provider_mode = 'local_mailpit'` and displayed in the UI as **Local capture (Mailpit)**.
   - Standalone portfolio demo mode (`npm run dev`) records `simulated` entries locally in the browser and never sends any email.
   - Raw invitation tokens are **never** stored in `email_deliveries`, `render_context`, previews, or logs.
   - Sensitive dietary restrictions and private guest messages are **never** included in RSVP confirmation emails or logs.

---

## 2. Database Schema & RLS Security Model (Migration 014)

| Schema / Object | RLS / Privilege Model | Purpose |
| :--- | :--- | :--- |
| `public.email_templates` | `FORCE ROW LEVEL SECURITY` (tenant-scoped by `wedding_id`) | Versioned per-wedding subject & body overrides across 11 communication kinds |
| `public.email_deliveries` | `FORCE ROW LEVEL SECURITY` (tenant-scoped by `wedding_id`) | Durable transactional outbox & audit history with `batch_id`, `status`, `provider_mode`, `idempotency_key`, `scheduled_for`, `attempt_count`, `next_retry_at`, `lease_owner`, `lease_expires_at`, `fencing_token`, `provider_message_id`, `failure_code` |
| `app_security.email_webhook_events` | Private schema, `FORCE ROW LEVEL SECURITY`, all direct grants revoked | Cryptographically verified Resend/Svix webhook receipt ledger deduplicated by unique `svix_id` |
| `app_security.email_suppressions` | Private schema, `FORCE ROW LEVEL SECURITY`, all direct grants revoked | Wedding-scoped recipient suppression registry (`hard_bounce`, `spam_complaint`, `manual`) with administrative lift tracking |

---

## 3. Sequence Diagrams

### Diagram 1 — Invitation Email Enqueue, Dispatch & Local Mailpit Capture

```mermaid
sequenceDiagram
    actor Admin as Wedding Admin (AAL2)
    participant UI as CommunicationsPage
    participant Worker as Cloudflare Worker BFF
    participant PG as PostgreSQL (RLS + Outbox)
    participant Mailpit as Local Mailpit SMTP (127.0.0.1:54325)

    Admin->>UI: Select invitation reminder & audience, preview
    UI->>Worker: POST /api/v1/emails/preview (Cookie + CSRF)
    Worker->>PG: Query households, guests, invitations, suppressions (RLS)
    PG-->>Worker: Authoritative eligible recipients (no raw tokens)
    Worker-->>UI: Rendered subject, text, branded HTML preview (0 emails sent)

    Admin->>UI: Confirm send (fresh Idempotency-Key)
    UI->>Worker: POST /api/v1/emails/send (Idempotency-Key + CSRF)
    Worker->>PG: RPC enqueue_communication_batch (AAL2 + communications.send)
    PG-->>Worker: batch_id + queued email_deliveries rows

    Worker->>PG: TX1: RPC claim_due_email_jobs (email_dispatch_manager, SKIP LOCKED)
    PG-->>Worker: Claimed job + fencing_token + encrypted invitation ciphertext
    Worker->>Worker: Decrypt invitation token in memory + render multipart MIME
    Worker->>Mailpit: SMTP EHLO / MAIL FROM / RCPT TO / DATA (text/plain + text/html)
    Mailpit-->>Worker: 250 OK (local capture only)
    Worker->>PG: TX2: RPC complete_email_job_attempt (status=accepted, fencing_token)
    PG-->>Worker: Updated delivery + invitation status=sent + audit log
    Worker-->>UI: 201 Created (Local capture (Mailpit))
```

### Diagram 2 — RSVP Submission to Transactional Outbox Confirmation & Idempotent Replay

```mermaid
sequenceDiagram
    actor Guest
    participant Worker as Cloudflare Worker BFF
    participant PG as PostgreSQL (guest_access_manager)
    participant Outbox as Outbox Dispatcher (email_dispatch_manager)
    participant Provider as EmailProvider (Mailpit / Resend)

    Guest->>Worker: PUT /api/v1/guest/rsvp (Guest Cookie + Guest CSRF + Idempotency-Key)
    Worker->>PG: RPC guest_submit_rsvp_atomic
    PG-->>Worker: Committed RSVP (idempotentReplay=false, revision=N)

    alt Fresh commit (not idempotent replay)
        Worker->>PG: RPC enqueue_rsvp_confirmation_outbox (key=rsvp:{id}:rev:{N}, no dietary notes)
        PG-->>Worker: Queued confirmation/update job
        Worker->>Outbox: processDueEmailJobs(weddingId) inside try/catch
        Outbox->>Provider: Send branded confirmation/update email
        Note over Worker,Provider: Provider failure NEVER rolls back committed RSVP
    else Idempotent replay (idempotentReplay=true)
        Note over Worker: Skips outbox enqueue (0 duplicate emails)
    end
    Worker-->>Guest: 200 OK (RSVP + confirmationEmail status)
```

### Diagram 3 — Scheduled Reminder Enqueue, Due-Time Dispatch, Revalidation & Cancellation

```mermaid
sequenceDiagram
    actor Admin as Wedding Admin (AAL2)
    participant Worker as Cloudflare Worker BFF
    participant PG as PostgreSQL Outbox
    participant Cron as Scheduled Dispatcher (Cron / Manual Local Dispatch)

    Admin->>Worker: POST /api/v1/emails/send (audience=pending, scheduledFor=+2h)
    Worker->>PG: RPC enqueue_communication_batch (status=scheduled)
    PG-->>Worker: Scheduled batch (responded households excluded)

    alt Admin cancels before scheduled_for
        Admin->>Worker: POST /api/v1/emails/:batchId/cancel
        Worker->>PG: RPC cancel_scheduled_communication
        PG-->>Worker: status=cancelled, cancelled_at=now()
    else Due time arrives
        Cron->>PG: TX1: claim_due_email_jobs (scheduled_for <= now())
        PG-->>Cron: Claimed job + live householdHasRsvp & suppressed flags
        alt Household responded OR suppressed since scheduling
            Cron->>PG: TX2: complete_email_job_attempt (status=cancelled)
        else Still pending & eligible
            Cron->>PG: TX2: Send via provider & record accepted
        end
    end
```

### Diagram 4 — Concurrent Outbox Claiming, Lease Ownership & Fencing Token Protection

```mermaid
sequenceDiagram
    participant W1 as Dispatch Worker A
    participant W2 as Dispatch Worker B
    participant PG as PostgreSQL (email_deliveries)

    par Concurrent claim
        W1->>PG: claim_due_email_jobs(worker_id=disp-A, lease=60s)
        W2->>PG: claim_due_email_jobs(worker_id=disp-B, lease=60s)
    end
    Note over PG: FOR UPDATE SKIP LOCKED assigns disjoint rows
    PG-->>W1: Job 1 (fencing_token=1), Job 2 (fencing_token=1)
    PG-->>W2: Job 3 (fencing_token=1)

    Note over W1: Suppose W1 pauses past 60s lease expiry
    W2->>PG: Reclaim expired lease on Job 1 -> fencing_token=2
    W1->>PG: Stale complete_email_job_attempt(Job 1, fencing_token=1)
    PG-->>W1: 40001 Stale fencing token rejected
    W2->>PG: Valid complete_email_job_attempt(Job 1, fencing_token=2)
    PG-->>W2: Committed atomically
```

### Diagram 5 — Retry Backoff, Resend 24-Hour Idempotency Window & `unknown_outcome` Guard

```mermaid
sequenceDiagram
    participant Dispatch as Outbox Dispatcher
    participant Resend as Resend API (Production Phase 7B)
    participant PG as PostgreSQL Outbox

    Dispatch->>Resend: POST /emails (Idempotency-Key: delivery.idempotency_key)
    alt 200 OK { id }
        Dispatch->>PG: status=accepted, provider_message_id=id
    else 429 Rate Limit / 5xx Transient
        Dispatch->>PG: status=temporarily_failed, next_retry_at=now() + backoff(attempt, Retry-After)
    else 401/403 Auth Error or 422 Invalid Recipient
        Dispatch->>PG: status=permanently_failed, failure_code=PROVIDER_AUTH_ERROR|INVALID_RECIPIENT
    else Network Timeout / Abort (ambiguous outcome)
        alt Job age <= 24h Resend Idempotency-Key window
            Dispatch->>PG: status=temporarily_failed (safe retry with SAME Idempotency-Key)
        else Job age > 24h window
            Dispatch->>PG: status=unknown_outcome (manual provider verification required)
            Note over PG: retry_failed_communication refuses blind retry with 409 CONFLICT
        end
    end
```

### Diagram 6 — Signed Resend / Svix Webhook Verification, Deduplication & Monotonic Status Update

```mermaid
sequenceDiagram
    participant Resend as Resend Webhook Delivery
    participant Worker as POST /api/v1/webhooks/resend
    participant Crypto as Web Crypto HMAC-SHA256
    participant PG as PostgreSQL (email_dispatch_manager)

    Resend->>Worker: Raw JSON + svix-id + svix-timestamp + svix-signature
    Worker->>Worker: Check byte size <= 64 KB (413 if exceeded)
    Worker->>Crypto: Verify timestamp drift <= 300s & HMAC-SHA256 over "{svix-id}.{svix-timestamp}.{rawBody}"
    alt Missing header / expired timestamp / bad signature
        Worker-->>Resend: 401 UNAUTHORIZED (zero DB writes)
    else Valid signature
        Worker->>PG: RPC record_resend_webhook_event(svix_id, event_type, email_id, ts)
        alt Duplicate svix_id
            PG-->>Worker: outcome=ignored_duplicate
        else Out-of-order downgrade (e.g. email.sent after email.delivered)
            PG-->>Worker: outcome=ignored_out_of_order (status preserved)
        else Monotonic advancement (delivered / bounced / complained)
            PG-->>Worker: outcome=applied (delivery & invitation updated + audit log)
        end
        Worker-->>Resend: 200 OK
    end
```

### Diagram 7 — Bounce / Complaint Suppression Lifecycle & Administrative Lift

```mermaid
sequenceDiagram
    participant Webhook as Verified Resend Webhook
    participant PG as PostgreSQL (app_security.email_suppressions)
    actor Admin as Wedding Admin (AAL2)

    Webhook->>PG: email.bounced or email.complained
    PG->>PG: Upsert active suppression (wedding_id, lower(email), reason)
    PG->>PG: Update invitation status -> delivery_failed (for invitation bounces)

    Admin->>PG: Preview or send future campaign
    PG-->>Admin: Suppressed address automatically skipped (suppressedCount incremented)

    Admin->>PG: Correct guest email or confirm deliverability -> POST /api/v1/emails/suppressions/lift
    PG->>PG: Set active=false, lifted_at=now(), write audit event email.suppression_lifted
    PG-->>Admin: Address eligible for future communications
```

### Diagram 8 — Environment Isolation & Fail-Closed Production Enforcement

```mermaid
sequenceDiagram
    participant Env as Worker Bindings (env.ts)
    participant Guard as resolveWorkerConfig()
    participant Local as Local Mailpit Adapter
    participant Prod as Resend Adapter (Phase 7B)

    Env->>Guard: Validate APP_ENV + EMAIL_PROVIDER + secrets
    alt APP_ENV in (local, development)
        alt EMAIL_PROVIDER=resend
            Guard-->>Env: WorkerConfigError (blocked: never send external email in local dev)
        else EMAIL_PROVIDER=local_mailpit (default)
            Guard-->>Local: Loopback-only Mailpit (127.0.0.1:54325) + reserved .test test-email guard
        end
    else APP_ENV=production
        alt EMAIL_PROVIDER=local_mailpit
            Guard-->>Env: WorkerConfigError (blocked: Mailpit forbidden in production)
        else EMAIL_PROVIDER=disabled (default in Phase 7A)
            Guard-->>Env: Fail-closed: sends return 503 NOT_CONFIGURED
        else EMAIL_PROVIDER=resend (Phase 7B)
            Guard->>Guard: Require re_* key, whsec_* secret, non-reserved EMAIL_FROM_ADDRESS, EMAIL_DISPATCH_DB_KEY
            Guard-->>Prod: Production Resend HTTPS adapter active
        end
    end
```

---

## 4. Template Security & Rendering Rules

- **Strict Placeholder Allowlist:** Only `{{salutation}}`, `{{coupleNames}}`, `{{weddingCity}}`, `{{weddingDate}}`, `{{rsvpDeadline}}`, `{{invitationLink}}`, `{{contactName}}`, `{{rsvpSummary}}`, `{{announcementNote}}`, and `{{dashboardLink}}` are permitted. Any unrecognized `{{...}}` placeholder fails closed with `400 VALIDATION_ERROR`.
- **HTML & Header Injection Defense:** All interpolated values are HTML-escaped prior to insertion into the inline-styled editorial HTML layout; all email headers (`Subject`, `From`, `Reply-To`) strip `\r` and `\n`; CTA links are strictly restricted to `https://` (or loopback `http://127.0.0.1` / `http://localhost` during local development); rendered payloads are capped at `32 KB`.
- **Multipart Parity:** Every message produces both an accessible branded `text/html` document and a complete `text/plain` alternative.

---

## 5. API Endpoints Implemented in Phase 7A

| Method & Route | Auth / Permission | Purpose |
| :--- | :--- | :--- |
| `GET /api/v1/emails/config` | AAL2 + active wedding | Truthful provider mode (`local_mailpit` / `resend` / `disabled`) and sender config |
| `GET /api/v1/emails` | AAL2 + active wedding | Delivery batch & item history with status/kind filters |
| `POST /api/v1/emails/preview` | AAL2 + `communications.send` + CSRF | Dry-run recipient count, suppression count, and rendered text + HTML preview |
| `POST /api/v1/emails/send` | AAL2 + `communications.send` + CSRF + `Idempotency-Key` | Enqueue immediate or scheduled batch into transactional outbox |
| `POST /api/v1/emails/test` | AAL2 + `communications.send` + CSRF | Send a single test email (restricted to `.test`/`.local`/`example.com` in local mode) |
| `GET /api/v1/emails/templates` | AAL2 + active wedding | List default & custom wedding email templates |
| `PUT /api/v1/emails/templates/:kind` | AAL2 + `communications.send` + CSRF | Save validated custom wedding template (version incremented) |
| `POST /api/v1/emails/:targetId/cancel` | AAL2 + `communications.send` + CSRF | Cancel scheduled batch or individual scheduled delivery |
| `POST /api/v1/emails/:deliveryId/retry` | AAL2 + `communications.send` + CSRF | Requeue failed delivery (`409 CONFLICT` on `unknown_outcome`) |
| `POST /api/v1/emails/dispatch` | AAL2 + `communications.send` + CSRF | Trigger bounded due-job processing (local verification & operational tool) |
| `GET /api/v1/emails/suppressions` | AAL2 + `communications.send` | List active & lifted email suppressions for active wedding |
| `POST /api/v1/emails/suppressions/lift` | AAL2 + `communications.send` + CSRF | Lift an active suppression after verifying/fixing recipient email |
| `POST /api/v1/webhooks/resend` | Svix HMAC-SHA256 over raw body (no session/CSRF) | Receive, verify, deduplicate, and apply signed Resend delivery lifecycle webhooks |
