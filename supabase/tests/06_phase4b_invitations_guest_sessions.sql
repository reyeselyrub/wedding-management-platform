-- =============================================================================
-- pgTAP Suite 06: Phase 4B — Secure Invitations & Isolated Guest Access Sessions
-- =============================================================================
BEGIN;

SELECT plan(26);

CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user_id uuid, p_aal text DEFAULT 'aal2')
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    PERFORM set_config('request.jwt.claims', '{}', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    EXECUTE 'SET LOCAL ROLE anon';
  ELSE
    PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object(
      'sub', p_user_id::text,
      'role', 'authenticated',
      'aal', p_aal
    )::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
  END IF;
END;
$$;

-- Allow pgTAP assertion helpers in `extensions` schema during this rolled-back test transaction.
GRANT USAGE ON SCHEMA extensions TO bff_session_manager, guest_access_manager;

-- -----------------------------------------------------------------------------
-- 1. Strict Role Separation & Column-Level Credential Protection (9 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT public.create_household_invitation(
      '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333331',
      repeat('a', 64), encode(repeat('x', 32)::bytea, 'base64'), encode(repeat('n', 12)::bytea, 'base64'),
      1::smallint, now() + interval '30 days', 'Anon'
    )$$,
  '42501', NULL, 'anon cannot execute create_household_invitation'
);

SELECT throws_ok(
  $$SELECT public.guest_verify_invitation_and_create_session(repeat('a', 64), repeat('b', 64), repeat('c', 64), 3600)$$,
  '42501', NULL, 'anon cannot execute guest_verify_invitation_and_create_session'
);

SET LOCAL ROLE bff_session_manager;
SELECT throws_ok(
  $$SELECT public.guest_verify_invitation_and_create_session(repeat('a', 64), repeat('b', 64), repeat('c', 64), 3600)$$,
  '42501', NULL, 'bff_session_manager cannot execute guest_verify_invitation_and_create_session'
);

SELECT throws_ok(
  $$SELECT public.create_household_invitation(
      '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333331',
      repeat('a', 64), encode(repeat('x', 32)::bytea, 'base64'), encode(repeat('n', 12)::bytea, 'base64'),
      1::smallint, now() + interval '30 days', 'BFF'
    )$$,
  '42501', NULL, 'bff_session_manager cannot execute create_household_invitation'
);

SET LOCAL ROLE guest_access_manager;
SELECT throws_ok(
  $$SELECT id FROM public.invitations LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on public.invitations'
);

SELECT throws_ok(
  $$SELECT id FROM public.guests LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on public.guests'
);

SELECT throws_ok(
  $$SELECT id FROM app_security.guest_sessions LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on app_security.guest_sessions'
);

SELECT throws_ok(
  $$SELECT id FROM app_security.bff_sessions LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on app_security.bff_sessions'
);

-- Even AAL2 Owner still cannot SELECT credential columns directly from public.invitations
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
SELECT throws_ok(
  $$SELECT token_hash, token_ciphertext FROM public.invitations LIMIT 1$$,
  '42501', NULL, 'authenticated owner cannot directly SELECT credential columns on public.invitations'
);

-- -----------------------------------------------------------------------------
-- 2. RBAC & AAL2 Enforcement on Admin Invitation RPCs (6 assertions)
-- -----------------------------------------------------------------------------
-- Create a clean test household + active guest in Wedding A as AAL2 Owner
DO $$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.create_guests_with_household(
    '11111111-1111-4111-8111-111111111111',
    NULL,
    'Phase 4B Invite Household',
    'Elena & Marco',
    true,
    ARRAY['family'],
    '[{"firstName":"Elena","lastName":"Vieri","email":"elena@example.test","notes":"Secret VIP note"}]'::jsonb,
    'Owner A'
  );
  PERFORM set_config('pgtap.hh_id', v_res -> 'household' ->> 'id', true);
END
$$;

-- AAL1 Owner denied
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');
SELECT throws_ok(
  format(
    $$SELECT public.create_household_invitation(
        '11111111-1111-4111-8111-111111111111', %L::uuid,
        repeat('1', 64), encode(repeat('c', 32)::bytea, 'base64'), encode(repeat('a', 12)::bytea, 'base64'),
        1::smallint, now() + interval '60 days', 'AAL1 Owner'
      )$$,
    current_setting('pgtap.hh_id')
  ),
  '42501', NULL, 'AAL1 owner cannot create household invitation'
);

-- AAL2 Viewer denied
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.create_household_invitation(
        '11111111-1111-4111-8111-111111111111', %L::uuid,
        repeat('1', 64), encode(repeat('c', 32)::bytea, 'base64'), encode(repeat('a', 12)::bytea, 'base64'),
        1::smallint, now() + interval '60 days', 'Viewer'
      )$$,
    current_setting('pgtap.hh_id')
  ),
  '42501', NULL, 'AAL2 viewer cannot create household invitation'
);

