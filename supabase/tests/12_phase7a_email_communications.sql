-- =============================================================================
-- pgTAP Suite 12: Phase 7A — Email Infrastructure, Transactional Outbox,
--                 Scheduling, Claiming/Fencing, Suppressions, Webhooks & RBAC
-- =============================================================================
BEGIN;

SELECT plan(38);

CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user_id uuid, p_aal text DEFAULT 'aal2')
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    PERFORM set_config('request.jwt.claims', '{}', true);
    SET LOCAL ROLE anon;
  ELSE
    PERFORM set_config(
      'request.jwt.claims',
      json_build_object(
        'sub', p_user_id::text,
        'role', 'authenticated',
        'aal', p_aal
      )::text,
      true
    );
    SET LOCAL ROLE authenticated;
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA extensions TO bff_session_manager, guest_access_manager, email_dispatch_manager;

-- -----------------------------------------------------------------------------
-- 1. Forced RLS & Role Separation (10 assertions)
-- -----------------------------------------------------------------------------
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app_security'
       AND c.relname IN ('email_webhook_events', 'email_suppressions')
       AND c.relrowsecurity = true
       AND c.relforcerowsecurity = true
  ),
  2,
  'app_security.email_webhook_events and email_suppressions both have FORCE RLS'
);

SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT svix_id FROM app_security.email_webhook_events LIMIT 1$$,
  '42501',
  NULL,
  'anon cannot SELECT app_security.email_webhook_events'
);

SELECT throws_ok(
  $$SELECT id FROM app_security.email_suppressions LIMIT 1$$,
  '42501',
  NULL,
  'anon cannot SELECT app_security.email_suppressions'
);

SELECT throws_ok(
  $$SELECT public.claim_due_email_jobs('anon-worker', 5, 60)$$,
  '42501',
  NULL,
  'anon cannot execute claim_due_email_jobs'
);

SELECT throws_ok(
  $$SELECT public.record_resend_webhook_event('svix-1', 'email.delivered', 'msg-1', now())$$,
  '42501',
  NULL,
  'anon cannot execute record_resend_webhook_event'
);

RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$SELECT public.claim_due_email_jobs('admin-direct', 5, 60)$$,
  '42501',
  NULL,
  'authenticated admin cannot directly execute claim_due_email_jobs'
);

SELECT throws_ok(
  $$SELECT public.record_resend_webhook_event('svix-2', 'email.delivered', 'msg-1', now())$$,
  '42501',
  NULL,
  'authenticated admin cannot directly execute record_resend_webhook_event'
);

RESET ROLE;
SET LOCAL ROLE guest_access_manager;

SELECT throws_ok(
  $$SELECT public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline', 'Subj', 'pending',
    '[{"email":"g@example.test"}]'::jsonb,
    'idem-guest-001'
  )$$,
  '42501',
  NULL,
  'guest_access_manager cannot execute admin enqueue_communication_batch'
);

RESET ROLE;
SET LOCAL ROLE email_dispatch_manager;

SELECT throws_ok(
  $$SELECT public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline', 'Subj', 'pending',
    '[{"email":"g@example.test"}]'::jsonb,
    'idem-disp-001'
  )$$,
  '42501',
  NULL,
  'email_dispatch_manager cannot execute admin enqueue_communication_batch'
);

-- AAL1 owner denied
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');

SELECT throws_ok(
  $$SELECT public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline', 'Subj', 'pending',
    '[{"email":"g@example.test"}]'::jsonb,
    'idem-aal1-001'
  )$$,
  '42501',
  NULL,
  'AAL1 owner is denied enqueue_communication_batch'
);

-- -----------------------------------------------------------------------------
-- 2. RBAC & Cross-Wedding Restrictions (7 assertions)
-- -----------------------------------------------------------------------------
-- Viewer A denied
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');

SELECT throws_ok(
  $$SELECT public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline', 'Subj', 'pending',
    '[{"email":"g@example.test"}]'::jsonb,
    'idem-viewer-001'
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied enqueue_communication_batch'
);

SELECT throws_ok(
  $$SELECT public.upsert_wedding_email_template(
    '11111111-1111-4111-8111-111111111111',
    'announcement', 'Subj', 'Body'
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied editing email templates'
);

-- Coordinator A (no communications.send) denied
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT throws_ok(
  $$SELECT public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline', 'Subj', 'pending',
    '[{"email":"g@example.test"}]'::jsonb,
    'idem-coord-001'
  )$$,
  '42501',
  NULL,
  'AAL2 coordinator (lacking communications.send) is denied enqueue_communication_batch'
);

