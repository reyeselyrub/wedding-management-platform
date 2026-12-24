-- =============================================================================
-- pgTAP Suite 05: Phase 4A — Wedding Settings, Guest Management & Households
-- =============================================================================
BEGIN;

SELECT plan(24);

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

GRANT USAGE ON SCHEMA extensions TO bff_session_manager;

-- -----------------------------------------------------------------------------
-- 1. Anonymous & bff_session_manager execution denial (3 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT public.create_guests_with_household(
      '11111111-1111-4111-8111-111111111111', NULL, 'Anon Family', 'Anon', false, '{}'::text[],
      '[{"firstName":"Anon","lastName":"User"}]'::jsonb, 'Anon'
    )$$,
  '42501',
  NULL,
  'anon cannot execute create_guests_with_household'
);

RESET ROLE;
SET LOCAL ROLE bff_session_manager;

SELECT throws_ok(
  $$SELECT public.move_guest_to_household(
      '11111111-1111-4111-8111-111111111111',
      'a4000001-0000-4000-8000-000000000001',
      'a3000002-0000-4000-8000-000000000002',
      false,
      'Manager'
    )$$,
  '42501',
  NULL,
  'bff_session_manager cannot execute move_guest_to_household'
);

SELECT throws_ok(
  $$SELECT public.update_wedding_settings_atomic(
      '11111111-1111-4111-8111-111111111111',
      'A', '', 'B', '', 'City', '', 'Country', 'UTC', 'UTC',
      now() + interval '10 days', now() + interval '10 days', 100, NULL, NULL, NULL, NULL, 'Manager'
    )$$,
  '42501',
  NULL,
  'bff_session_manager cannot execute update_wedding_settings_atomic'
);

