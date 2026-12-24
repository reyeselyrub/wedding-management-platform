-- =============================================================================
-- pgTAP Suite 01: Multi-Tenant RLS, MFA (AAL2), Role Matrix & Column Security
-- =============================================================================
-- Runs inside a transaction that rolls back cleanly at the end.
-- Uses real restricted PostgreSQL roles (`anon`, `authenticated`) and JWT claims
-- (`request.jwt.claims`) against the seeded two-wedding database.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgtap;

BEGIN;

SELECT plan(60);

-- Helper to switch between `anon` and `authenticated` with explicit JWT `sub` & `aal`.
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user_id uuid, p_aal text DEFAULT 'aal2')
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
-- 1. Verify RLS is BOTH enabled AND forced on all 23 public application tables
--    (21 Phase 2B tables + 2 Phase 3B tables: team_invitations, security_audit_logs)
-- -----------------------------------------------------------------------------
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND c.relrowsecurity = true
       AND c.relforcerowsecurity = true
  ),
  23,
  'All 23 public tables have RLS enabled and forced'
);

-- -----------------------------------------------------------------------------
-- 2. Anonymous (`anon`) access tests
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT id FROM public.guests$$,
  '42501',
  NULL,
  'anon cannot directly SELECT public.guests'
);

SELECT throws_ok(
  $$SELECT id FROM public.invitations$$,
  '42501',
  NULL,
  'anon cannot directly SELECT public.invitations'
);

SELECT throws_ok(
  $$SELECT id FROM public.rsvps$$,
  '42501',
  NULL,
  'anon cannot directly SELECT public.rsvps'
);

SELECT throws_ok(
  $$SELECT id FROM public.audit_logs$$,
  '42501',
  NULL,
  'anon cannot directly SELECT public.audit_logs'
);

SELECT throws_ok(
  $$SELECT wedding_id FROM public.v_dashboard_stats$$,
  '42501',
  NULL,
  'anon cannot SELECT security-invoker dashboard views'
);

SELECT is(
  public.get_public_wedding_site('alexander-isabelle') -> 'wedding' ->> 'slug',
  'alexander-isabelle',
  'anon can read explicitly public wedding via restricted projection'
);

SELECT ok(
  NOT (public.get_public_wedding_site('alexander-isabelle') ? 'guests')
  AND NOT (public.get_public_wedding_site('alexander-isabelle') ? 'households')
  AND NOT (public.get_public_wedding_site('alexander-isabelle') ? 'invitations')
  AND NOT (public.get_public_wedding_site('alexander-isabelle') -> 'rsvpPolicy' ? 'replyToEmail'),
  'public projection never exposes guests, households, invitations, or replyToEmail'
);

SELECT is(
  jsonb_array_length(public.get_public_wedding_site('alexander-isabelle') -> 'meals'),
  4,
  'public projection returns only active meal options (excludes deactivated options)'
);

SELECT is(
  public.get_public_wedding_site('clara-matteo'),
  NULL,
  'anon receives NULL for private wedding (Wedding B is private by default)'
);

SELECT is(
  public.get_public_wedding_site('unknown-wedding-slug'),
  NULL,
  'anon receives NULL for nonexistent wedding slug'
);

-- -----------------------------------------------------------------------------
-- 3. Authenticated non-member (`outsider@example.com`, AAL2)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('cccc0001-0000-4000-8000-000000000001', 'aal2');

SELECT is((SELECT COUNT(*)::integer FROM public.weddings), 0, 'outsider sees 0 weddings');
SELECT is((SELECT COUNT(*)::integer FROM public.households), 0, 'outsider sees 0 households');
SELECT is((SELECT COUNT(*)::integer FROM public.guests), 0, 'outsider sees 0 guests');
SELECT is((SELECT COUNT(*)::integer FROM public.v_dashboard_stats), 0, 'outsider sees 0 rows in v_dashboard_stats');
SELECT is((SELECT COUNT(*)::integer FROM public.profiles), 1, 'outsider sees only own profile row');

SELECT throws_ok(
  $$INSERT INTO public.households (wedding_id, name, salutation, seats_allocated)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Intruder Family', 'Dear Intruder', 2)$$,
  '42501',
  NULL,
  'outsider cannot insert household into Wedding A'
);