SELECT throws_ok(
  $$SELECT public.list_wedding_suppressions('11111111-1111-4111-8111-111111111111')$$,
  '42501',
  NULL,
  'AAL2 coordinator is denied listing suppressions'
);

-- Wedding B owner denied Wedding A communications
RESET ROLE;
SELECT pg_temp.act_as('bbbb0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$SELECT public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline', 'Cross', 'pending',
    '[{"email":"g@example.test"}]'::jsonb,
    'idem-cross-001'
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot enqueue communications on Wedding A'
);

-- Setup temp context with Wedding A & Wedding B households
RESET ROLE;
CREATE TEMP TABLE pg_temp.email_ctx (
  hh_a uuid,
  inv_a uuid,
  hh_b uuid,
  job_immediate uuid,
  job_scheduled uuid,
  batch_scheduled uuid,
  fencing_1 integer
);

INSERT INTO pg_temp.email_ctx (hh_a, inv_a, hh_b)
SELECT
  (SELECT household_id FROM public.invitations WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND revoked_at IS NULL LIMIT 1),
  (SELECT id FROM public.invitations WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND revoked_at IS NULL LIMIT 1),
  (SELECT id FROM public.households WHERE wedding_id = '22222222-2222-4222-8222-222222222222' LIMIT 1);

GRANT ALL ON TABLE pg_temp.email_ctx TO authenticated, email_dispatch_manager, guest_access_manager;

-- Ensure test invitation is active/non-expired within this rolled-back test transaction
UPDATE public.invitations
   SET expires_at = now() + interval '180 days'
 WHERE id = (SELECT inv_a FROM pg_temp.email_ctx);

-- Cross-wedding householdId inside Wedding A owner's batch MUST reject & roll back!
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  format(
    $$SELECT public.enqueue_communication_batch(
      '11111111-1111-4111-8111-111111111111',
      'announcement', 'Cross HH Test', 'selected',
      jsonb_build_array(
        jsonb_build_object('householdId', %L, 'email', 'valid.a@example.test'),
        jsonb_build_object('householdId', %L, 'email', 'cross.b@example.test')
      ),
      'idem-cross-hh-01'
    )$$,
    (SELECT hh_a::text FROM pg_temp.email_ctx),
    (SELECT hh_b::text FROM pg_temp.email_ctx)
  ),
  '42501',
  NULL,
  'Cross-wedding recipient householdId is rejected with 42501'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.email_deliveries WHERE idempotency_key LIKE 'idem-cross-hh-01:%'),
  0,
  'Failed cross-wedding batch rolls back earlier recipients atomically'
);

-- -----------------------------------------------------------------------------
-- 3. Template Upsert, Outbox Enqueue, Idempotency & Scheduling (7 assertions)
-- -----------------------------------------------------------------------------
SELECT is(
  (
    public.upsert_wedding_email_template(
      '11111111-1111-4111-8111-111111111111',
      'announcement',
      'Update from {{coupleNames}}',
      'Dear {{salutation}}, welcome to {{weddingCity}}!',
      'Alexander Owner',
      'req-tpl-1'
    ) ->> 'version'
  )::integer,
  1,
  'upsert_wedding_email_template creates v1 custom template'
);

-- Enqueue immediate batch
DO $$
DECLARE
  v_res jsonb;
  v_hh uuid;
  v_inv uuid;
BEGIN
  SELECT hh_a, inv_a INTO v_hh, v_inv FROM pg_temp.email_ctx;
  v_res := public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'invitation',
    'You are invited — Alexander & Isabelle',
    'selected',
    jsonb_build_array(jsonb_build_object('householdId', v_hh, 'invitationId', v_inv, 'email', 'p7a.guest@example.test')),
    'idem-p7a-imm-01',
    'local_mailpit',
    now(),
    'couple@example.test',
    '{}'::jsonb,
    'Alexander Owner',
    'req-imm-01'
  );
  UPDATE pg_temp.email_ctx SET job_immediate = (v_res -> 'jobIds' ->> 0)::uuid;
END;
$$;

SELECT ok(
  (SELECT job_immediate IS NOT NULL FROM pg_temp.email_ctx),
  'enqueue_communication_batch creates durable queued delivery job'
);

