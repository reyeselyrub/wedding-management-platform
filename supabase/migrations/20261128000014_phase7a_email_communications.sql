-- =============================================================================
-- Migration 014: Phase 7A — Email Infrastructure, Transactional Outbox,
--                Templates, Scheduling, Dispatch Leases, Suppressions & Webhooks
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Reuses existing `public.email_templates` and `public.email_deliveries`
--      with additive columns/indexes so all 23 forced-RLS tables in `public`
--      remain intact with zero weakening of prior RLS policies.
--   2. Adds private `app_security.email_webhook_events` and
--      `app_security.email_suppressions` with FORCE RLS and zero direct access
--      for `anon`, `authenticated`, or guest roles.
--   3. Introduces a dedicated least-privilege PostgreSQL role
--      `email_dispatch_manager` granted EXECUTE ONLY on outbox claiming,
--      attempt completion, and verified webhook ingestion RPCs.
--   4. Outbox job claiming uses `SELECT ... FOR UPDATE SKIP LOCKED` with
--      bounded leases and monotonic `fencing_token` checks so concurrent
--      dispatchers cannot double-process or clobber a newer worker's state.
--   5. Raw invitation tokens, auth recovery tokens, MFA secrets, and complete
--      private email bodies are NEVER stored in `audit_logs` or outbox metadata.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Dedicated least-privilege role for outbox dispatch & verified webhooks
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'email_dispatch_manager') THEN
    CREATE ROLE email_dispatch_manager NOLOGIN NOINHERIT;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO email_dispatch_manager;
GRANT USAGE ON SCHEMA extensions TO email_dispatch_manager;
GRANT email_dispatch_manager TO authenticator;

-- -----------------------------------------------------------------------------
-- 2. Extend existing `public.email_templates`
-- -----------------------------------------------------------------------------
ALTER TABLE public.email_templates
  DROP CONSTRAINT IF EXISTS email_templates_kind_check;

ALTER TABLE public.email_templates
  ADD CONSTRAINT email_templates_kind_check CHECK (
    kind IN (
      'invitation',
      'invitation_reminder',
      'rsvp_deadline',
      'rsvp_confirmation',
      'rsvp_update',
      'wedding_week',
      'announcement',
      'schedule_update',
      'venue_update',
      'thank_you',
      'owner_rsvp_alert'
    )
  );

ALTER TABLE public.email_templates
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

-- -----------------------------------------------------------------------------
-- 3. Extend existing `public.email_deliveries` as durable transactional outbox
-- -----------------------------------------------------------------------------
ALTER TABLE public.email_deliveries
  DROP CONSTRAINT IF EXISTS email_deliveries_kind_check,
  DROP CONSTRAINT IF EXISTS email_deliveries_status_check;

ALTER TABLE public.email_deliveries
  ADD CONSTRAINT email_deliveries_kind_check CHECK (
    kind IN (
      'invitation',
      'invitation_reminder',
      'rsvp_deadline',
      'rsvp_confirmation',
      'rsvp_update',
      'wedding_week',
      'announcement',
      'schedule_update',
      'venue_update',
      'thank_you',
      'owner_rsvp_alert',
      'resend',
      'test'
    )
  ),
  ADD CONSTRAINT email_deliveries_status_check CHECK (
    status IN (
      'draft',
      'scheduled',
      'queued',
      'processing',
      'accepted',
      'sent',
      'delivered',
      'temporarily_failed',
      'permanently_failed',
      'bounced',
      'complained',
      'cancelled',
      'unknown_outcome',
      'failed'
    )
  );

ALTER TABLE public.email_deliveries
  ADD COLUMN IF NOT EXISTS template_id uuid REFERENCES public.email_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS template_version integer NOT NULL DEFAULT 1 CHECK (template_version >= 1),
  ADD COLUMN IF NOT EXISTS audience text
    CHECK (audience IS NULL OR audience IN ('all', 'pending', 'attending', 'declined', 'not_opened', 'selected', 'individual', 'test', 'system')),
  ADD COLUMN IF NOT EXISTS idempotency_key text
    CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 8 AND 160),
  ADD COLUMN IF NOT EXISTS provider_mode text NOT NULL DEFAULT 'local_mailpit'
    CHECK (provider_mode IN ('local_mailpit', 'resend', 'simulated')),
  ADD COLUMN IF NOT EXISTS scheduled_for timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS lease_owner text CHECK (lease_owner IS NULL OR char_length(lease_owner) <= 120),
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS fencing_token integer NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN IF NOT EXISTS failure_code text CHECK (failure_code IS NULL OR char_length(failure_code) <= 80),
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS business_event_ref text CHECK (business_event_ref IS NULL OR char_length(business_event_ref) <= 160),
  ADD COLUMN IF NOT EXISTS render_context jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(render_context) = 'object');

CREATE UNIQUE INDEX IF NOT EXISTS email_deliveries_wedding_idempotency_uidx
  ON public.email_deliveries (wedding_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS email_deliveries_due_dispatch_idx
  ON public.email_deliveries (status, scheduled_for, next_retry_at)
  WHERE status IN ('queued', 'scheduled', 'temporarily_failed', 'processing');

CREATE INDEX IF NOT EXISTS email_deliveries_provider_msg_idx
  ON public.email_deliveries (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 4. Private `app_security.email_webhook_events` (dedup & ordering history)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_security.email_webhook_events (
  svix_id text PRIMARY KEY CHECK (char_length(svix_id) BETWEEN 4 AND 200),
  provider text NOT NULL DEFAULT 'resend' CHECK (provider IN ('resend')),
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 80),
  provider_message_id text CHECK (provider_message_id IS NULL OR char_length(provider_message_id) <= 200),
  delivery_id uuid REFERENCES public.email_deliveries(id) ON DELETE SET NULL,
  wedding_id uuid REFERENCES public.weddings(id) ON DELETE CASCADE,
  event_timestamp timestamptz NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL CHECK (
    outcome IN (
      'applied',
      'ignored_duplicate',
      'ignored_out_of_order',
      'ignored_unknown_message',
      'ignored_unsupported_event'
    )
  ),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '90 days'),
  CHECK (expires_at > processed_at)
);