-- -----------------------------------------------------------------------------
-- 4. Mandatory MFA (AAL1 blocked vs AAL2 permitted) across owner & viewer
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');

SELECT is((SELECT COUNT(*)::integer FROM public.profiles), 1, 'AAL1 owner can read own profile for MFA bootstrap');
SELECT is((SELECT COUNT(*)::integer FROM public.wedding_members), 1, 'AAL1 owner can read own active membership for MFA bootstrap');
SELECT is((SELECT COUNT(*)::integer FROM public.weddings), 0, 'AAL1 owner sees 0 weddings before MFA verification');
SELECT is((SELECT COUNT(*)::integer FROM public.households), 0, 'AAL1 owner sees 0 households before MFA verification');
SELECT is((SELECT COUNT(*)::integer FROM public.guests), 0, 'AAL1 owner sees 0 guests before MFA verification');
SELECT is((SELECT COUNT(*)::integer FROM public.v_dashboard_stats), 0, 'AAL1 owner sees 0 dashboard stats before MFA verification');

SELECT throws_ok(
  $$INSERT INTO public.households (wedding_id, name, salutation, seats_allocated)
    VALUES ('11111111-1111-4111-8111-111111111111', 'AAL1 Write', 'Dear AAL1', 1)$$,
  '42501',
  NULL,
  'AAL1 owner cannot insert household before completing MFA'
);

-- Verify MFA is enforced for read-only viewer role too
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal1');

SELECT is((SELECT COUNT(*)::integer FROM public.guests), 0, 'AAL1 viewer sees 0 guests before MFA verification');

-- -----------------------------------------------------------------------------
-- 5. Viewer (AAL2): read-only within own wedding, blocked on all writes
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');

SELECT ok((SELECT COUNT(*) FROM public.guests WHERE wedding_id = '11111111-1111-4111-8111-111111111111') > 0, 'AAL2 viewer can read Wedding A guests');
SELECT is((SELECT COUNT(*)::integer FROM public.guests WHERE wedding_id = '22222222-2222-4222-8222-222222222222'), 0, 'AAL2 viewer sees 0 Wedding B guests');

SELECT throws_ok(
  $$INSERT INTO public.seating_tables (wedding_id, name, capacity, shape)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Viewer Table', 8, 'round')$$,
  '42501',
  NULL,
  'AAL2 viewer cannot create seating tables'
);

SELECT throws_ok(
  $$INSERT INTO public.audit_logs (wedding_id, event_type, actor_kind, actor_id, actor_name, summary)
    VALUES ('11111111-1111-4111-8111-111111111111', 'viewer.test', 'user', 'aaaa0005-0000-4000-8000-000000000005', 'Marie Laurent', 'Unauthorized write')$$,
  '42501',
  NULL,
  'AAL2 viewer cannot insert into audit_logs'
);

-- -----------------------------------------------------------------------------
-- 6. Cross-wedding isolation & multi-wedding role scoping
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT is((SELECT COUNT(*)::integer FROM public.weddings), 1, 'Wedding A owner (AAL2) sees exactly 1 wedding');
SELECT is((SELECT COUNT(*)::integer FROM public.households WHERE wedding_id = '22222222-2222-4222-8222-222222222222'), 0, 'Wedding A owner sees 0 Wedding B households');

SELECT throws_ok(
  $$INSERT INTO public.households (wedding_id, name, salutation, seats_allocated)
    VALUES ('22222222-2222-4222-8222-222222222222', 'Cross-Tenant Family', 'Dear Intruder', 2)$$,
  '42501',
  NULL,
  'Wedding A owner cannot insert household into Wedding B'
);

SELECT throws_ok(
  $$UPDATE public.households
       SET wedding_id = '22222222-2222-4222-8222-222222222222'
     WHERE id = 'a3000001-0000-4000-8000-000000000001'$$,
  '42501',
  NULL,
  'Wedding A owner cannot move a household across weddings by updating wedding_id'
);

-- Multi-wedding user Camille: planner on Wedding A, viewer on Wedding B
RESET ROLE;
SELECT pg_temp.act_as('aaaa0003-0000-4000-8000-000000000003', 'aal2');

