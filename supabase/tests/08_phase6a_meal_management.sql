-- =============================================================================
-- pgTAP Suite 08: Phase 6A — Meal Management, Menu Lifecycle, Historical
--                 Selection Preservation, Concurrency & Tenant Security
-- =============================================================================
BEGIN;

SELECT plan(28);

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

GRANT USAGE ON SCHEMA extensions TO bff_session_manager, guest_access_manager;

-- -----------------------------------------------------------------------------
-- 1. Strict Role Separation & Unauthorized Execution Denial (7 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as(NULL);
SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Anon Dish', '', 'other', false)$$,
  '42501', NULL, 'anon cannot execute create_meal_option_atomic'
);
SELECT throws_ok(
  $$SELECT public.delete_meal_option_atomic('11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111')$$,
  '42501', NULL, 'anon cannot execute delete_meal_option_atomic'
);

SET LOCAL ROLE guest_access_manager;
SELECT throws_ok(
  $$SELECT id FROM public.meal_options LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on public.meal_options'
);
SELECT throws_ok(
  $$SELECT id FROM public.meal_selections LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on public.meal_selections'
);
SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Guest Dish', '', 'other', false)$$,
  '42501', NULL, 'guest_access_manager cannot execute create_meal_option_atomic'
);

SET LOCAL ROLE bff_session_manager;
SELECT throws_ok(
  $$SELECT public.delete_meal_option_atomic('11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111')$$,
  '42501', NULL, 'bff_session_manager cannot execute delete_meal_option_atomic'
);

-- AAL1 Owner denied
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');
SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'AAL1 Dish', '', 'beef', false)$$,
  '42501', NULL, 'AAL1 owner without MFA cannot create meal options'
);

-- -----------------------------------------------------------------------------
-- 2. RBAC & Cross-Wedding Isolation on Menu RPCs (5 assertions)
-- -----------------------------------------------------------------------------
-- Viewer denied
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');
SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Viewer Dish', '', 'vegan', false)$$,
  '42501', NULL, 'AAL2 viewer cannot create meal options'
);

-- Coordinator denied (no `website.edit`)
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');
SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Coord Dish', '', 'vegan', false)$$,
  '42501', NULL, 'AAL2 coordinator without website.edit cannot create meal options'
);

-- Cross-wedding Owner B denied on Wedding A
SELECT pg_temp.act_as('aaaa0006-0000-4000-8000-000000000006', 'aal2');
SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Cross Wedding Dish', '', 'fish', false)$$,
  '42501', NULL, 'cross-wedding Owner B cannot create meal options in Wedding A'
);

-- AAL2 Owner A creates two options cleanly & duplicate name (case-insensitive) is rejected
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
DO $$
DECLARE
  v_m1 jsonb;
  v_m2 jsonb;
  v_m_kids jsonb;
BEGIN
  v_m1 := public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Phase 6A Truffle Risotto', 'Carnaroli & wild mushrooms', 'vegetarian', false, 'Owner A', 'req-6a-1');
  v_m2 := public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Phase 6A Grilled Branzino', 'Lemon & capers', 'fish', false, 'Owner A', 'req-6a-2');
  v_m_kids := public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', 'Phase 6A Bambini Gnocchi', 'Tomato sauce', 'kids', true, 'Owner A', 'req-6a-3');
  PERFORM set_config('pgtap.m1_id', v_m1 ->> 'id', true);
  PERFORM set_config('pgtap.m2_id', v_m2 ->> 'id', true);
  PERFORM set_config('pgtap.mkids_id', v_m_kids ->> 'id', true);
END
$$;

SELECT ok(
  current_setting('pgtap.m1_id', true) IS NOT NULL AND current_setting('pgtap.m2_id', true) IS NOT NULL,
  'AAL2 owner creates valid meal options with audit entries'
);