CREATE INDEX IF NOT EXISTS email_webhook_events_expires_idx
  ON app_security.email_webhook_events (expires_at);

ALTER TABLE app_security.email_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.email_webhook_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.email_webhook_events
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager, email_dispatch_manager;

-- -----------------------------------------------------------------------------
-- 5. Private `app_security.email_suppressions` (wedding-scoped suppression list)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_security.email_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE CASCADE,
  email_normalized text NOT NULL CHECK (
    email_normalized = lower(btrim(email_normalized))
    AND email_normalized ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'
  ),
  reason text NOT NULL CHECK (reason IN ('hard_bounce', 'spam_complaint', 'invalid_address', 'manual_opt_out')),
  source_delivery_id uuid REFERENCES public.email_deliveries(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  UNIQUE (wedding_id, email_normalized)
);

CREATE INDEX IF NOT EXISTS email_suppressions_wedding_active_idx
  ON app_security.email_suppressions (wedding_id, email_normalized)
  WHERE active = true;

ALTER TABLE app_security.email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.email_suppressions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.email_suppressions
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager, email_dispatch_manager;

-- -----------------------------------------------------------------------------
-- 6. Internal helper: status rank for monotonic delivery state transitions
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.email_status_rank(p_status text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_status
    WHEN 'draft' THEN 0
    WHEN 'scheduled' THEN 10
    WHEN 'queued' THEN 20
    WHEN 'processing' THEN 30
    WHEN 'temporarily_failed' THEN 35
    WHEN 'unknown_outcome' THEN 40
    WHEN 'accepted' THEN 50
    WHEN 'sent' THEN 50
    WHEN 'delivered' THEN 70
    WHEN 'permanently_failed' THEN 80
    WHEN 'failed' THEN 80
    WHEN 'bounced' THEN 90
    WHEN 'complained' THEN 95
    WHEN 'cancelled' THEN 100
    ELSE 0
  END;
$$;

REVOKE ALL ON FUNCTION app_security.email_status_rank(text)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager, email_dispatch_manager;

-- -----------------------------------------------------------------------------
-- 7. RPC: `public.enqueue_communication_batch` (AAL2 + `communications.send`)
--    Atomically creates durable outbox rows with idempotency, tenant checks,
--    and suppression filtering.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enqueue_communication_batch(
  p_wedding_id uuid,
  p_kind text,
  p_subject text,
  p_audience text,
  p_recipients jsonb,
  p_idempotency_prefix text,
  p_provider_mode text DEFAULT 'local_mailpit',
  p_scheduled_for timestamptz DEFAULT NULL,
  p_reply_to_email text DEFAULT NULL,
  p_render_context jsonb DEFAULT '{}'::jsonb,
  p_actor_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_email text;
  v_actor_label text;
  v_batch_id uuid := gen_random_uuid();
  v_clean_subject text := left(btrim(COALESCE(p_subject, '')), 240);
  v_clean_prefix text := btrim(COALESCE(p_idempotency_prefix, ''));
  v_sched timestamptz := COALESCE(p_scheduled_for, now());
  v_initial_status text;
  v_rec jsonb;
  v_rec_count integer;
  v_hh_id uuid;
  v_inv_id uuid;
  v_email text;
  v_email_norm text;
  v_job_key text;
  v_existing_job public.email_deliveries%ROWTYPE;
  v_inserted_job public.email_deliveries%ROWTYPE;
  v_job_ids uuid[] := '{}'::uuid[];
  v_queued_count integer := 0;
  v_suppressed_count integer := 0;
  v_replay_count integer := 0;
  v_template_id uuid;
  v_template_version integer := 1;
  v_idx integer := 0;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'communications.send') THEN
    RAISE EXCEPTION 'Missing required permission: communications.send' USING ERRCODE = '42501';
  END IF;

  IF v_clean_subject = '' THEN
    RAISE EXCEPTION 'Email subject is required' USING ERRCODE = 'check_violation';
  END IF;

  IF char_length(v_clean_prefix) < 8 OR char_length(v_clean_prefix) > 120 THEN
    RAISE EXCEPTION 'Valid idempotency key (8..120 chars) is required' USING ERRCODE = 'check_violation';
  END IF;

  IF p_recipients IS NULL OR jsonb_typeof(p_recipients) <> 'array' THEN
    RAISE EXCEPTION 'Recipients must be a JSON array' USING ERRCODE = 'check_violation';
  END IF;

  v_rec_count := jsonb_array_length(p_recipients);
  IF v_rec_count < 1 OR v_rec_count > 100 THEN
    RAISE EXCEPTION 'Recipient batch must contain between 1 and 100 recipients' USING ERRCODE = 'check_violation';
  END IF;

  IF p_reply_to_email IS NOT NULL AND btrim(p_reply_to_email) <> '' AND p_reply_to_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Invalid reply-to email address' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor_id) THEN
    SELECT email INTO v_actor_email FROM auth.users WHERE id = v_actor_id;
    INSERT INTO public.profiles (id, email, full_name)
    VALUES (
      v_actor_id,
      COALESCE(v_actor_email, 'admin@local.invalid'),
      COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member')
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;
  v_actor_label := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');

  -- Look up active custom template if present
  SELECT id, version
    INTO v_template_id, v_template_version
    FROM public.email_templates
   WHERE wedding_id = p_wedding_id
     AND kind = p_kind
     AND is_active = true
   LIMIT 1;

  v_initial_status := CASE WHEN v_sched > (now() + interval '5 seconds') THEN 'scheduled' ELSE 'queued' END;

  -- Serialize idempotent batch creation per wedding
  PERFORM pg_advisory_xact_lock(hashtextextended('email_batch:' || p_wedding_id::text, 0));

  FOR v_rec IN SELECT value FROM jsonb_array_elements(p_recipients) LOOP
    v_idx := v_idx + 1;
    v_email := btrim(COALESCE(v_rec ->> 'email', ''));
    v_email_norm := lower(v_email);

    IF v_email = '' OR v_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
      RAISE EXCEPTION 'Recipient % has an invalid email address', v_idx USING ERRCODE = 'check_violation';
    END IF;

    v_hh_id := NULLIF(btrim(COALESCE(v_rec ->> 'householdId', '')), '')::uuid;
    v_inv_id := NULLIF(btrim(COALESCE(v_rec ->> 'invitationId', '')), '')::uuid;

    -- Cross-wedding household & invitation ownership check
    IF v_hh_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.households h WHERE h.id = v_hh_id AND h.wedding_id = p_wedding_id
      ) THEN
        RAISE EXCEPTION 'Recipient household does not belong to this wedding' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF v_inv_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.invitations i
         WHERE i.id = v_inv_id
           AND i.wedding_id = p_wedding_id
           AND (v_hh_id IS NULL OR i.household_id = v_hh_id)
           AND i.revoked_at IS NULL
           AND i.expires_at > now()
      ) THEN
        RAISE EXCEPTION 'Referenced invitation is revoked, expired, or belongs to another wedding' USING ERRCODE = '42501';
      END IF;
    END IF;

    -- Respect wedding-scoped recipient suppression (skip suppressed recipients safely)
    IF EXISTS (
      SELECT 1
        FROM app_security.email_suppressions s
       WHERE s.wedding_id = p_wedding_id
         AND s.email_normalized = v_email_norm
         AND s.active = true
    ) THEN
      v_suppressed_count := v_suppressed_count + 1;
      CONTINUE;
    END IF;

    v_job_key := left(v_clean_prefix || ':' || COALESCE(v_hh_id::text, v_email_norm), 160);

    SELECT *
      INTO v_existing_job
      FROM public.email_deliveries
     WHERE wedding_id = p_wedding_id
       AND idempotency_key = v_job_key
     LIMIT 1;

    IF FOUND THEN
      v_replay_count := v_replay_count + 1;
      v_job_ids := array_append(v_job_ids, v_existing_job.id);
      v_batch_id := v_existing_job.batch_id;
      CONTINUE;
    END IF;

    INSERT INTO public.email_deliveries (
      wedding_id,
      batch_id,
      household_id,
      invitation_id,
      kind,
      subject,
      recipient_email,
      reply_to_email,
      status,
      template_id,
      template_version,
      audience,
      idempotency_key,
      provider_mode,
      scheduled_for,
      render_context,
      created_by
    )
    VALUES (
      p_wedding_id,
      v_batch_id,
      v_hh_id,
      v_inv_id,
      p_kind,
      v_clean_subject,
      v_email,
      NULLIF(btrim(COALESCE(p_reply_to_email, '')), ''),
      v_initial_status,
      v_template_id,
      COALESCE(v_template_version, 1),
      p_audience,
      v_job_key,
      p_provider_mode,
      v_sched,
      COALESCE(p_render_context, '{}'::jsonb),
      v_actor_id
    )
    RETURNING * INTO v_inserted_job;

    v_queued_count := v_queued_count + 1;
    v_job_ids := array_append(v_job_ids, v_inserted_job.id);
  END LOOP;

  IF v_queued_count > 0 THEN
    INSERT INTO public.audit_logs (
      wedding_id,
      event_type,
      actor_kind,
      actor_id,
      actor_name,
      summary,
      metadata
    )
    VALUES (
      p_wedding_id,
      CASE WHEN v_initial_status = 'scheduled' THEN 'communication.scheduled' ELSE 'communication.queued' END,
      'user',
      v_actor_id,
      v_actor_label,
      format('%s %s (%s %s)',
        CASE WHEN v_initial_status = 'scheduled' THEN 'Scheduled' ELSE 'Queued' END,
        v_clean_subject,
        v_queued_count,
        CASE WHEN v_queued_count = 1 THEN 'recipient' ELSE 'recipients' END
      ),
      jsonb_build_object(
        'batchId', v_batch_id,
        'kind', p_kind,
        'audience', p_audience,
        'queuedCount', v_queued_count,
        'suppressedCount', v_suppressed_count,
        'scheduledFor', v_sched,
        'requestId', p_request_id
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'batchId', v_batch_id,
    'status', v_initial_status,
    'scheduledFor', v_sched,
    'queuedCount', v_queued_count,
    'suppressedCount', v_suppressed_count,
    'idempotentReplay', (v_queued_count = 0 AND v_replay_count > 0),
    'jobIds', to_jsonb(v_job_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_communication_batch(uuid, text, text, text, jsonb, text, text, timestamptz, text, jsonb, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager, email_dispatch_manager;
GRANT EXECUTE ON FUNCTION public.enqueue_communication_batch(uuid, text, text, text, jsonb, text, text, timestamptz, text, jsonb, text, text)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. RPC: `public.enqueue_rsvp_confirmation_outbox`
--    Transactional outbox helper for RSVP confirmations / updates (deduped by
--    revision idempotency key; never leaks dietary notes or raw tokens).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enqueue_rsvp_confirmation_outbox(
  p_wedding_id uuid,
  p_household_id uuid,
  p_invitation_id uuid,
  p_recipient_email text,
  p_kind text,
  p_subject text,
  p_idempotency_key text,
  p_provider_mode text DEFAULT 'local_mailpit',
  p_business_event_ref text DEFAULT NULL,
  p_render_context jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email text := btrim(COALESCE(p_recipient_email, ''));
  v_email_norm text := lower(v_email);
  v_existing public.email_deliveries%ROWTYPE;
  v_inserted public.email_deliveries%ROWTYPE;
BEGIN
  IF p_kind NOT IN ('rsvp_confirmation', 'rsvp_update', 'owner_rsvp_alert') THEN
    RAISE EXCEPTION 'Invalid RSVP notification kind' USING ERRCODE = 'check_violation';
  END IF;

  IF v_email = '' OR v_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RETURN jsonb_build_object('queued', false, 'reason', 'invalid_or_missing_email');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.households h WHERE h.id = p_household_id AND h.wedding_id = p_wedding_id
  ) THEN
    RAISE EXCEPTION 'Household does not belong to wedding' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM app_security.email_suppressions s
     WHERE s.wedding_id = p_wedding_id
       AND s.email_normalized = v_email_norm
       AND s.active = true
  ) THEN
    RETURN jsonb_build_object('queued', false, 'reason', 'suppressed');
  END IF;

  SELECT *
    INTO v_existing
    FROM public.email_deliveries
   WHERE wedding_id = p_wedding_id
     AND idempotency_key = p_idempotency_key
   LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'queued', false,
      'idempotentReplay', true,
      'deliveryId', v_existing.id,
      'status', v_existing.status
    );
  END IF;

  INSERT INTO public.email_deliveries (
    wedding_id,
    household_id,
    invitation_id,
    kind,
    subject,
    recipient_email,
    status,
    audience,
    idempotency_key,
    provider_mode,
    scheduled_for,
    business_event_ref,
    render_context
  )
  VALUES (
    p_wedding_id,
    p_household_id,
    p_invitation_id,
    p_kind,
    left(btrim(p_subject), 240),
    v_email,
    'queued',
    'system',
    p_idempotency_key,
    p_provider_mode,
    now(),
    p_business_event_ref,
    COALESCE(p_render_context, '{}'::jsonb)
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'queued', true,
    'idempotentReplay', false,
    'deliveryId', v_inserted.id,
    'status', v_inserted.status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_rsvp_confirmation_outbox(uuid, uuid, uuid, text, text, text, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT EXECUTE ON FUNCTION public.enqueue_rsvp_confirmation_outbox(uuid, uuid, uuid, text, text, text, text, text, text, jsonb)
  TO guest_access_manager, email_dispatch_manager, service_role;

-- -----------------------------------------------------------------------------
-- 9. RPC: `public.cancel_scheduled_communication` (AAL2 + `communications.send`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_scheduled_communication(
  p_wedding_id uuid,
  p_target_id uuid,
  p_actor_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_cancelled_count integer := 0;
  v_total_matching integer := 0;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'communications.send') THEN
    RAISE EXCEPTION 'Missing required permission: communications.send' USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_total_matching
    FROM public.email_deliveries
   WHERE wedding_id = p_wedding_id
     AND (id = p_target_id OR batch_id = p_target_id);

  IF v_total_matching = 0 THEN
    RAISE EXCEPTION 'Communication not found in this wedding' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.email_deliveries
     SET status = 'cancelled',
         cancelled_at = now(),
         updated_at = now(),
         version = version + 1
   WHERE wedding_id = p_wedding_id
     AND (id = p_target_id OR batch_id = p_target_id)
     AND status IN ('draft', 'scheduled', 'queued', 'temporarily_failed');

  GET DIAGNOSTICS v_cancelled_count = ROW_COUNT;

  IF v_cancelled_count = 0 THEN
    RAISE EXCEPTION 'Communication can no longer be cancelled because it is already processing or completed'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'communication.cancelled',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    format('Cancelled %s scheduled/queued %s', v_cancelled_count, CASE WHEN v_cancelled_count = 1 THEN 'email' ELSE 'emails' END),
    jsonb_build_object(
      'targetId', p_target_id,
      'cancelledCount', v_cancelled_count,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'targetId', p_target_id,
    'cancelledCount', v_cancelled_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_scheduled_communication(uuid, uuid, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager, email_dispatch_manager;
GRANT EXECUTE ON FUNCTION public.cancel_scheduled_communication(uuid, uuid, text, text)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 10. RPC: `public.retry_failed_communication` (AAL2 + `communications.send`)
--     Explicitly blocks blind retries on `unknown_outcome`, `delivered`,
--     `bounced`, `complained`, `cancelled`, or suppressed recipients.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.retry_failed_communication(
  p_wedding_id uuid,
  p_delivery_id uuid,
  p_actor_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_job public.email_deliveries%ROWTYPE;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'communications.send') THEN
    RAISE EXCEPTION 'Missing required permission: communications.send' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_job
    FROM public.email_deliveries
   WHERE wedding_id = p_wedding_id
     AND id = p_delivery_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Email delivery job not found in this wedding' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status = 'unknown_outcome' THEN
    RAISE EXCEPTION 'Cannot blindly retry a delivery whose provider outcome is unknown. Verify provider logs before creating a new send.'
      USING ERRCODE = '40001';
  END IF;

  IF v_job.status NOT IN ('temporarily_failed', 'permanently_failed', 'failed') THEN
    RAISE EXCEPTION 'Only failed email jobs can be retried (current status: %)', v_job.status
      USING ERRCODE = '40001';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM app_security.email_suppressions s
     WHERE s.wedding_id = p_wedding_id
       AND s.email_normalized = lower(btrim(v_job.recipient_email))
       AND s.active = true
  ) THEN
    RAISE EXCEPTION 'Recipient email is suppressed due to a prior bounce or complaint'
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.email_deliveries
     SET status = 'queued',
         scheduled_for = now(),
         next_retry_at = NULL,
         attempt_count = 0,
         lease_owner = NULL,
         lease_expires_at = NULL,
         failure_code = NULL,
         error_reason = NULL,
         updated_at = now(),
         version = version + 1
   WHERE id = v_job.id
     AND wedding_id = p_wedding_id
   RETURNING * INTO v_job;

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    household_id,
    invitation_id,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'communication.retried',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    v_job.household_id,
    v_job.invitation_id,
    format('Re-queued failed %s email for delivery', v_job.kind),
    jsonb_build_object(
      'deliveryId', v_job.id,
      'kind', v_job.kind,
      'version', v_job.version,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'deliveryId', v_job.id,
    'status', v_job.status,
    'version', v_job.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.retry_failed_communication(uuid, uuid, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager, email_dispatch_manager;
GRANT EXECUTE ON FUNCTION public.retry_failed_communication(uuid, uuid, text, text)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 11. RPC: `public.upsert_wedding_email_template` (AAL2 + `communications.send` | `website.edit`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_wedding_email_template(
  p_wedding_id uuid,
  p_kind text,
  p_subject_template text,
  p_body_template text,
  p_actor_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_email text;
  v_tpl public.email_templates%ROWTYPE;
BEGIN
  IF v_actor_id IS NULL OR NOT (
    app_security.has_permission(p_wedding_id, 'communications.send')
    OR app_security.has_permission(p_wedding_id, 'website.edit')
  ) THEN
    RAISE EXCEPTION 'Missing required permission to edit email templates' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor_id) THEN
    SELECT email INTO v_actor_email FROM auth.users WHERE id = v_actor_id;
    INSERT INTO public.profiles (id, email, full_name)
    VALUES (
      v_actor_id,
      COALESCE(v_actor_email, 'admin@local.invalid'),
      COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member')
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  INSERT INTO public.email_templates (
    wedding_id,
    kind,
    subject_template,
    body_template,
    version,
    updated_by
  )
  VALUES (
    p_wedding_id,
    p_kind,
    btrim(p_subject_template),
    btrim(p_body_template),
    1,
    v_actor_id
  )
  ON CONFLICT (wedding_id, kind) DO UPDATE
    SET subject_template = EXCLUDED.subject_template,
        body_template = EXCLUDED.body_template,
        version = public.email_templates.version + 1,
        updated_by = v_actor_id,
        updated_at = now()
  RETURNING * INTO v_tpl;

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'communication.template_updated',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    format('Updated %s email template (v%s)', v_tpl.kind, v_tpl.version),
    jsonb_build_object(
      'templateId', v_tpl.id,
      'kind', v_tpl.kind,
      'version', v_tpl.version,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'id', v_tpl.id,
    'kind', v_tpl.kind,
    'subjectTemplate', v_tpl.subject_template,
    'bodyTemplate', v_tpl.body_template,
    'version', v_tpl.version,
    'updatedAt', v_tpl.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_wedding_email_template(uuid, text, text, text, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager, email_dispatch_manager;
GRANT EXECUTE ON FUNCTION public.upsert_wedding_email_template(uuid, text, text, text, text, text)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 12. RPC: `public.claim_due_email_jobs` (`email_dispatch_manager` ONLY!)
--     Transactional `FOR UPDATE SKIP LOCKED` job claimer with bounded leases
--     and fencing tokens. Expired leases beyond `max_attempts` transition to
--     `unknown_outcome` rather than resending blindly.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_email_jobs(
  p_worker_id text,
  p_batch_size integer DEFAULT 10,
  p_lease_seconds integer DEFAULT 60,
  p_wedding_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch integer := LEAST(50, GREATEST(1, COALESCE(p_batch_size, 10)));
  v_lease integer := LEAST(300, GREATEST(10, COALESCE(p_lease_seconds, 60)));
  v_worker text := left(btrim(COALESCE(p_worker_id, 'worker')), 120);
  v_claimed jsonb := '[]'::jsonb;
  v_rec RECORD;
BEGIN
  -- 1. Any expired lease that already exhausted max_attempts transitions to `unknown_outcome`
  UPDATE public.email_deliveries
     SET status = 'unknown_outcome',
         failure_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
         error_reason = 'Processing lease expired after maximum attempts; provider outcome must be reconciled.',
         lease_owner = NULL,
         lease_expires_at = NULL,
         updated_at = now(),
         version = version + 1
   WHERE status = 'processing'
     AND lease_expires_at <= now()
     AND attempt_count >= max_attempts
     AND (p_wedding_id IS NULL OR wedding_id = p_wedding_id);

  -- 2. Atomically claim due queued, scheduled, retry-ready, or recoverable expired-lease jobs
  FOR v_rec IN
    SELECT d.id
      FROM public.email_deliveries d
     WHERE (p_wedding_id IS NULL OR d.wedding_id = p_wedding_id)
       AND (
         (d.status IN ('queued', 'scheduled') AND d.scheduled_for <= now())
         OR (d.status = 'temporarily_failed' AND COALESCE(d.next_retry_at, now()) <= now() AND d.attempt_count < d.max_attempts)
         OR (d.status = 'processing' AND d.lease_expires_at <= now() AND d.attempt_count < d.max_attempts)
       )
     ORDER BY d.scheduled_for ASC, d.created_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT v_batch
  LOOP
    UPDATE public.email_deliveries d
       SET status = 'processing',
           lease_owner = v_worker,
           lease_expires_at = now() + make_interval(secs => v_lease),
           fencing_token = d.fencing_token + 1,
           attempt_count = d.attempt_count + 1,
           updated_at = now(),
           version = d.version + 1
     WHERE d.id = v_rec.id;

    v_claimed := v_claimed || (
      SELECT jsonb_build_object(
        'id', d.id,
        'weddingId', d.wedding_id,
        'batchId', d.batch_id,
        'householdId', d.household_id,
        'invitationId', d.invitation_id,
        'kind', d.kind,
        'audience', d.audience,
        'subject', d.subject,
        'recipientEmail', d.recipient_email,
        'replyToEmail', d.reply_to_email,
        'idempotencyKey', d.idempotency_key,
        'providerMode', d.provider_mode,
        'attemptCount', d.attempt_count,
        'maxAttempts', d.max_attempts,
        'fencingToken', d.fencing_token,
        'scheduledFor', d.scheduled_for,
        'createdAt', d.created_at,
        'renderContext', d.render_context,
        'suppressed', EXISTS (
          SELECT 1
            FROM app_security.email_suppressions s
           WHERE s.wedding_id = d.wedding_id
             AND s.email_normalized = lower(btrim(d.recipient_email))
             AND s.active = true
        ),
        'householdHasRsvp', CASE
          WHEN d.household_id IS NOT NULL THEN EXISTS (
            SELECT 1 FROM public.rsvps r WHERE r.wedding_id = d.wedding_id AND r.household_id = d.household_id
          )
          ELSE false
        END,
        'invitationValid', CASE
          WHEN d.invitation_id IS NOT NULL THEN EXISTS (
            SELECT 1
              FROM public.invitations i
             WHERE i.id = d.invitation_id
               AND i.wedding_id = d.wedding_id
               AND i.revoked_at IS NULL
               AND i.expires_at > now()
          )
          ELSE true
        END,
        'invitationCiphertext', CASE
          WHEN d.invitation_id IS NOT NULL THEN (
            SELECT encode(i.token_ciphertext, 'base64')
              FROM public.invitations i
             WHERE i.id = d.invitation_id AND i.wedding_id = d.wedding_id
          )
          ELSE NULL
        END,
        'invitationNonce', CASE
          WHEN d.invitation_id IS NOT NULL THEN (
            SELECT encode(i.token_nonce, 'base64')
              FROM public.invitations i
             WHERE i.id = d.invitation_id AND i.wedding_id = d.wedding_id
          )
          ELSE NULL
        END,
        'invitationKeyVersion', CASE
          WHEN d.invitation_id IS NOT NULL THEN (
            SELECT i.key_version
              FROM public.invitations i
             WHERE i.id = d.invitation_id AND i.wedding_id = d.wedding_id
          )
          ELSE NULL
        END,
        'householdName', (
          SELECT h.name FROM public.households h WHERE h.id = d.household_id AND h.wedding_id = d.wedding_id
        ),
        'householdSalutation', (
          SELECT h.salutation FROM public.households h WHERE h.id = d.household_id AND h.wedding_id = d.wedding_id
        ),
        'coupleNames', (
          SELECT w.partner_one_first_name || ' & ' || w.partner_two_first_name
            FROM public.weddings w WHERE w.id = d.wedding_id
        ),
        'weddingCity', (
          SELECT w.city FROM public.weddings w WHERE w.id = d.wedding_id
        ),
        'weddingTimeZone', (
          SELECT w.time_zone FROM public.weddings w WHERE w.id = d.wedding_id
        ),
        'rsvpDeadline', (
          SELECT ws.rsvp_deadline FROM public.wedding_settings ws WHERE ws.wedding_id = d.wedding_id
        ),
        'customTemplateSubject', (
          SELECT t.subject_template FROM public.email_templates t WHERE t.id = d.template_id AND t.wedding_id = d.wedding_id
        ),
        'customTemplateBody', (
          SELECT t.body_template FROM public.email_templates t WHERE t.id = d.template_id AND t.wedding_id = d.wedding_id
        )
      )
      FROM public.email_deliveries d
      WHERE d.id = v_rec.id
    );
  END LOOP;

  RETURN v_claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_email_jobs(text, integer, integer, uuid)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.claim_due_email_jobs(text, integer, integer, uuid)
  TO email_dispatch_manager, service_role;

-- -----------------------------------------------------------------------------
-- 13. RPC: `public.complete_email_job_attempt` (`email_dispatch_manager` ONLY!)
--     Fenced atomic state transition after provider call.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_email_job_attempt(
  p_delivery_id uuid,
  p_fencing_token integer,
  p_next_status text,
  p_provider_message_id text DEFAULT NULL,
  p_failure_code text DEFAULT NULL,
  p_error_reason text DEFAULT NULL,
  p_next_retry_at timestamptz DEFAULT NULL,
  p_provider_mode text DEFAULT 'local_mailpit'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job public.email_deliveries%ROWTYPE;
BEGIN
  IF p_next_status NOT IN (
    'accepted', 'sent', 'delivered', 'temporarily_failed', 'permanently_failed',
    'bounced', 'complained', 'cancelled', 'unknown_outcome'
  ) THEN
    RAISE EXCEPTION 'Invalid target email job status: %', p_next_status USING ERRCODE = 'check_violation';
  END IF;

  SELECT *
    INTO v_job
    FROM public.email_deliveries
   WHERE id = p_delivery_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Email delivery job not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'processing' OR v_job.fencing_token <> p_fencing_token THEN
    RAISE EXCEPTION 'Stale fencing token or job is no longer in processing state' USING ERRCODE = '40001';
  END IF;

  UPDATE public.email_deliveries
     SET status = p_next_status,
         provider_message_id = COALESCE(NULLIF(btrim(COALESCE(p_provider_message_id, '')), ''), provider_message_id),
         provider_mode = COALESCE(NULLIF(btrim(COALESCE(p_provider_mode, '')), ''), provider_mode),
         failure_code = NULLIF(left(btrim(COALESCE(p_failure_code, '')), 80), ''),
         error_reason = NULLIF(left(btrim(COALESCE(p_error_reason, '')), 500), ''),
         next_retry_at = CASE WHEN p_next_status = 'temporarily_failed' THEN p_next_retry_at ELSE NULL END,
         sent_at = CASE WHEN p_next_status IN ('accepted', 'sent', 'delivered') THEN COALESCE(sent_at, now()) ELSE sent_at END,
         delivered_at = CASE WHEN p_next_status = 'delivered' THEN COALESCE(delivered_at, now()) ELSE delivered_at END,
         bounced_at = CASE WHEN p_next_status = 'bounced' THEN COALESCE(bounced_at, now()) ELSE bounced_at END,
         cancelled_at = CASE WHEN p_next_status = 'cancelled' THEN COALESCE(cancelled_at, now()) ELSE cancelled_at END,
         completed_at = CASE
           WHEN p_next_status IN ('accepted', 'sent', 'delivered', 'permanently_failed', 'bounced', 'complained', 'cancelled', 'unknown_outcome')
           THEN now() ELSE completed_at
         END,
         lease_owner = NULL,
         lease_expires_at = NULL,
         updated_at = now(),
         version = version + 1
   WHERE id = v_job.id
   RETURNING * INTO v_job;

  -- Synchronize invitation status truthfully when invitation email is accepted/delivered or fails permanently
  IF v_job.invitation_id IS NOT NULL THEN
    IF p_next_status IN ('accepted', 'sent', 'delivered') THEN
      UPDATE public.invitations
         SET sent_at = COALESCE(sent_at, now()),
             last_reminder_at = CASE WHEN v_job.kind IN ('invitation_reminder', 'rsvp_deadline', 'wedding_week') THEN now() ELSE last_reminder_at END,
             delivery_mode = CASE WHEN v_job.provider_mode = 'local_mailpit' THEN 'local_mailpit' ELSE delivery_mode END,
             status = CASE WHEN status IN ('not_sent', 'delivery_failed') THEN 'sent' ELSE status END
       WHERE id = v_job.invitation_id
         AND wedding_id = v_job.wedding_id
         AND revoked_at IS NULL;
    ELSIF p_next_status IN ('permanently_failed', 'bounced') THEN
      UPDATE public.invitations
         SET status = CASE WHEN status IN ('not_sent', 'sent') THEN 'delivery_failed' ELSE status END
       WHERE id = v_job.invitation_id
         AND wedding_id = v_job.wedding_id
         AND revoked_at IS NULL;
    END IF;
  END IF;

  -- Suppress hard bounces / complaints / invalid addresses per wedding
  IF p_next_status IN ('bounced', 'complained') OR (p_next_status = 'permanently_failed' AND p_failure_code = 'INVALID_RECIPIENT') THEN
    INSERT INTO app_security.email_suppressions (
      wedding_id, email_normalized, reason, source_delivery_id, active
    )
    VALUES (
      v_job.wedding_id,
      lower(btrim(v_job.recipient_email)),
      CASE
        WHEN p_next_status = 'complained' THEN 'spam_complaint'
        WHEN p_next_status = 'bounced' THEN 'hard_bounce'
        ELSE 'invalid_address'
      END,
      v_job.id,
      true
    )
    ON CONFLICT (wedding_id, email_normalized) DO UPDATE
      SET reason = EXCLUDED.reason,
          source_delivery_id = EXCLUDED.source_delivery_id,
          active = true,
          lifted_at = NULL;
  END IF;

  IF p_next_status IN ('permanently_failed', 'bounced', 'complained', 'unknown_outcome') THEN
    INSERT INTO public.audit_logs (
      wedding_id,
      event_type,
      actor_kind,
      actor_name,
      household_id,
      invitation_id,
      summary,
      metadata
    )
    VALUES (
      v_job.wedding_id,
      CASE
        WHEN p_next_status = 'bounced' THEN 'communication.bounced'
        WHEN p_next_status = 'complained' THEN 'communication.complained'
        WHEN p_next_status = 'unknown_outcome' THEN 'communication.unknown_outcome'
        ELSE 'communication.failed'
      END,
      'system',
      'Email Dispatcher',
      v_job.household_id,
      v_job.invitation_id,
      format('Email %s transitioned to %s (%s)', v_job.kind, p_next_status, COALESCE(v_job.failure_code, 'provider')),
      jsonb_build_object(
        'deliveryId', v_job.id,
        'kind', v_job.kind,
        'status', p_next_status,
        'failureCode', v_job.failure_code,
        'attemptCount', v_job.attempt_count
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'deliveryId', v_job.id,
    'status', v_job.status,
    'attemptCount', v_job.attempt_count,
    'version', v_job.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_email_job_attempt(uuid, integer, text, text, text, text, timestamptz, text)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.complete_email_job_attempt(uuid, integer, text, text, text, text, timestamptz, text)
  TO email_dispatch_manager, service_role;

-- -----------------------------------------------------------------------------
-- 14. RPC: `public.record_resend_webhook_event` (`email_dispatch_manager` ONLY!)
--     Deduplicates by `svix_id`, resolves delivery solely via stored
--     `provider_message_id`, and rejects out-of-order status downgrades.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_resend_webhook_event(
  p_svix_id text,
  p_event_type text,
  p_provider_message_id text,
  p_event_timestamp timestamptz,
  p_failure_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job public.email_deliveries%ROWTYPE;
  v_target_status text;
  v_outcome text;
  v_existing_outcome text;
BEGIN
  IF btrim(COALESCE(p_svix_id, '')) = '' THEN
    RAISE EXCEPTION 'svix_id is required' USING ERRCODE = 'check_violation';
  END IF;

  -- Bounded retention cleanup of expired webhook event logs
  DELETE FROM app_security.email_webhook_events WHERE expires_at < now();

  -- 1. Idempotent deduplication by `svix_id`
  SELECT outcome
    INTO v_existing_outcome
    FROM app_security.email_webhook_events
   WHERE svix_id = p_svix_id;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'svixId', p_svix_id,
      'outcome', 'ignored_duplicate',
      'originalOutcome', v_existing_outcome
    );
  END IF;

  -- 2. Map supported Resend webhook event types
  v_target_status := CASE p_event_type
    WHEN 'email.sent' THEN 'accepted'
    WHEN 'email.delivered' THEN 'delivered'
    WHEN 'email.delivery_delayed' THEN 'temporarily_failed'
    WHEN 'email.bounced' THEN 'bounced'
    WHEN 'email.complained' THEN 'complained'
    ELSE NULL
  END;

  IF v_target_status IS NULL THEN
    INSERT INTO app_security.email_webhook_events (
      svix_id, event_type, provider_message_id, event_timestamp, outcome
    )
    VALUES (
      p_svix_id, p_event_type, NULLIF(btrim(COALESCE(p_provider_message_id, '')), ''), COALESCE(p_event_timestamp, now()), 'ignored_unsupported_event'
    );
    RETURN jsonb_build_object('svixId', p_svix_id, 'outcome', 'ignored_unsupported_event');
  END IF;

  -- 3. Associate strictly via authoritative stored `provider_message_id`
  SELECT *
    INTO v_job
    FROM public.email_deliveries
   WHERE provider_message_id = p_provider_message_id
   FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO app_security.email_webhook_events (
      svix_id, event_type, provider_message_id, event_timestamp, outcome
    )
    VALUES (
      p_svix_id, p_event_type, p_provider_message_id, COALESCE(p_event_timestamp, now()), 'ignored_unknown_message'
    );
    RETURN jsonb_build_object('svixId', p_svix_id, 'outcome', 'ignored_unknown_message');
  END IF;

  -- 4. Guard against out-of-order events overwriting newer authoritative states
  IF app_security.email_status_rank(v_target_status) <= app_security.email_status_rank(v_job.status)
     AND NOT (v_job.status = 'unknown_outcome' AND v_target_status IN ('accepted', 'delivered', 'bounced', 'complained')) THEN
    v_outcome := 'ignored_out_of_order';
    INSERT INTO app_security.email_webhook_events (
      svix_id, event_type, provider_message_id, delivery_id, wedding_id, event_timestamp, outcome
    )
    VALUES (
      p_svix_id, p_event_type, p_provider_message_id, v_job.id, v_job.wedding_id, COALESCE(p_event_timestamp, now()), v_outcome
    );
    RETURN jsonb_build_object(
      'svixId', p_svix_id,
      'deliveryId', v_job.id,
      'currentStatus', v_job.status,
      'outcome', v_outcome
    );
  END IF;

  -- 5. Apply authoritative status update
  UPDATE public.email_deliveries
     SET status = v_target_status,
         sent_at = CASE WHEN v_target_status IN ('accepted', 'delivered') THEN COALESCE(sent_at, p_event_timestamp, now()) ELSE sent_at END,
         delivered_at = CASE WHEN v_target_status = 'delivered' THEN COALESCE(delivered_at, p_event_timestamp, now()) ELSE delivered_at END,
         bounced_at = CASE WHEN v_target_status = 'bounced' THEN COALESCE(bounced_at, p_event_timestamp, now()) ELSE bounced_at END,
         error_reason = CASE WHEN p_failure_reason IS NOT NULL THEN left(btrim(p_failure_reason), 500) ELSE error_reason END,
         completed_at = CASE WHEN v_target_status IN ('delivered', 'bounced', 'complained') THEN COALESCE(completed_at, now()) ELSE completed_at END,
         updated_at = now(),
         version = version + 1
   WHERE id = v_job.id
   RETURNING * INTO v_job;

  -- Update invitation failure status & wedding-scoped suppression on bounce/complaint
  IF v_target_status IN ('bounced', 'complained') THEN
    IF v_job.invitation_id IS NOT NULL THEN
      UPDATE public.invitations
         SET status = CASE WHEN status IN ('not_sent', 'sent') THEN 'delivery_failed' ELSE status END
       WHERE id = v_job.invitation_id
         AND wedding_id = v_job.wedding_id
         AND revoked_at IS NULL;
    END IF;

    INSERT INTO app_security.email_suppressions (
      wedding_id, email_normalized, reason, source_delivery_id, active
    )
    VALUES (
      v_job.wedding_id,
      lower(btrim(v_job.recipient_email)),
      CASE WHEN v_target_status = 'complained' THEN 'spam_complaint' ELSE 'hard_bounce' END,
      v_job.id,
      true
    )
    ON CONFLICT (wedding_id, email_normalized) DO UPDATE
      SET reason = EXCLUDED.reason,
          source_delivery_id = EXCLUDED.source_delivery_id,
          active = true,
          lifted_at = NULL;
  END IF;

  INSERT INTO app_security.email_webhook_events (
    svix_id, event_type, provider_message_id, delivery_id, wedding_id, event_timestamp, outcome
  )
  VALUES (
    p_svix_id, p_event_type, p_provider_message_id, v_job.id, v_job.wedding_id, COALESCE(p_event_timestamp, now()), 'applied'
  );

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_name,
    household_id,
    invitation_id,
    summary,
    metadata
  )
  VALUES (
    v_job.wedding_id,
    'communication.webhook_' || v_target_status,
    'system',
    'Resend Webhook',
    v_job.household_id,
    v_job.invitation_id,
    format('Provider webhook confirmed %s (%s)', v_target_status, p_event_type),
    jsonb_build_object(
      'svixId', p_svix_id,
      'deliveryId', v_job.id,
      'eventType', p_event_type,
      'status', v_target_status
    )
  );

  RETURN jsonb_build_object(
    'svixId', p_svix_id,
    'deliveryId', v_job.id,
    'weddingId', v_job.wedding_id,
    'status', v_job.status,
    'outcome', 'applied'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_resend_webhook_event(text, text, text, timestamptz, text)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.record_resend_webhook_event(text, text, text, timestamptz, text)
  TO email_dispatch_manager, service_role;

-- -----------------------------------------------------------------------------
-- 15. RPCs: Wedding-scoped suppression management (`communications.send`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_wedding_suppressions(
  p_wedding_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT app_security.has_permission(p_wedding_id, 'communications.send') THEN
    RAISE EXCEPTION 'Missing required permission: communications.send' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'email', s.email_normalized,
          'reason', s.reason,
          'active', s.active,
          'createdAt', s.created_at,
          'liftedAt', s.lifted_at
        )
        ORDER BY s.created_at DESC
      )
      FROM app_security.email_suppressions s
      WHERE s.wedding_id = p_wedding_id
        AND s.active = true
    ),
    '[]'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public.list_wedding_suppressions(uuid)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager, email_dispatch_manager;
GRANT EXECUTE ON FUNCTION public.list_wedding_suppressions(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.lift_wedding_suppression(
  p_wedding_id uuid,
  p_email text,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_norm text := lower(btrim(COALESCE(p_email, '')));
  v_updated integer := 0;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'communications.send') THEN
    RAISE EXCEPTION 'Missing required permission: communications.send' USING ERRCODE = '42501';
  END IF;

  UPDATE app_security.email_suppressions
     SET active = false,
         lifted_at = now()
   WHERE wedding_id = p_wedding_id
     AND email_normalized = v_norm
     AND active = true;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated > 0 THEN
    INSERT INTO public.audit_logs (
      wedding_id, event_type, actor_kind, actor_id, actor_name, summary, metadata
    )
    VALUES (
      p_wedding_id,
      'communication.suppression_lifted',
      'user',
      v_actor_id,
      COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
      'Lifted recipient email suppression after address review',
      jsonb_build_object('liftedCount', v_updated)
    );
  END IF;

  RETURN jsonb_build_object('lifted', v_updated > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.lift_wedding_suppression(uuid, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager, email_dispatch_manager;
GRANT EXECUTE ON FUNCTION public.lift_wedding_suppression(uuid, text, text)
  TO authenticated, service_role;
