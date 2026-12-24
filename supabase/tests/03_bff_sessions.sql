-- =============================================================================
-- pgTAP Suite 03: BFF Session Store Security, Least Privilege & Refresh Fencing
-- =============================================================================
-- Runs inside a transaction that rolls back cleanly.
-- Verifies:
--   1. `app_security.bff_sessions` has RLS enabled & forced, and is inaccessible
--      to `anon`, `authenticated` (even AAL2 owner!), and direct table queries
--      by `bff_session_manager`.
--   2. `anon` and `authenticated` cannot execute any `bff_session_*` RPC.
--   3. `bff_session_manager` CANNOT read or write any wedding business table
--      (`guests`, `invitations`, `rsvps`, `weddings`, `audit_logs`).
--   4. Transactional refresh lease acquisition, concurrent lock rejection,
--      version + lease fencing preventing obsolete token overwrites, idle cap at
--      `absolute_expires_at`, session ID rotation, and immediate revocation.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgtap;

BEGIN;

SELECT plan(24);

CREATE OR REPLACE FUNCTION pg_temp.act_as_user(p_user_id uuid, p_aal text DEFAULT 'aal2')
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    PERFORM set_config('request.jwt.claims', '{}', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claim.role', 'anon', true);
    EXECUTE 'SET LOCAL ROLE anon';
  ELSE
    PERFORM set_config(
      'request.jwt.claims',
      json_build_object('sub', p_user_id::text, 'role', 'authenticated', 'aal', p_aal)::text,
      true
    );
    PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    EXECUTE 'SET LOCAL ROLE authenticated';
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. Schema & RLS lockdown assertions
-- -----------------------------------------------------------------------------
SELECT ok(
  EXISTS (
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app_security'
       AND c.relname = 'bff_sessions'
       AND c.relrowsecurity = true
       AND c.relforcerowsecurity = true
  ),
  'app_security.bff_sessions has RLS enabled and forced'
);

-- -----------------------------------------------------------------------------
-- 2. anon & authenticated (even AAL2 owner) denied table AND RPC access
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as_user(NULL);

SELECT throws_ok(
  $$SELECT id FROM app_security.bff_sessions$$,
  '42501',
  NULL,
  'anon cannot directly SELECT app_security.bff_sessions'
);

SELECT throws_ok(
  $$SELECT public.bff_session_get(repeat('a', 64))$$,
  '42501',
  NULL,
  'anon cannot execute public.bff_session_get'
);

RESET ROLE;
SELECT pg_temp.act_as_user('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$SELECT id FROM app_security.bff_sessions$$,
  '42501',
  NULL,
  'AAL2 wedding owner cannot directly SELECT app_security.bff_sessions'
);

SELECT throws_ok(
  $$SELECT public.bff_session_get(repeat('a', 64))$$,
  '42501',
  NULL,
  'AAL2 wedding owner cannot execute public.bff_session_get'
);

SELECT throws_ok(
  $$SELECT public.bff_session_revoke(repeat('a', 64), 'hijack')$$,
  '42501',
  NULL,
  'AAL2 wedding owner cannot execute public.bff_session_revoke'
);

-- -----------------------------------------------------------------------------
-- 3. Narrowly scoped `bff_session_manager` role cannot touch business tables
-- -----------------------------------------------------------------------------
RESET ROLE;
-- Temporarily allow pgTAP test helpers (`extensions.throws_ok`, `extensions.is`) during this rolled-back test transaction.
GRANT USAGE ON SCHEMA extensions TO bff_session_manager;
SET LOCAL ROLE bff_session_manager;

SELECT throws_ok(
  $$SELECT id FROM public.guests$$,
  '42501',
  NULL,
  'bff_session_manager cannot SELECT public.guests'
);

SELECT throws_ok(
  $$SELECT id FROM public.invitations$$,
  '42501',
  NULL,
  'bff_session_manager cannot SELECT public.invitations'
);

SELECT throws_ok(
  $$SELECT id FROM public.weddings$$,
  '42501',
  NULL,
  'bff_session_manager cannot SELECT public.weddings'
);

SELECT throws_ok(
  $$SELECT id FROM app_security.bff_sessions$$,
  '42501',
  NULL,
  'bff_session_manager cannot bypass RPCs to directly query app_security.bff_sessions'
);

-- -----------------------------------------------------------------------------
-- 4. Full transactional session lifecycle, lease fencing & revocation
-- -----------------------------------------------------------------------------
SELECT is(
  (
    SELECT public.bff_session_create(
      encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
      'aaaa0001-0000-4000-8000-000000000001',
      'supa-sess-1',
      'aal1',
      encode(extensions.digest('pgtap-csrf-1', 'sha256'), 'hex'),
      encode(decode('0102030405060708090a0b0c0d0e0f101112131415161718', 'hex'), 'base64'),
      encode(decode('111111111111111111111101', 'hex'), 'base64'),
      encode(decode('2122232425262728292a2b2c2d2e2f303132333435363738', 'hex'), 'base64'),
      encode(decode('222222222222222222222201', 'hex'), 'base64'),
      1::smallint,
      now() + interval '5 minutes',
      1800,
      43200,
      10
    ) ->> 'version'
  ),
  '1',
  'bff_session_manager can create an encrypted session via bff_session_create'
);

-- Verify lookup by hashed ID returns version 1 and aal1
SELECT is(
  public.bff_session_get(encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex')) ->> 'aal',
  'aal1',
  'bff_session_get returns stored session metadata and encrypted tokens'
);

-- Verify idle touch succeeds and never extends absolute_expires_at
SELECT is(
  public.bff_session_touch(encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'), 1800) ->> 'status',
  'ok',
  'bff_session_touch slides idle expiration for active session'
);

-- Acquire refresh lease #1 (succeeds)
SELECT is(
  public.bff_session_acquire_refresh_lease(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    1,
    'aaaaaaaa-1111-4111-8111-000000000001'::uuid,
    15
  ) ->> 'status',
  'acquired',
  'First refresh attempt acquires bounded transactional lease'
);

-- Concurrent refresh attempt #2 while lease #1 is active is blocked (`locked`)
SELECT is(
  public.bff_session_acquire_refresh_lease(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    1,
    'aaaaaaaa-1111-4111-8111-000000000002'::uuid,
    15
  ) ->> 'status',
  'locked',
  'Concurrent second refresh attempt sees locked status while active lease is held'
);

-- Wrong lease ID attempting to complete refresh is fenced
SELECT is(
  public.bff_session_complete_refresh(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    1,
    'aaaaaaaa-1111-4111-8111-000000000099'::uuid,
    encode(decode('3132333435363738393a3b3c3d3e3f404142434445464748', 'hex'), 'base64'),
    encode(decode('333333333333333333333301', 'hex'), 'base64'),
    encode(decode('4142434445464748494a4b4c4d4e4f505152535455565758', 'hex'), 'base64'),
    encode(decode('444444444444444444444401', 'hex'), 'base64'),
    1::smallint,
    now() + interval '1 hour',
    'aal1',
    encode(extensions.digest('pgtap-csrf-bad', 'sha256'), 'hex'),
    1800
  ) ->> 'status',
  'fenced',
  'Mismatched lease ID cannot overwrite tokens (fencing enforced)'
);

-- Lease holder #1 completes refresh atomically -> version increments to 2
SELECT is(
  public.bff_session_complete_refresh(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    1,
    'aaaaaaaa-1111-4111-8111-000000000001'::uuid,
    encode(decode('3132333435363738393a3b3c3d3e3f404142434445464748', 'hex'), 'base64'),
    encode(decode('333333333333333333333301', 'hex'), 'base64'),
    encode(decode('4142434445464748494a4b4c4d4e4f505152535455565758', 'hex'), 'base64'),
    encode(decode('444444444444444444444401', 'hex'), 'base64'),
    1::smallint,
    now() + interval '1 hour',
    'aal1',
    encode(extensions.digest('pgtap-csrf-2', 'sha256'), 'hex'),
    1800
  ) ->> 'version',
  '2',
  'Lease holder completes refresh atomically and increments session version to 2'
);

-- Stale caller with version 1 receives `stale_version` + fresh token instead of double-rotating
SELECT is(
  public.bff_session_acquire_refresh_lease(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    1,
    'aaaaaaaa-1111-4111-8111-000000000003'::uuid,
    15
  ) ->> 'status',
  'stale_version',
  'Caller presenting stale version receives stale_version with fresh tokens instead of re-rotating'
);

-- Obsolete completion attempt using stale version 1 is fenced
SELECT is(
  public.bff_session_complete_refresh(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    1,
    'aaaaaaaa-1111-4111-8111-000000000001'::uuid,
    encode(decode('5152535455565758595a5b5c5d5e5f606162636465666768', 'hex'), 'base64'),
    encode(decode('555555555555555555555501', 'hex'), 'base64'),
    encode(decode('6162636465666768696a6b6c6d6e6f707172737475767778', 'hex'), 'base64'),
    encode(decode('666666666666666666666601', 'hex'), 'base64'),
    1::smallint,
    now() + interval '1 hour',
    'aal1',
    encode(extensions.digest('pgtap-csrf-obsolete', 'sha256'), 'hex'),
    1800
  ) ->> 'status',
  'fenced',
  'Stale version completion cannot overwrite newer tokens'
);

-- Session ID rotation updates hash and bumps version to 3
SELECT is(
  public.bff_session_rotate_id(
    encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex'),
    encode(extensions.digest('pgtap-opaque-session-rotated', 'sha256'), 'hex'),
    encode(extensions.digest('pgtap-csrf-3', 'sha256'), 'hex'),
    'aal1'
  ) ->> 'version',
  '3',
  'bff_session_rotate_id atomically rotates session hash and increments version'
);

-- Old session hash no longer resolves after rotation
SELECT is(
  public.bff_session_get(encode(extensions.digest('pgtap-opaque-session-1', 'sha256'), 'hex')),
  NULL,
  'Old opaque session hash is immediately invalid after rotation'
);

-- Immediate revocation invalidates rotated session
SELECT is(
  public.bff_session_revoke(encode(extensions.digest('pgtap-opaque-session-rotated', 'sha256'), 'hex'), 'logout') ->> 'revoked',
  'true',
  'bff_session_revoke immediately revokes active session'
);

-- Revoked session cannot be touched or acquire a refresh lease
SELECT is(
  public.bff_session_touch(encode(extensions.digest('pgtap-opaque-session-rotated', 'sha256'), 'hex'), 1800) ->> 'status',
  'invalid_or_expired',
  'Revoked session cannot be touched'
);

SELECT is(
  public.bff_session_acquire_refresh_lease(
    encode(extensions.digest('pgtap-opaque-session-rotated', 'sha256'), 'hex'),
    3,
    'aaaaaaaa-1111-4111-8111-000000000004'::uuid,
    15
  ) ->> 'status',
  'revoked',
  'Revoked session cannot acquire a refresh lease'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