SELECT is((SELECT COUNT(*)::integer FROM public.weddings), 2, 'Multi-wedding user (AAL2) sees both assigned weddings');

SELECT lives_ok(
  $$INSERT INTO public.seating_tables (wedding_id, name, capacity, shape)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Planner Table A', 8, 'round')$$,
  'Multi-wedding planner can create seating table in Wedding A'
);

SELECT throws_ok(
  $$INSERT INTO public.seating_tables (wedding_id, name, capacity, shape)
    VALUES ('22222222-2222-4222-8222-222222222222', 'Unauthorized Table B', 8, 'round')$$,
  '42501',
  NULL,
  'Multi-wedding user cannot create seating table in Wedding B where role is viewer'
);

SELECT throws_ok(
  $$UPDATE public.wedding_settings
       SET is_public = false
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'$$,
  '42501',
  NULL,
  'Planner cannot toggle wedding_settings.is_public (settings.manage is owner-only)'
);

-- -----------------------------------------------------------------------------
-- 7. Partner, Coordinator & Role-Escalation Defenses
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0002-0000-4000-8000-000000000002', 'aal2');

SELECT throws_ok(
  $$UPDATE public.wedding_members
       SET role = 'owner'
     WHERE user_id = 'aaaa0002-0000-4000-8000-000000000002'
       AND wedding_id = '11111111-1111-4111-8111-111111111111'$$,
  '42501',
  NULL,
  'Partner cannot self-escalate own role to owner'
);

SELECT throws_ok(
  $$INSERT INTO public.wedding_members (wedding_id, user_id, role, status)
    VALUES ('11111111-1111-4111-8111-111111111111', 'cccc0001-0000-4000-8000-000000000001', 'owner', 'active')$$,
  '42501',
  NULL,
  'Partner cannot grant owner role to another user'
);

-- Coordinator: allowed seating.manage, denied guests.manage
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT throws_ok(
  $$INSERT INTO public.households (wedding_id, name, salutation, seats_allocated)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Coord Blocked', 'Dear Blocked', 2)$$,
  '42501',
  NULL,
  'Coordinator cannot create households (lacks guests.manage)'
);

-- -----------------------------------------------------------------------------
-- 8. Revoked member loses all access immediately
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0006-0000-4000-8000-000000000006', 'aal2');

SELECT is((SELECT COUNT(*)::integer FROM public.wedding_members), 0, 'Revoked member sees 0 memberships');
SELECT is((SELECT COUNT(*)::integer FROM public.guests), 0, 'Revoked member sees 0 guests');

-- -----------------------------------------------------------------------------
-- 9. Column-level invitation credential protection & audit immutability
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT ok(
  (SELECT COUNT(*) FROM public.invitations WHERE wedding_id = '11111111-1111-4111-8111-111111111111') >= 5,
  'AAL2 owner can read safe metadata columns from invitations'
);

SELECT throws_ok(
  $$SELECT token_ciphertext FROM public.invitations LIMIT 1$$,
  '42501',
  NULL,
  'AAL2 owner is denied column-level SELECT on invitations.token_ciphertext'
);

SELECT throws_ok(
  $$SELECT token_hash FROM public.invitations LIMIT 1$$,
  '42501',
  NULL,
  'AAL2 owner is denied column-level SELECT on invitations.token_hash'
);

SELECT throws_ok(
  $$DELETE FROM public.audit_logs WHERE id = 'af000001-0000-4000-8000-000000000001'$$,
  '42501',
  NULL,
  'AAL2 owner cannot delete immutable audit_logs rows'
);

-- -----------------------------------------------------------------------------
-- 10. Extended cross-wedding UPDATE/DELETE, SECURITY DEFINER & RPC authorization
-- -----------------------------------------------------------------------------
-- Wedding A owner attempts cross-wedding UPDATE and DELETE on Wedding B
UPDATE public.households
   SET name = 'Hijacked Cross-Tenant'
 WHERE id = 'b3000001-0000-4000-8000-000000000001';

DELETE FROM public.seating_tables
 WHERE id = 'b8000001-0000-4000-8000-000000000001';