-- AAL2 Coordinator denied
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.create_household_invitation(
        '11111111-1111-4111-8111-111111111111', %L::uuid,
        repeat('1', 64), encode(repeat('c', 32)::bytea, 'base64'), encode(repeat('a', 12)::bytea, 'base64'),
        1::smallint, now() + interval '60 days', 'Coordinator'
      )$$,
    current_setting('pgtap.hh_id')
  ),
  '42501', NULL, 'AAL2 coordinator cannot create household invitation'
);

-- AAL2 Owner creates the active invitation cleanly
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
DO $$
DECLARE
  v_inv jsonb;
BEGIN
  v_inv := public.create_household_invitation(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.hh_id')::uuid,
    repeat('1', 64),
    encode(repeat('c', 32)::bytea, 'base64'),
    encode(repeat('a', 12)::bytea, 'base64'),
    1::smallint,
    now() + interval '60 days',
    'Owner A'
  );
  PERFORM set_config('pgtap.inv1_id', v_inv ->> 'id', true);
END
$$;

SELECT ok(
  current_setting('pgtap.inv1_id', true) IS NOT NULL,
  'AAL2 owner creates household invitation cleanly'
);

-- Partial unique index prevents a second simultaneous active invitation for the same household
SELECT throws_ok(
  format(
    $$SELECT public.create_household_invitation(
        '11111111-1111-4111-8111-111111111111', %L::uuid,
        repeat('2', 64), encode(repeat('d', 32)::bytea, 'base64'), encode(repeat('b', 12)::bytea, 'base64'),
        1::smallint, now() + interval '60 days', 'Owner A'
      )$$,
    current_setting('pgtap.hh_id')
  ),
  '23505', NULL, 'second simultaneous active invitation for same household is rejected (23505)'
);

-- Viewer AND Coordinator are denied retrieving usable invitation credentials
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.retrieve_invitation_credential('11111111-1111-4111-8111-111111111111', %L::uuid, 'Viewer')$$,
    current_setting('pgtap.inv1_id')
  ),
  '42501', NULL, 'AAL2 viewer cannot retrieve usable invitation credential'
);

-- -----------------------------------------------------------------------------
-- 3. Cross-Wedding Isolation & Authorized Stable Retrieval (3 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as('aaaa0006-0000-4000-8000-000000000006', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.retrieve_invitation_credential('11111111-1111-4111-8111-111111111111', %L::uuid, 'Owner B')$$,
    current_setting('pgtap.inv1_id')
  ),
  '42501', NULL, 'cross-wedding Owner B cannot retrieve Wedding A invitation credential'
);

SELECT throws_ok(
  format(
    $$SELECT public.revoke_household_invitation('11111111-1111-4111-8111-111111111111', %L::uuid, 'Hijack', 'Owner B')$$,
    current_setting('pgtap.inv1_id')
  ),
  '42501', NULL, 'cross-wedding Owner B cannot revoke Wedding A invitation'
);