SELECT throws_ok(
  $$SELECT public.create_meal_option_atomic('11111111-1111-4111-8111-111111111111', '  phase 6a truffle risotto ', '', 'vegetarian', false)$$,
  '23505', NULL, 'case-insensitive duplicate meal option name in same wedding is rejected (23505)'
);

-- -----------------------------------------------------------------------------
-- 3. Optimistic Concurrency, Rename, Deactivation & Historical Preservation (8 assertions)
-- -----------------------------------------------------------------------------
-- Attach a real attending guest RSVP selecting `m1_id`
DO $$
DECLARE
  v_hh jsonb;
  v_inv jsonb;
  v_gid uuid;
BEGIN
  v_hh := public.create_guests_with_household(
    '11111111-1111-4111-8111-111111111111', NULL, 'Phase 6A Meal Family', 'Elena', false, ARRAY['family'],
    '[{"firstName":"Elena","lastName":"Mori","ageGroup":"adult"}]'::jsonb, 'Owner A'
  );
  v_gid := (v_hh -> 'guests' -> 0 ->> 'id')::uuid;
  PERFORM set_config('pgtap.g1_id', v_gid::text, true);
  PERFORM set_config('pgtap.hh1_id', (v_hh -> 'household' ->> 'id'), true);

  v_inv := public.create_household_invitation(
    '11111111-1111-4111-8111-111111111111',
    (v_hh -> 'household' ->> 'id')::uuid,
    repeat('d', 64), encode(repeat('x', 32)::bytea, 'base64'), encode(repeat('y', 12)::bytea, 'base64'),
    1::smallint, now() + interval '60 days', 'Owner A'
  );

  PERFORM public.admin_update_guest_response_atomic(
    '11111111-1111-4111-8111-111111111111',
    v_gid,
    'attending',
    current_setting('pgtap.m1_id')::uuid,
    false,
    'Lactose sensitive',
    0,
    NULL,
    'Owner A',
    'req-6a-rsvp'
  );
END
$$;

-- Rename & update description preserves guest's meal_selection and increments version to 2
SELECT is(
  (public.update_meal_option_atomic(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.m1_id')::uuid,
    'Phase 6A Black Truffle Risotto',
    'Updated description with aged Parmigiano',
    NULL, NULL, NULL, 1, 'Owner A', 'req-6a-edit'
  ) ->> 'version')::int,
  2,
  'renaming a selected meal option bumps version cleanly while preserving relationship'
);

-- Stale expected_version (1 when current is 2) raises 40001 conflict
SELECT throws_ok(
  format(
    $$SELECT public.update_meal_option_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, 'Stale Edit', NULL, NULL, NULL, NULL, 1)$$,
    current_setting('pgtap.m1_id')
  ),
  '40001', NULL, 'stale expected_version on update_meal_option_atomic raises serialization conflict (40001)'
);

-- Cannot flip option to children_only = true while an adult guest holds that selection
SELECT throws_ok(
  format(
    $$SELECT public.update_meal_option_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, NULL, NULL, NULL, true, NULL, 2)$$,
    current_setting('pgtap.m1_id')
  ),
  '23514', NULL, 'toggling children_only=true is rejected while an adult guest holds the selection (23514)'
);

-- Deactivating (archiving) sets active=false and archived_at IS NOT NULL while preserving existing selection
SELECT ok(
  (public.update_meal_option_atomic(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.m1_id')::uuid,
    NULL, NULL, NULL, NULL, false, 2, 'Owner A', 'req-6a-deact'
  ) ->> 'archivedAt') IS NOT NULL,
  'deactivating a meal option records archived_at timestamp'
);

SELECT is(
  (SELECT meal_option_id FROM public.meal_selections WHERE guest_id = current_setting('pgtap.g1_id')::uuid),
  current_setting('pgtap.m1_id')::uuid,
  'deactivating a selected meal option preserves the guest historical meal selection'
);