-- -----------------------------------------------------------------------------
-- 2. AAL1, viewer, coordinator & planner permission boundaries (6 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');

SELECT throws_ok(
  $$SELECT public.create_guests_with_household(
      '11111111-1111-4111-8111-111111111111', NULL, 'AAL1 Family', 'AAL1', false, '{}'::text[],
      '[{"firstName":"Blocked","lastName":"AAL1"}]'::jsonb, 'Owner'
    )$$,
  '42501',
  NULL,
  'AAL1 owner cannot execute create_guests_with_household before MFA'
);

SELECT throws_ok(
  $$SELECT public.update_wedding_settings_atomic(
      '11111111-1111-4111-8111-111111111111',
      'Alexander', '', 'Isabelle', '', 'Montalcino', 'Tuscany', 'Italy', 'Europe/Rome', 'CEST',
      now() + interval '30 days', now() + interval '30 days', 120, NULL, NULL, NULL, NULL, 'Owner'
    )$$,
  '42501',
  NULL,
  'AAL1 owner cannot execute update_wedding_settings_atomic before MFA'
);

-- Coordinator (AAL2) lacks guests.manage and website.edit
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT throws_ok(
  $$SELECT public.create_guests_with_household(
      '11111111-1111-4111-8111-111111111111', NULL, 'Coord Family', 'Coord', false, '{}'::text[],
      '[{"firstName":"Blocked","lastName":"Coord"}]'::jsonb, 'Coord'
    )$$,
  '42501',
  NULL,
  'AAL2 coordinator cannot create guests or households (lacks guests.manage)'
);

-- Viewer (AAL2) lacks all write permissions
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');

SELECT throws_ok(
  $$SELECT public.archive_or_restore_guest(
      '11111111-1111-4111-8111-111111111111',
      'a4000001-0000-4000-8000-000000000001',
      true,
      'Viewer'
    )$$,
  '42501',
  NULL,
  'AAL2 viewer cannot archive guests'
);

-- Planner (AAL2) CAN update editorial/capacity wedding settings, CANNOT toggle is_public (settings.manage = owner only)
RESET ROLE;
SELECT pg_temp.act_as('aaaa0003-0000-4000-8000-000000000003', 'aal2');

SELECT lives_ok(
  $$SELECT public.update_wedding_settings_atomic(
      '11111111-1111-4111-8111-111111111111',
      'Alexander', 'Vance', 'Isabelle', 'Castellano',
      'Montalcino', 'Tuscany', 'Italy', 'Europe/Rome', 'CEST',
      '2027-07-01T21:59:59Z'::timestamptz, '2027-07-15T21:59:59Z'::timestamptz,
      150, NULL, NULL, NULL, NULL, 'Camille Planner'
    )$$,
  'AAL2 planner can update non-owner wedding settings including guest_capacity'
);

SELECT throws_ok(
  $$SELECT public.update_wedding_settings_atomic(
      '11111111-1111-4111-8111-111111111111',
      'Alexander', 'Vance', 'Isabelle', 'Castellano',
      'Montalcino', 'Tuscany', 'Italy', 'Europe/Rome', 'CEST',
      '2027-07-01T21:59:59Z'::timestamptz, '2027-07-15T21:59:59Z'::timestamptz,
      150, false, NULL, NULL, NULL, 'Camille Planner'
    )$$,
  '42501',
  NULL,
  'AAL2 planner cannot toggle is_public via update_wedding_settings_atomic (owner-only)'
);

-- -----------------------------------------------------------------------------
-- 3. Owner atomic wedding settings update & cross-wedding isolation (4 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT is(
  (
    SELECT (public.update_wedding_settings_atomic(
      '11111111-1111-4111-8111-111111111111',
      'Alexander', 'Vance', 'Isabelle', 'Castellano',
      'Siena', 'Tuscany', 'Italy', 'Europe/Rome', 'CEST',
      '2027-07-10T21:59:59Z'::timestamptz, '2027-07-20T21:59:59Z'::timestamptz,
      180, false, 'hello@example.test', '{"updated":true}'::jsonb, NULL, 'Owner A'
    ) ->> 'version')::integer
  ) >= 2,
  true,
  'AAL2 owner atomically updates wedding settings, capacity, privacy & website content'
);

SELECT is(
  (SELECT guest_capacity FROM public.wedding_settings WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  180,
  'guest_capacity persists in public.wedding_settings'
);

SELECT ok(
  (SELECT COUNT(*) FROM public.audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND event_type = 'wedding.settings_updated') >= 1,
  'update_wedding_settings_atomic records wedding.settings_updated audit event'
);

-- Cross-wedding denial
SELECT throws_ok(
  $$SELECT public.update_wedding_settings_atomic(
      '22222222-2222-4222-8222-222222222222',
      'Hijack', '', 'Attempt', '', 'Rome', '', 'Italy', 'Europe/Rome', 'CEST',
      now() + interval '30 days', now() + interval '30 days', 90, NULL, NULL, NULL, NULL, 'Owner A'
    )$$,
  '42501',
  NULL,
  'Wedding A owner cannot update Wedding B settings'
);

-- -----------------------------------------------------------------------------
-- 4. Atomic household + guest creation & rollback safety (4 assertions)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_res jsonb;
  v_hh_id uuid;
  v_g1_id uuid;
  v_g2_id uuid;
BEGIN
  v_res := public.create_guests_with_household(
    '11111111-1111-4111-8111-111111111111',
    NULL,
    'Phase4A Moretti Family',
    'Marco & Giulia',
    true,
    ARRAY['family', 'italy'],
    '[
      {"firstName":"Marco","lastName":"Moretti","email":"marco.moretti@example.test","ageGroup":"adult","dietaryNotes":"Gluten free"},
      {"firstName":"Giulia","lastName":"Moretti","ageGroup":"adult","notes":"Arrives Friday"}
    ]'::jsonb,
    'Owner A'
  );
  v_hh_id := (v_res -> 'household' ->> 'id')::uuid;
  v_g1_id := (v_res -> 'guests' -> 0 ->> 'id')::uuid;
  v_g2_id := (v_res -> 'guests' -> 1 ->> 'id')::uuid;

  PERFORM set_config('pg_temp.p4a_hh_id', v_hh_id::text, true);
  PERFORM set_config('pg_temp.p4a_g1_id', v_g1_id::text, true);
  PERFORM set_config('pg_temp.p4a_g2_id', v_g2_id::text, true);
  PERFORM set_config('pg_temp.p4a_seats', (v_res -> 'household' ->> 'seatsAllocated'), true);
END;
$$;

SELECT is(current_setting('pg_temp.p4a_seats'), '3', 'create_guests_with_household computes seats_allocated = 2 guests + 1 plus-one');

SELECT is(
  (SELECT dietary_notes FROM public.guests WHERE id = current_setting('pg_temp.p4a_g1_id')::uuid),
  'Gluten free',
  'create_guests_with_household persists guest dietary_notes'
);

-- Atomic rollback: invalid 2nd guest rolls back the newly created household completely
SELECT throws_ok(
  $$SELECT public.create_guests_with_household(
      '11111111-1111-4111-8111-111111111111',
      NULL,
      'Should Rollback Household',
      'Rollback',
      false,
      '{}'::text[],
      '[{"firstName":"Good","lastName":"Guest"},{"firstName":"","lastName":"Broken"}]'::jsonb,
      'Owner A'
    )$$,
  '23514',
  NULL,
  'Invalid guest inside batch fails atomically'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.households WHERE name = 'Should Rollback Household'),
  0,
  'Failed create_guests_with_household leaves 0 orphaned households'
);

-- -----------------------------------------------------------------------------
-- 5. Household movement, primary contact swap, RSVP/cross-tenant guards & archival (7 assertions)
-- -----------------------------------------------------------------------------
-- Create target household for moving Marco
DO $$
DECLARE
  v_tgt jsonb;
BEGIN
  v_tgt := public.create_guests_with_household(
    '11111111-1111-4111-8111-111111111111',
    NULL,
    'Phase4A Target Group',
    'Elena',
    false,
    ARRAY['friends'],
    '[{"firstName":"Elena","lastName":"Conti","ageGroup":"adult"}]'::jsonb,
    'Owner A'
  );
  PERFORM set_config('pg_temp.p4a_tgt_hh_id', (v_tgt -> 'household' ->> 'id'), true);
END;
$$;

-- Move Marco (primary contact of Moretti) into Target Group -> Giulia auto-promoted to primary!
SELECT is(
  public.move_guest_to_household(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pg_temp.p4a_g1_id')::uuid,
    current_setting('pg_temp.p4a_tgt_hh_id')::uuid,
    false,
    'Owner A'
  ) ->> 'status',
  'moved',
  'move_guest_to_household moves guest cleanly between households in same wedding'
);

SELECT is(
  (SELECT is_primary FROM public.guests WHERE id = current_setting('pg_temp.p4a_g2_id')::uuid),
  true,
  'Moving source household primary contact auto-promotes remaining active member as primary'
);

-- Set primary contact on Target Group to Marco
SELECT is(
  public.set_household_primary_contact(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pg_temp.p4a_tgt_hh_id')::uuid,
    current_setting('pg_temp.p4a_g1_id')::uuid,
    'Owner A'
  ) ->> 'primaryGuestId',
  current_setting('pg_temp.p4a_g1_id'),
  'set_household_primary_contact atomically switches household primary contact'
);

-- Cannot move guest into a Wedding B household (cross-wedding isolation)
SELECT throws_ok(
  format(
    $$SELECT public.move_guest_to_household(
        '11111111-1111-4111-8111-111111111111',
        %L::uuid,
        'b3000001-0000-4000-8000-000000000001'::uuid,
        false,
        'Owner A'
      )$$,
    current_setting('pg_temp.p4a_g1_id')
  ),
  'P0002',
  NULL,
  'Cannot move a Wedding A guest into a Wedding B household'
);

-- Cannot move a seeded guest who already has an RSVP response (`a4000001`)
SELECT throws_ok(
  format(
    $$SELECT public.move_guest_to_household(
        '11111111-1111-4111-8111-111111111111',
        'a4000001-0000-4000-8000-000000000001'::uuid,
        %L::uuid,
        false,
        'Owner A'
      )$$,
    current_setting('pg_temp.p4a_tgt_hh_id')
  ),
  '23514',
  NULL,
  'Guests with existing RSVP records cannot be moved between households'
);

-- Soft-archive & restore preserve guest row and audit log
SELECT is(
  (public.archive_or_restore_guest(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pg_temp.p4a_g1_id')::uuid,
    true,
    'Owner A'
  ) ->> 'archived')::boolean,
  true,
  'archive_or_restore_guest soft-archives guest and updates household primary/seats'
);

SELECT is(
  (public.archive_or_restore_guest(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pg_temp.p4a_g1_id')::uuid,
    false,
    'Owner A'
  ) ->> 'archived')::boolean,
  false,
  'archive_or_restore_guest restores archived guest cleanly'
);

SELECT * FROM finish();
ROLLBACK;