-- AAL2 Planner CAN retrieve encrypted credential for authorized stable link copy
SELECT pg_temp.act_as('aaaa0003-0000-4000-8000-000000000003', 'aal2');
SELECT is(
  (public.retrieve_invitation_credential('11111111-1111-4111-8111-111111111111', current_setting('pgtap.inv1_id')::uuid, 'Planner') ->> 'keyVersion')::int,
  1,
  'AAL2 planner can retrieve encrypted invitation credential with keyVersion'
);

-- -----------------------------------------------------------------------------
-- 4. Guest Verification, Projection Minimization, Opened & Rotation Cascade (8 assertions)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE guest_access_manager;

DO $$
DECLARE
  v_verify jsonb;
BEGIN
  v_verify := public.guest_verify_invitation_and_create_session(
    repeat('1', 64),
    repeat('9', 64),
    repeat('8', 64),
    86400
  );
  PERFORM set_config('pgtap.verify_status', v_verify ->> 'status', true);
  PERFORM set_config('pgtap.verify_payload', v_verify::text, true);
END
$$;

SELECT is(
  current_setting('pgtap.verify_status'),
  'ok',
  'guest_access_manager verifies valid token hash and creates guest session'
);

SELECT ok(
  current_setting('pgtap.verify_payload') NOT LIKE '%elena@example.test%'
  AND current_setting('pgtap.verify_payload') NOT LIKE '%Secret VIP note%'
  AND current_setting('pgtap.verify_payload') NOT LIKE '%replyToEmail%',
  'guest verification payload never leaks private guest email, admin notes, or private wedding settings'
);

SELECT is(
  public.guest_session_validate(repeat('9', 64)) ->> 'status',
  'ok',
  'guest_session_validate succeeds for active guest session'
);

SELECT is(
  public.guest_invitation_mark_opened(repeat('9', 64)) ->> 'status',
  'ok',
  'guest_invitation_mark_opened records first open cleanly'
);

-- Rotate invitation as AAL2 Owner -> immediately invalidates old token AND old guest session!
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
DO $$
DECLARE
  v_rot jsonb;
BEGIN
  v_rot := public.rotate_household_invitation(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.inv1_id')::uuid,
    repeat('3', 64),
    encode(repeat('e', 32)::bytea, 'base64'),
    encode(repeat('f', 12)::bytea, 'base64'),
    1::smallint,
    now() + interval '60 days',
    'Security rotation',
    'Owner A'
  );
  PERFORM set_config('pgtap.inv2_id', v_rot -> 'invitation' ->> 'id', true);
END
$$;

-- Trigger prevents un-revoking a replaced/revoked invitation
SELECT throws_ok(
  format(
    $$UPDATE public.invitations SET revoked_at = NULL, status = 'sent' WHERE id = %L::uuid$$,
    current_setting('pgtap.inv1_id')
  ),
  '23514', NULL, 'revoked/replaced invitation cannot be un-revoked via UPDATE'
);

SET LOCAL ROLE guest_access_manager;
SELECT is(
  public.guest_session_validate(repeat('9', 64)) ->> 'status',
  'revoked',
  'rotating invitation immediately invalidates existing guest sessions in PostgreSQL'
);

SELECT is(
  public.guest_verify_invitation_and_create_session(repeat('1', 64), repeat('7', 64), repeat('6', 64), 3600) ->> 'status',
  'replaced',
  'old replaced token hash is immediately rejected on verification'
);

-- Revoke the replacement invitation and confirm it rejects verification cleanly
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
SELECT is(
  public.revoke_household_invitation('11111111-1111-4111-8111-111111111111', current_setting('pgtap.inv2_id')::uuid, 'Cancelled', 'Owner A') ->> 'status',
  'revoked',
  'AAL2 owner revokes replacement invitation cleanly'
);

SELECT * FROM finish();
ROLLBACK;