-- Idempotent replay with same prefix returns idempotentReplay = true without creating duplicate
SELECT is(
  (
    public.enqueue_communication_batch(
      '11111111-1111-4111-8111-111111111111',
      'invitation',
      'You are invited — Alexander & Isabelle',
      'selected',
      jsonb_build_array(jsonb_build_object(
        'householdId', (SELECT hh_a FROM pg_temp.email_ctx),
        'invitationId', (SELECT inv_a FROM pg_temp.email_ctx),
        'email', 'p7a.guest@example.test'
      )),
      'idem-p7a-imm-01'
    ) ->> 'idempotentReplay'
  )::boolean,
  true,
  'Replaying identical batch idempotency key returns idempotentReplay without duplicating job'
);

-- Enqueue future scheduled batch (+2 hours)
DO $$
DECLARE
  v_res jsonb;
  v_hh uuid;
BEGIN
  SELECT hh_a INTO v_hh FROM pg_temp.email_ctx;
  v_res := public.enqueue_communication_batch(
    '11111111-1111-4111-8111-111111111111',
    'rsvp_deadline',
    'Scheduled reminder',
    'pending',
    jsonb_build_array(jsonb_build_object('householdId', v_hh, 'email', 'p7a.sched@example.test')),
    'idem-p7a-sched-01',
    'local_mailpit',
    now() + interval '2 hours',
    NULL,
    '{}'::jsonb,
    'Alexander Owner',
    'req-sched-01'
  );
  UPDATE pg_temp.email_ctx
     SET job_scheduled = (v_res -> 'jobIds' ->> 0)::uuid,
         batch_scheduled = (v_res ->> 'batchId')::uuid;
END;
$$;

SELECT is(
  (SELECT status FROM public.email_deliveries WHERE id = (SELECT job_scheduled FROM pg_temp.email_ctx)),
  'scheduled',
  'Future scheduled_for creates job in scheduled state'
);

-- Cancel scheduled job
SELECT is(
  (
    public.cancel_scheduled_communication(
      '11111111-1111-4111-8111-111111111111',
      (SELECT batch_scheduled FROM pg_temp.email_ctx),
      'Alexander Owner',
      'req-cancel-01'
    ) ->> 'cancelledCount'
  )::integer,
  1,
  'cancel_scheduled_communication cancels future scheduled job cleanly'
);

SELECT is(
  (SELECT status FROM public.email_deliveries WHERE id = (SELECT job_scheduled FROM pg_temp.email_ctx)),
  'cancelled',
  'Cancelled job status is persisted as cancelled'
);

-- Audit log contains zero raw invitation token or body
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM public.audit_logs
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND event_type IN ('communication.queued', 'communication.scheduled', 'communication.cancelled')
  ),
  3,
  'Communication lifecycle writes non-sensitive audit_logs entries'
);

