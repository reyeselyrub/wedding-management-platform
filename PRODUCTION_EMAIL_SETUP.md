# Production Email Setup & Activation Runbook (Phase 7B)

> [!CAUTION]
> **Deferred to Phase 7B — Do Not Execute During Phase 7A:**
> During Phase 7A, production email delivery remains intentionally disabled (`EMAIL_PROVIDER=disabled`), no Resend account or custom domain is provisioned, no hosted secrets are configured, and no Cloudflare Cron Triggers are active. Execute this runbook **only** when activating hosted production email delivery in **Phase 7B**.

---

## 1. Prerequisites

Before starting Phase 7B activation, confirm you have:

1. A verified hosted **Supabase** production project with all database migrations through `20261128000014_phase7a_email_communications.sql` applied.
2. A deployed hosted **Cloudflare Worker** BFF serving `/api/v1/*` over HTTPS on your production domain (for example, `https://api.<YOUR_PRODUCTION_DOMAIN>`).
3. Administrative DNS access to your custom sending domain (`<YOUR_SENDING_DOMAIN>`, recommended dedicated subdomain such as `mail.<YOUR_ROOT_DOMAIN>` to isolate sender reputation).
4. A **Resend** account with permissions to verify domains, create restricted sending API keys, and configure webhooks.

---

## 2. Step 1 — Verify Custom Sending Domain in Resend (SPF, DKIM, DMARC)

1. Sign in to the Resend dashboard and open **Domains -> Add Domain**.
2. Add your dedicated transactional sending subdomain (e.g., `mail.<YOUR_ROOT_DOMAIN>`).
3. Create the exact DNS records provided by Resend at your DNS registrar:
   - **DKIM (`TXT` / `CNAME` records):** Cryptographically signs outbound emails with your domain key.
   - **SPF (`TXT` / `MX` return-path records):** Authorizes Resend to send mail on behalf of your sending subdomain.
   - **DMARC (`TXT` record at `_dmarc.<YOUR_ROOT_DOMAIN>`):** Start with monitoring (`v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc@<YOUR_ROOT_DOMAIN>`) and progress to `p=reject` once verified.
4. Wait until Resend reports **Verified** for both SPF and DKIM.
5. **Privacy Configuration in Resend:** Disable open tracking and click link rewriting on the sending domain so personalized `/invite/<token>` URLs are never rewritten through third-party tracking redirects.

---

## 3. Step 2 — Mint Least-Privilege `EMAIL_DISPATCH_DB_KEY`

The Worker's outbox dispatcher and webhook processor authenticate to Supabase PostgreSQL strictly as the dedicated least-privilege NOLOGIN role `email_dispatch_manager` (never `service_role`).

1. Using your production Supabase JWT secret (from **Supabase Dashboard -> Project Settings -> API -> JWT Secret**), mint a signed HS256 JWT with claims:
   ```json
   {
     "iss": "supabase",
     "role": "email_dispatch_manager",
     "iat": 1760000000,
     "exp": 1791536000
   }
   ```
2. Store the resulting token strictly in your secret manager and Cloudflare Worker Secrets (`EMAIL_DISPATCH_DB_KEY`). Schedule rotation before `exp`.

---

## 4. Step 3 — Create Resend Sending API Key & Webhook Endpoint

### 4.1 Sending API Key
1. Open **Resend -> API Keys -> Create API Key**.
2. Grant **Sending access** scoped strictly to your verified sending domain (`mail.<YOUR_ROOT_DOMAIN>`).
3. Copy the `re_<REPLACE_WITH_PRODUCTION_RESEND_API_KEY>` value once and store it securely.

### 4.2 Signed Webhook Endpoint
1. Open **Resend -> Webhooks -> Add Webhook**.
2. Set the endpoint URL to:
   ```text
   https://<YOUR_PRODUCTION_API_HOST>/api/v1/webhooks/resend
   ```
3. Subscribe strictly to the delivery lifecycle events:
   - `email.sent`
   - `email.delivered`
   - `email.delivery_delayed`
   - `email.bounced`
   - `email.complained`
4. Copy the Svix signing secret (`whsec_<REPLACE_WITH_PRODUCTION_WEBHOOK_SECRET>`).

---

## 5. Step 4 — Configure Cloudflare Worker Environment & Secrets

Set non-secret production bindings in `wrangler.jsonc` (or Cloudflare Dashboard environment variables):

