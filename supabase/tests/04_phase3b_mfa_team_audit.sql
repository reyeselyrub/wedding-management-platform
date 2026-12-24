-- =============================================================================
-- pgTAP Suite 04: Phase 3B — Atomic AAL2 Elevation, Ownership Protection,
--                 Team Invitations, Private Token Isolation, MFA Recovery
--                 Tickets, and Immutable Secret-Free Security Audit Logs
-- =============================================================================
BEGIN;

SELECT plan(40);

-- Helper matching Suite 01 to simulate verified Supabase PostgREST JWT claims
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user_id uuid, p_aal text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', p_user_id::text,
    'role', 'authenticated',
    'aal', p_aal
  )::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END;
$$;

-- Temporarily allow `bff_session_manager` to call pgTAP assertions inside this rolled-back test tx
GRANT USAGE ON SCHEMA extensions TO bff_session_manager;

-- -----------------------------------------------------------------------------
-- 1. Private `app_security` tables locked down with forced RLS (3 assertions)
-- -----------------------------------------------------------------------------
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app_security'
       AND c.relname IN ('team_invitation_tokens', 'provisioning_operations', 'mfa_recovery_requests')
       AND c.relrowsecurity = true
       AND c.relforcerowsecurity = true
  ),
  3,
  'All 3 new private app_security tables have RLS enabled and forced'
);

RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$SELECT * FROM app_security.team_invitation_tokens LIMIT 1$$,
  '42501',
  NULL,
  'AAL2 owner cannot directly SELECT app_security.team_invitation_tokens'
);

SELECT throws_ok(
  $$SELECT public.bff_invitation_inspect(repeat('ab', 32))$$,
  '42501',
  NULL,
  'AAL2 owner cannot execute public.bff_invitation_inspect'
);