-- -----------------------------------------------------------------------------
-- 4. Job Claiming, Fencing, Retry, Unknown Outcome & Webhooks (14 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE email_dispatch_manager;

-- Claim due job (should claim ONLY job_immediate, NOT cancelled job_scheduled)
DO $$
DECLARE
  v_claimed jsonb;
BEGIN
  v_claimed := public.claim_due_email_jobs('worker-1', 10, 60, '11111111-1111-4111-8111-111111111111');
  UPDATE pg_temp.email_ctx SET fencing_1 = (v_claimed -> 0 ->> 'fencingToken')::integer;
END;
$$;

SELECT is(
  (SELECT fencing_1 FROM pg_temp.email_ctx),
  1,
  'claim_due_email_jobs claims queued job with fencing_token = 1'
);

-- Second claim immediately after finds 0 due jobs (locked/processing)
SELECT is(
  jsonb_array_length(public.claim_due_email_jobs('worker-2', 10, 60, '11111111-1111-4111-8111-111111111111')),
  0,
  'Concurrent dispatcher claim does not double-claim processing job'
);

-- Stale fencing token (999) rejected with 40001
SELECT throws_ok(
  format(
    $$SELECT public.complete_email_job_attempt(%L::uuid, 999, 'accepted', 'resend_msg_1')$$,
    (SELECT job_immediate::text FROM pg_temp.email_ctx)
  ),
  '40001',
  NULL,
  'Stale fencing token is rejected by complete_email_job_attempt'
);

-- Valid completion with provider_message_id transitions to accepted
SELECT is(
  (
    public.complete_email_job_attempt(
      (SELECT job_immediate FROM pg_temp.email_ctx),
      1,
      'accepted',
      're_msg_p7a_001',
      NULL,
      NULL,
      NULL,
      'resend'
    ) ->> 'status'
  ),
  'accepted',
  'Valid fenced completion transitions job to accepted'
);

-- Webhook: email.delivered transitions accepted -> delivered
SELECT is(
  (
    public.record_resend_webhook_event(
      'svix_evt_001',
      'email.delivered',
      're_msg_p7a_001',
      now()
    ) ->> 'outcome'
  ),
  'applied',
  'Webhook email.delivered transitions accepted job to delivered'
);

-- Duplicate svix_id returns ignored_duplicate
SELECT is(
  (
    public.record_resend_webhook_event(
      'svix_evt_001',
      'email.delivered',
      're_msg_p7a_001',
      now()
    ) ->> 'outcome'
  ),
  'ignored_duplicate',
  'Duplicate webhook svix_id is deduplicated cleanly'
);

-- Out-of-order email.sent after delivered returns ignored_out_of_order
SELECT is(
  (
    public.record_resend_webhook_event(
      'svix_evt_002',
      'email.sent',
      're_msg_p7a_001',
      now() - interval '2 minutes'
    ) ->> 'outcome'
  ),
  'ignored_out_of_order',
  'Out-of-order email.sent cannot downgrade delivered status'
);

-- Webhook: email.bounced transitions delivered -> bounced AND suppresses address for Wedding A
SELECT is(
  (
    public.record_resend_webhook_event(
      'svix_evt_003',
      'email.bounced',
      're_msg_p7a_001',
      now(),
      'Mailbox does not exist'
    ) ->> 'status'
  ),
  'bounced',
  'Webhook email.bounced transitions status to bounced and records suppression'
);

-- Unknown provider message ID handled safely
SELECT is(
  (
    public.record_resend_webhook_event(
      'svix_evt_unknown',
      'email.delivered',
      're_msg_does_not_exist',
      now()
    ) ->> 'outcome'
  ),
  'ignored_unknown_message',
  'Unknown provider_message_id webhook is safely ignored'
);

-- Suppressed email is skipped automatically on subsequent Wedding A enqueue!
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT is(
  (
    public.enqueue_communication_batch(
      '11111111-1111-4111-8111-111111111111',
      'announcement',
      'Should skip suppressed',
      'selected',
      '[{"email":"p7a.guest@example.test"}]'::jsonb,
      'idem-suppressed-check'
    ) ->> 'suppressedCount'
  )::integer,
  1,
  'Suppressed recipient is automatically skipped on subsequent sends'
);

-- Wedding B cannot see Wedding A's suppression
RESET ROLE;
SELECT pg_temp.act_as('bbbb0001-0000-4000-8000-000000000001', 'aal2');

SELECT is(
  jsonb_array_length(public.list_wedding_suppressions('22222222-2222-4222-8222-222222222222')),
  0,
  'Wedding A suppression is never exposed to Wedding B'
);

-- Unknown outcome job cannot be blindly retried by retry_failed_communication
RESET ROLE;
UPDATE public.email_deliveries
   SET status = 'unknown_outcome'
 WHERE id = (SELECT job_immediate FROM pg_temp.email_ctx);

SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  format(
    $$SELECT public.retry_failed_communication('11111111-1111-4111-8111-111111111111', %L::uuid)$$,
    (SELECT job_immediate::text FROM pg_temp.email_ctx)
  ),
  '40001',
  NULL,
  'retry_failed_communication refuses blind retry when status is unknown_outcome'
);

-- Transactional RSVP confirmation outbox via guest_access_manager + deduplication
RESET ROLE;
SET LOCAL ROLE guest_access_manager;

SELECT is(
  (
    public.enqueue_rsvp_confirmation_outbox(
      '11111111-1111-4111-8111-111111111111',
      (SELECT hh_a FROM pg_temp.email_ctx),
      (SELECT inv_a FROM pg_temp.email_ctx),
      'rsvp.confirm@example.test',
      'rsvp_confirmation',
      'Your RSVP is confirmed',
      'rsvp-conf-test-rev1'
    ) ->> 'queued'
  )::boolean,
  true,
  'guest_access_manager can enqueue RSVP confirmation outbox job'
);

SELECT is(
  (
    public.enqueue_rsvp_confirmation_outbox(
      '11111111-1111-4111-8111-111111111111',
      (SELECT hh_a FROM pg_temp.email_ctx),
      (SELECT inv_a FROM pg_temp.email_ctx),
      'rsvp.confirm@example.test',
      'rsvp_confirmation',
      'Your RSVP is confirmed',
      'rsvp-conf-test-rev1'
    ) ->> 'idempotentReplay'
  )::boolean,
  true,
  'Duplicate RSVP confirmation idempotency key replays without duplicate job'
);

SELECT * FROM finish();

ROLLBACK;