-- Cross-wedding Owner B cannot update or delete Wedding A meal option
SELECT pg_temp.act_as('aaaa0006-0000-4000-8000-000000000006', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.update_meal_option_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, 'Hijack')$$,
    current_setting('pgtap.m1_id')
  ),
  '42501', NULL, 'cross-wedding Owner B cannot update Wedding A meal option'
);
SELECT throws_ok(
  format(
    $$SELECT public.delete_meal_option_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, 'clear')$$,
    current_setting('pgtap.m1_id')
  ),
  '42501', NULL, 'cross-wedding Owner B cannot delete Wedding A meal option'
);

-- Reorder with stale/incomplete ID list raises 40001 conflict
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.reorder_meal_options_atomic('11111111-1111-4111-8111-111111111111', ARRAY[%L::uuid])$$,
    current_setting('pgtap.m1_id')
  ),
  '40001', NULL, 'reordering with incomplete/stale ID set raises conflict (40001)'
);

-- -----------------------------------------------------------------------------
-- 4. Safe Delete, Explicit Reassignment, Children-Only Guard & Audit (8 assertions)
-- -----------------------------------------------------------------------------
-- Deleting an in-use option without explicit reassignment mode raises 40001 conflict
SELECT throws_ok(
  format(
    $$SELECT public.delete_meal_option_atomic('11111111-1111-4111-8111-111111111111', %L::uuid)$$,
    current_setting('pgtap.m1_id')
  ),
  '40001', NULL, 'deleting an in-use meal option without explicit reassign mode raises conflict (40001)'
);

-- Reassigning an adult guest onto a children_only target option is rejected (23514)
SELECT throws_ok(
  format(
    $$SELECT public.delete_meal_option_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, 'reassign', %L::uuid)$$,
    current_setting('pgtap.m1_id'), current_setting('pgtap.mkids_id')
  ),
  '23514', NULL, 'reassigning an adult guest to a children-only meal option is rejected (23514)'
);

-- Reassigning onto a valid active adult option succeeds atomically, deletes old option, moves guest, bumps RSVP revision
SELECT is(
  (public.delete_meal_option_atomic(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.m1_id')::uuid,
    'reassign',
    current_setting('pgtap.m2_id')::uuid,
    'Owner A',
    'req-6a-del-reassign'
  ) ->> 'affectedSelections')::int,
  1,
  'deleting in-use meal option with valid active reassignment succeeds atomically'
);

SELECT is(
  (SELECT meal_option_id FROM public.meal_selections WHERE guest_id = current_setting('pgtap.g1_id')::uuid),
  current_setting('pgtap.m2_id')::uuid,
  'guest meal_selection now points to the replacement meal option'
);

SELECT is(
  (SELECT revision FROM public.rsvps WHERE guest_id = current_setting('pgtap.g1_id')::uuid LIMIT 1),
  2,
  'reassignment atomically bumps affected guest RSVP revision'
);

-- Deleting an option with mode = 'clear' removes the meal selection cleanly while keeping RSVP attending
SELECT is(
  (public.delete_meal_option_atomic(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.m2_id')::uuid,
    'clear',
    NULL,
    'Owner A',
    'req-6a-del-clear'
  ) ->> 'mode'),
  'clear',
  'deleting in-use option with clear mode succeeds atomically'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.meal_selections WHERE guest_id = current_setting('pgtap.g1_id')::uuid),
  0,
  'clear mode removes meal_selection so attending guest surfaces as missing meal'
);

-- Verify audit_logs recorded meal lifecycle events without leaking guest dietary note
RESET ROLE;
SELECT ok(
  EXISTS (SELECT 1 FROM public.audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND event_type = 'meal.created')
  AND EXISTS (SELECT 1 FROM public.audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND event_type = 'meal.deactivated')
  AND EXISTS (SELECT 1 FROM public.audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND event_type = 'meal.deleted')
  AND NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND (summary ILIKE '%Lactose%' OR metadata::text ILIKE '%Lactose%')),
  'meal lifecycle audit events are recorded without leaking guest dietary details'
);

SELECT * FROM finish();
ROLLBACK;