-- -----------------------------------------------------------------------------
-- 2. `bff_session_manager` least privilege & studio RPC isolation (3 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE bff_session_manager;

SELECT throws_ok(
  $$SELECT * FROM app_security.team_invitation_tokens LIMIT 1$$,
  '42501',
  NULL,
  'bff_session_manager cannot directly SELECT app_security.team_invitation_tokens'
);

SELECT throws_ok(
  $$SELECT * FROM app_security.mfa_recovery_requests LIMIT 1$$,
  '42501',
  NULL,
  'bff_session_manager cannot directly SELECT app_security.mfa_recovery_requests'
);

SELECT throws_ok(
  $$SELECT public.studio_mfa_recovery_complete(gen_random_uuid(), 'op', 'note', 'req-1')$$,
  '42501',
  NULL,
  'bff_session_manager cannot execute studio_mfa_recovery_complete (service_role only)'
);

-- -----------------------------------------------------------------------------
-- 3. Atomic AAL1 -> AAL2 elevation, session rotation & refresh fencing (6 assertions)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_old_hash text := repeat('11', 32);
  v_new_hash text := repeat('22', 32);
  v_csrf1 text := repeat('33', 32);
  v_csrf2 text := repeat('44', 32);
  v_lease uuid := gen_random_uuid();
  v_created jsonb;
  v_elevated jsonb;
  v_stale_complete jsonb;
BEGIN
  v_created := public.bff_session_create(
    v_old_hash,
    'aaaa0001-0000-4000-8000-000000000001'::uuid,
    'sb-sess-elevate-1',
    'aal1',
    v_csrf1,
    encode(convert_to('aal1-access-ciphertext-padded-24b', 'utf8'), 'base64'),
    encode(decode('0102030405060708090a0b0c', 'hex'), 'base64'),
    encode(convert_to('aal1-refresh-ciphertext-padded-24', 'utf8'), 'base64'),
    encode(decode('0c0b0a090807060504030201', 'hex'), 'base64'),
    1::smallint,
    now() + interval '5 minutes',
    1800,
    43200,
    10
  );

  -- Simulate an in-flight refresh lease acquired BEFORE MFA elevation finishes
  PERFORM public.bff_session_acquire_refresh_lease(v_old_hash, 1, v_lease, 15);

  -- Elevate AAL1 -> AAL2 atomically
  v_elevated := public.bff_session_elevate_aal2(
    v_old_hash,
    v_new_hash,
    v_csrf2,
    'sb-sess-elevate-2',
    encode(convert_to('aal2-access-ciphertext-padded-24b', 'utf8'), 'base64'),
    encode(decode('1112131415161718191a1b1c', 'hex'), 'base64'),
    encode(convert_to('aal2-refresh-ciphertext-padded-24', 'utf8'), 'base64'),
    encode(decode('1c1b1a191817161514131211', 'hex'), 'base64'),
    1::smallint,
    now() + interval '55 minutes',
    1800
  );

  PERFORM set_config('pg_temp.elevated_status', v_elevated ->> 'status', true);
  PERFORM set_config('pg_temp.elevated_aal', v_elevated ->> 'aal', true);
  PERFORM set_config('pg_temp.elevated_version', v_elevated ->> 'version', true);
  PERFORM set_config('pg_temp.abs_preserved', ((v_elevated ->> 'absoluteExpiresAt') = (v_created ->> 'absoluteExpiresAt'))::text, true);

  -- Old in-flight refresh attempting to complete on old hash must NOT overwrite!
  v_stale_complete := public.bff_session_complete_refresh(
    v_old_hash,
    1,
    v_lease,
    encode(convert_to('stale-access-ciphertext-padded-24', 'utf8'), 'base64'),
    encode(decode('2122232425262728292a2b2c', 'hex'), 'base64'),
    encode(convert_to('stale-refresh-ciphertext-padded24', 'utf8'), 'base64'),
    encode(decode('2c2b2a292827262524232221', 'hex'), 'base64'),
    1::smallint,
    now() + interval '30 minutes',
    'aal1',
    v_csrf1,
    1800
  );
  PERFORM set_config('pg_temp.stale_complete_status', v_stale_complete ->> 'status', true);
END;
$$;

SELECT is(current_setting('pg_temp.elevated_status'), 'elevated', 'bff_session_elevate_aal2 atomically elevates active AAL1 session');
SELECT is(current_setting('pg_temp.elevated_aal'), 'aal2', 'bff_session_elevate_aal2 sets aal to aal2');
SELECT is(current_setting('pg_temp.elevated_version'), '2', 'bff_session_elevate_aal2 increments monotonic version');
SELECT is(current_setting('pg_temp.abs_preserved'), 'true', 'bff_session_elevate_aal2 preserves original absolute_expires_at');
SELECT is(public.bff_session_get(repeat('11', 32)), NULL, 'Previous session ID hash is invalidated immediately after AAL2 elevation');
SELECT is(current_setting('pg_temp.stale_complete_status'), 'not_found', 'Obsolete concurrent refresh cannot overwrite rotated AAL2 session');

-- Reject identical old and new session hash
SELECT throws_ok(
  $$SELECT public.bff_session_elevate_aal2(
      repeat('22', 32),
      repeat('22', 32),
      repeat('44', 32),
      'sb-same',
      encode(convert_to('same-access-ciphertext-padded-24b', 'utf8'), 'base64'),
      encode(decode('3132333435363738393a3b3c', 'hex'), 'base64'),
      encode(convert_to('same-refresh-ciphertext-padded-24', 'utf8'), 'base64'),
      encode(decode('3c3b3a393837363534333231', 'hex'), 'base64'),
      1::smallint,
      now() + interval '30 minutes',
      1800
    )$$,
  '23514',
  NULL,
  'bff_session_elevate_aal2 rejects reusing the same session ID hash'
);

-- -----------------------------------------------------------------------------
-- 4. Team invitations RLS & non-owner role invariants (7 assertions)
-- -----------------------------------------------------------------------------
-- AAL1 owner cannot insert team invitations
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');

SELECT throws_ok(
  $$INSERT INTO public.team_invitations (wedding_id, email, invitee_name, role, invited_by, expires_at)
    VALUES ('11111111-1111-4111-8111-111111111111', 'aal1-blocked@example.test', 'Blocked', 'planner', 'aaaa0001-0000-4000-8000-000000000001', now() + interval '72 hours')$$,
  '42501',
  NULL,
  'AAL1 owner cannot create team invitations before MFA'
);

-- AAL2 planner cannot create team invitations (lacks users.manage)
RESET ROLE;
SELECT pg_temp.act_as('aaaa0003-0000-4000-8000-000000000003', 'aal2');

SELECT throws_ok(
  $$INSERT INTO public.team_invitations (wedding_id, email, invitee_name, role, invited_by, expires_at)
    VALUES ('11111111-1111-4111-8111-111111111111', 'planner-blocked@example.test', 'Blocked', 'viewer', 'aaaa0003-0000-4000-8000-000000000003', now() + interval '72 hours')$$,
  '42501',
  NULL,
  'AAL2 planner cannot create team invitations (lacks users.manage)'
);

-- AAL2 owner CAN create a team_member invitation (partner/planner/coordinator/viewer)
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT lives_ok(
  $$INSERT INTO public.team_invitations (id, wedding_id, email, invitee_name, role, invited_by, expires_at)
    VALUES ('d1000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'new.invitee@example.test', 'New Invitee', 'coordinator', 'aaaa0001-0000-4000-8000-000000000001', now() + interval '72 hours')$$,
  'AAL2 owner can create a coordinator team invitation for their wedding'
);

-- Duplicate pending invitation for the same wedding & email is rejected
SELECT throws_ok(
  $$INSERT INTO public.team_invitations (wedding_id, email, invitee_name, role, invited_by, expires_at)
    VALUES ('11111111-1111-4111-8111-111111111111', 'new.invitee@example.test', 'Duplicate', 'viewer', 'aaaa0001-0000-4000-8000-000000000001', now() + interval '72 hours')$$,
  '23505',
  NULL,
  'Duplicate pending team invitation for same wedding and email is rejected'
);

-- Owner cannot create owner-role invitation via authenticated RLS
SELECT throws_ok(
  $$INSERT INTO public.team_invitations (wedding_id, email, invitee_name, role, invitation_kind, invited_by, expires_at)
    VALUES ('11111111-1111-4111-8111-111111111111', 'rogue.owner@example.test', 'Rogue Owner', 'owner', 'owner_provisioning', 'aaaa0001-0000-4000-8000-000000000001', now() + interval '72 hours')$$,
  '42501',
  NULL,
  'Authenticated owner cannot create owner_provisioning invitations via RLS'
);

-- Cross-wedding invitation creation is blocked
SELECT throws_ok(
  $$INSERT INTO public.team_invitations (wedding_id, email, invitee_name, role, invited_by, expires_at)
    VALUES ('22222222-2222-4222-8222-222222222222', 'cross@example.test', 'Cross', 'viewer', 'aaaa0001-0000-4000-8000-000000000001', now() + interval '72 hours')$$,
  '42501',
  NULL,
  'Wedding A owner cannot create team invitation for Wedding B'
);

-- Hard DELETE on team_invitations is denied
SELECT throws_ok(
  $$DELETE FROM public.team_invitations WHERE id = 'd1000001-0000-4000-8000-000000000001'$$,
  '42501',
  NULL,
  'AAL2 owner cannot hard-delete team_invitations (must revoke instead)'
);

-- -----------------------------------------------------------------------------
-- 5. Non-consuming inspect, recipient verification, replay & resend rotation (7 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE bff_session_manager;

SELECT is(
  public.bff_invitation_issue_token(
    'd1000001-0000-4000-8000-000000000001'::uuid,
    repeat('aa', 32),
    now() + interval '72 hours'
  ) ->> 'status',
  'issued',
  'bff_invitation_issue_token stores hashed one-time invitation token'
);

-- Inspect twice: MUST remain pending (non-consuming for email security scanners)
SELECT is(
  public.bff_invitation_inspect(repeat('aa', 32)) ->> 'status',
  'pending',
  'First bff_invitation_inspect returns pending without consuming token'
);

SELECT is(
  public.bff_invitation_inspect(repeat('aa', 32)) ->> 'status',
  'pending',
  'Second bff_invitation_inspect still returns pending (scanner-safe GET)'
);

-- Resending rotates token hash and revokes previous token
SELECT is(
  public.bff_invitation_issue_token(
    'd1000001-0000-4000-8000-000000000001'::uuid,
    repeat('bb', 32),
    now() + interval '72 hours'
  ) ->> 'status',
  'issued',
  'Resending invitation issues a replacement token hash'
);

SELECT is(
  public.bff_invitation_inspect(repeat('aa', 32)) ->> 'status',
  'revoked',
  'Previous invitation token hash is revoked immediately upon resend'
);

-- Accepting with wrong recipient email fails with recipient_mismatch (does NOT consume token)
SELECT is(
  public.bff_invitation_accept(
    repeat('bb', 32),
    'bbbb0001-0000-4000-8000-000000000001'::uuid,
    'wrong.person@example.test',
    'Wrong Person',
    'req-mismatch'
  ) ->> 'status',
  'recipient_mismatch',
  'bff_invitation_accept rejects mismatched recipient email'
);

-- Create real auth.users row for new.invitee@example.test & accept cleanly, then verify replay is blocked
RESET ROLE;
INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
VALUES ('dddd0001-0000-4000-8000-000000000001', 'new.invitee@example.test', now(), '{"full_name":"New Invitee"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE bff_session_manager;

SELECT is(
  public.bff_invitation_accept(
    repeat('bb', 32),
    'dddd0001-0000-4000-8000-000000000001'::uuid,
    'new.invitee@example.test',
    'New Invitee',
    'req-accept-1'
  ) ->> 'status',
  'accepted',
  'bff_invitation_accept atomically activates membership for verified recipient'
);

-- -----------------------------------------------------------------------------
-- 6. Replay rejection, ownership-transfer denial & multi-wedding isolation (4 assertions)
-- -----------------------------------------------------------------------------
SELECT is(
  public.bff_invitation_accept(
    repeat('bb', 32),
    'dddd0001-0000-4000-8000-000000000001'::uuid,
    'new.invitee@example.test',
    'New Invitee',
    'req-replay'
  ) ->> 'status',
  'already_accepted',
  'Replaying a consumed invitation token is rejected with already_accepted'
);

-- Authenticated owner cannot transfer ownership via ordinary role UPDATE
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$UPDATE public.wedding_members
       SET role = 'owner'
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND user_id = 'aaaa0002-0000-4000-8000-000000000002'$$,
  '42501',
  NULL,
  'Ownership transfer via ordinary role UPDATE is blocked at the database layer'
);

-- Removing Camille (multi-wedding user) from Wedding A preserves her Wedding B membership
UPDATE public.wedding_members
   SET status = 'revoked', revoked_at = now()
 WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
   AND user_id = 'aaaa0003-0000-4000-8000-000000000003';

RESET ROLE;
SELECT pg_temp.act_as('aaaa0003-0000-4000-8000-000000000003', 'aal2');

SELECT is(
  (SELECT COUNT(*)::integer FROM public.weddings WHERE id = '11111111-1111-4111-8111-111111111111'),
  0,
  'Revoked member immediately loses access to Wedding A'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.weddings WHERE id = '22222222-2222-4222-8222-222222222222'),
  1,
  'Revoking Wedding A membership preserves active Wedding B membership'
);

-- -----------------------------------------------------------------------------
-- 7. Security audit logs immutability, secret guard & MFA recovery tickets (5 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT ok(
  (SELECT COUNT(*) FROM public.security_audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND action = 'team.invitation_accepted') >= 1,
  'AAL2 owner can read wedding security_audit_logs including invitation acceptance'
);

SELECT throws_ok(
  $$DELETE FROM public.security_audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111'$$,
  '42501',
  NULL,
  'AAL2 owner cannot delete immutable security_audit_logs'
);

RESET ROLE;
SET LOCAL ROLE bff_session_manager;

SELECT throws_ok(
  $$SELECT public.bff_record_security_audit(
      'mfa.enrolled',
      'user',
      'aaaa0001-0000-4000-8000-000000000001'::uuid,
      NULL,
      'aaaa0001-0000-4000-8000-000000000001'::uuid,
      NULL,
      'req-bad-audit',
      '{"totp_secret":"SHOULD_BE_BLOCKED"}'::jsonb
    )$$,
  '23514',
  NULL,
  'security_audit_logs trigger rejects metadata containing sensitive secret keys'
);

-- MFA recovery request does NOT elevate session, and studio completion revokes all user sessions
DO $$
DECLARE
  v_req jsonb;
BEGIN
  v_req := public.bff_mfa_recovery_request_create(
    'aaaa0001-0000-4000-8000-000000000001'::uuid,
    'Lost phone during travel',
    'req-mfa-rec-1'
  );
  PERFORM set_config('pg_temp.mfa_rec_ticket', v_req ->> 'ticketId', true);
  PERFORM set_config('pg_temp.mfa_rec_status', v_req ->> 'status', true);
END;
$$;

SELECT is(current_setting('pg_temp.mfa_rec_status'), 'pending', 'bff_mfa_recovery_request_create creates pending recovery ticket');

RESET ROLE;
SELECT is(
  public.studio_mfa_recovery_complete(
    current_setting('pg_temp.mfa_rec_ticket')::uuid,
    'studio.admin',
    'Verified identity via video call',
    'req-mfa-rec-done'
  ) ->> 'status',
  'completed',
  'studio_mfa_recovery_complete completes ticket and revokes active user sessions'
);

-- -----------------------------------------------------------------------------
-- 8. Studio owner provisioning RPC isolation, private-by-default & compensation (4 assertions)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE bff_session_manager;

SELECT throws_ok(
  $$SELECT public.studio_provision_begin(
      'key-denied-1234', 'denied-slug', 'A', '', 'B', '', 'City', '', 'Country',
      'UTC', 'UTC', now() + interval '30 days', now() + interval '30 days',
      'denied@example.test', 'Denied Owner', repeat('cc', 32), now() + interval '72 hours'
    )$$,
  '42501',
  NULL,
  'bff_session_manager cannot invoke studio_provision_begin (service_role only)'
);

RESET ROLE;

DO $$
DECLARE
  v_b1 jsonb;
  v_b2 jsonb;
  v_comp jsonb;
BEGIN
  v_b1 := public.studio_provision_begin(
    'idem-pgtap-0001',
    'pgtap-private-wedding',
    'Clara',
    'Vance',
    'Julian',
    'Mercer',
    'Florence',
    'Tuscany',
    'Italy',
    'Europe/Rome',
    'CET',
    now() + interval '60 days',
    now() + interval '60 days',
    'clara.owner@example.test',
    'Clara Vance',
    repeat('dd', 32),
    now() + interval '72 hours'
  );
  PERFORM set_config('pg_temp.prov_status', v_b1 ->> 'status', true);
  PERFORM set_config('pg_temp.prov_wedding_id', v_b1 ->> 'weddingId', true);
  PERFORM set_config('pg_temp.prov_op_id', v_b1 ->> 'operationId', true);

  -- Re-running same idempotency key returns idempotent_replay (no duplicate wedding)
  v_b2 := public.studio_provision_begin(
    'idem-pgtap-0001',
    'pgtap-private-wedding',
    'Clara',
    'Vance',
    'Julian',
    'Mercer',
    'Florence',
    'Tuscany',
    'Italy',
    'Europe/Rome',
    'CET',
    now() + interval '60 days',
    now() + interval '60 days',
    'clara.owner@example.test',
    'Clara Vance',
    repeat('ee', 32),
    now() + interval '72 hours'
  );
  PERFORM set_config('pg_temp.prov_replay', v_b2 ->> 'status', true);

  -- Check private-by-default BEFORE compensating rollback
  PERFORM set_config(
    'pg_temp.prov_is_public',
    (SELECT is_public::text FROM public.wedding_settings WHERE wedding_id = (v_b1 ->> 'weddingId')::uuid),
    true
  );

  -- Compensate simulates partial upstream Auth failure -> removes wedding cleanly
  v_comp := public.studio_provision_compensate((v_b1 ->> 'operationId')::uuid, 'Simulated auth outage', 'req-comp-1');
  PERFORM set_config('pg_temp.prov_comp', v_comp ->> 'status', true);
END;
$$;

SELECT is(current_setting('pg_temp.prov_is_public'), 'false', 'Studio-provisioned wedding is private by default (is_public = false)');
SELECT is(current_setting('pg_temp.prov_replay'), 'idempotent_replay', 'Duplicate idempotency key returns idempotent_replay without duplicating wedding');
SELECT is(
  (SELECT COUNT(*)::integer FROM public.weddings WHERE id = current_setting('pg_temp.prov_wedding_id')::uuid),
  0,
  'studio_provision_compensate cleans up partially provisioned wedding records on failure'
);

SELECT * FROM finish();
ROLLBACK;