SELECT throws_ok(
  $$DELETE FROM public.guests WHERE id = 'a4000001-0000-4000-8000-000000000001'$$,
  '42501',
  NULL,
  'AAL2 owner cannot hard-delete guests (soft archive via archived_at required)'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.v_meal_summary WHERE wedding_id = '22222222-2222-4222-8222-222222222222')
  + (SELECT COUNT(*)::integer FROM public.v_song_request_counts WHERE wedding_id = '22222222-2222-4222-8222-222222222222'),
  0,
  'Security-invoker views v_meal_summary and v_song_request_counts isolate Wedding B rows from Wedding A owner'
);

SELECT throws_ok(
  $$SELECT public.set_household_plus_one(
      '22222222-2222-4222-8222-222222222222',
      'b3000002-0000-4000-8000-000000000002',
      false
    )$$,
  'P0002',
  NULL,
  'Wedding A owner cannot execute set_household_plus_one against Wedding B'
);

SELECT throws_ok(
  $$SELECT public.reassign_and_delete_meal_option(
      '22222222-2222-4222-8222-222222222222',
      'b2000002-0000-4000-8000-000000000002',
      'b2000001-0000-4000-8000-000000000001',
      false
    )$$,
  'P0002',
  NULL,
  'Wedding A owner cannot execute reassign_and_delete_meal_option against Wedding B'
);

SELECT lives_ok(
  $$UPDATE public.wedding_settings
       SET is_public = false
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'$$,
  'AAL2 owner can toggle wedding_settings.is_public (settings.manage)'
);

-- Verify as privileged role that Wedding B rows were untouched by cross-wedding UPDATE/DELETE
RESET ROLE;

SELECT is(
  (SELECT name FROM public.households WHERE id = 'b3000001-0000-4000-8000-000000000001'),
  'The Rossi Household',
  'Cross-wedding UPDATE attempt by Wedding A owner left Wedding B household untouched'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.seating_tables WHERE id = 'b8000001-0000-4000-8000-000000000001'),
  1,
  'Cross-wedding DELETE attempt by Wedding A owner left Wedding B seating table untouched'
);

-- Verify every SECURITY DEFINER function pins search_path=""
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'app_security')
       AND p.prosecdef = true
       AND NOT (COALESCE(p.proconfig, '{}'::text[]) @> ARRAY['search_path=""'])
  ),
  0,
  'Every SECURITY DEFINER function in public and app_security pins search_path=""'
);

-- Verify anon is denied app_security helpers and wedding_settings
SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT app_security.has_mfa_access('11111111-1111-4111-8111-111111111111')$$,
  '42501',
  NULL,
  'anon cannot execute app_security.has_mfa_access'
);

SELECT throws_ok(
  $$SELECT is_public FROM public.wedding_settings$$,
  '42501',
  NULL,
  'anon cannot directly SELECT public.wedding_settings'
);

-- Verify AAL2 viewer is blocked from SECURITY INVOKER write RPCs
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');

SELECT throws_ok(
  $$SELECT public.set_household_plus_one(
      '11111111-1111-4111-8111-111111111111',
      'a3000004-0000-4000-8000-000000000004',
      false
    )$$,
  'P0002',
  NULL,
  'AAL2 viewer is denied set_household_plus_one via SECURITY INVOKER RLS'
);

SELECT throws_ok(
  $$SELECT public.reassign_and_delete_meal_option(
      '11111111-1111-4111-8111-111111111111',
      'a2000005-0000-4000-8000-000000000005',
      NULL,
      true
    )$$,
  'P0002',
  NULL,
  'AAL2 viewer is denied reassign_and_delete_meal_option via SECURITY INVOKER RLS'
);

-- Positive allowed writes for coordinator (seating.manage) and partner (website.edit deadline)
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT lives_ok(
  $$INSERT INTO public.seating_tables (wedding_id, name, capacity, shape)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Coordinator Table', 8, 'round')$$,
  'AAL2 coordinator can create seating tables (seating.manage)'
);

RESET ROLE;
SELECT pg_temp.act_as('aaaa0002-0000-4000-8000-000000000002', 'aal2');

SELECT lives_ok(
  $$UPDATE public.wedding_settings
       SET rsvp_deadline = '2026-08-05T23:59:59+02:00'
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'$$,
  'AAL2 partner can update wedding_settings.rsvp_deadline (website.edit)'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