```jsonc
{
  "vars": {
    "APP_ENV": "production",
    "EMAIL_PROVIDER": "resend",
    "EMAIL_FROM_ADDRESS": "invitations@mail.<YOUR_ROOT_DOMAIN>",
    "EMAIL_FROM_NAME": "Alexander & Isabelle",
    "EMAIL_REPLY_TO_POLICY": "wedding_contact",
    "EMAIL_DISPATCH_BATCH_SIZE": "15",
    "EMAIL_DISPATCH_MAX_ATTEMPTS": "5",
    "EMAIL_DISPATCH_LEASE_SECONDS": "60"
  }
}
```

Upload all sensitive values strictly via `wrangler secret put` (never commit secrets to Git):

```bash
wrangler secret put EMAIL_DISPATCH_DB_KEY
# Paste: <REPLACE_WITH_SIGNED_EMAIL_DISPATCH_MANAGER_JWT>

wrangler secret put RESEND_API_KEY
# Paste: re_<REPLACE_WITH_PRODUCTION_RESEND_API_KEY>

wrangler secret put RESEND_WEBHOOK_SECRET
# Paste: whsec_<REPLACE_WITH_PRODUCTION_WEBHOOK_SECRET>
```

> [!IMPORTANT]
> **Fail-Closed Startup Checks (`worker/config/env.ts`):**
> In `APP_ENV=production`, the Worker refuses to serve email requests if:
> - `EMAIL_PROVIDER` is `local_mailpit` (strictly forbidden in production).
> - `EMAIL_PROVIDER=resend` is missing `RESEND_API_KEY` (`re_` prefix), `RESEND_WEBHOOK_SECRET` (`whsec_` prefix), `EMAIL_DISPATCH_DB_KEY`, or a non-reserved `EMAIL_FROM_ADDRESS`.

---

## 6. Step 5 — Enable Cloudflare Cron Trigger for Scheduled Dispatch

The Cloudflare Worker entry point (`worker/index.ts`) already exports a production-ready `scheduled(_controller, env, ctx)` handler that runs `processDueEmailJobs(config)` inside `ctx.waitUntil(...)`.

To activate automated scheduled reminder and retry processing in Phase 7B, add a Cron Trigger to `wrangler.jsonc`:

```jsonc
{
  "triggers": {
    "crons": ["*/2 * * * *"]
  }
}
```

This dispatches due scheduled reminders and backoff retries every 2 minutes using PostgreSQL `FOR UPDATE SKIP LOCKED`, bounded leases, and monotonic fencing tokens so overlapping executions never double-claim jobs.

---

## 7. Step 6 — Pre-Launch Verification Checklist (Phase 7B)

Complete every check before sending real guest invitations:

1. **Config Check:** Authenticate as wedding owner (AAL2) and verify `GET /api/v1/emails/config` returns `providerMode: "resend"`, `deliveryConfigured: true`, `localCaptureOnly: false`.
2. **Test Email & Header Authentication:** Send a test email from `/dashboard/communications` to a controlled inbox (Gmail & Outlook/iCloud). Inspect raw headers and verify:
   - `SPF: PASS`
   - `DKIM: PASS`
   - `DMARC: PASS`
   - Both HTML and plain-text parts render cleanly on desktop & mobile clients.
   - Personalized link points directly to `https://<YOUR_APP_ORIGIN>/invite/...` without third-party click-tracking redirectors.
3. **Webhook Verification:** Confirm the test email transitions automatically from `accepted` -> `delivered` in **Delivery history** via the signed `/api/v1/webhooks/resend` webhook (and verify `app_security.email_webhook_events` records the `svix_id`).
4. **Bounce & Suppression Test:** Send a test message to Resend's official simulated bounce test address (`delivered@resend.dev` / `bounced@resend.dev`) in staging and confirm `bounced` status + suppression list entry.
5. **Scheduled Reminder & Cron Test:** Schedule a reminder 5 minutes ahead, verify it stays `scheduled` until due, and verify the Cloudflare Cron Trigger dispatches it automatically within 2 minutes of due time.

---

## 8. Rollback & Incident Response

- **Immediate Kill Switch:** Set `EMAIL_PROVIDER=disabled` in Cloudflare Worker variables and redeploy. Outbound sending halts immediately and fail-closed while existing queued/scheduled rows remain safely preserved in `public.email_deliveries`.
- **Webhook Secret Rotation:** Resend/Svix supports dual-signature headers (`v1,<old> v1,<new>`). Update `RESEND_WEBHOOK_SECRET` via `wrangler secret put` during the overlap window for zero-downtime rotation.
- **Ambiguous Network Failures (`unknown_outcome`):** Never blindly retry an `unknown_outcome` delivery. Search Resend's dashboard logs by the delivery's `X-Entity-Ref-ID` header (`email_deliveries.id`) or recipient/timestamp to confirm whether Resend accepted the message before issuing any manual follow-up.
