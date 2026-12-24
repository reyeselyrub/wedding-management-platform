-- =============================================================================
-- pgTAP Suite 07: Phase 5 — Real RSVP System, Transactional Persistence,
--                 Concurrency, Idempotency & Attendance Integrity
-- =============================================================================
BEGIN;

SELECT plan(30);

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
-- 1. Strict Role Separation & Zero Direct Table Access (7 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT public.guest_submit_rsvp_atomic(repeat('a', 64), '[]'::jsonb)$$,
  '42501', NULL, 'anon cannot execute guest_submit_rsvp_atomic'
);

SELECT throws_ok(
  $$SELECT public.admin_update_guest_response_atomic('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444441', 'attending')$$,
  '42501', NULL, 'anon cannot execute admin_update_guest_response_atomic'
);

SET LOCAL ROLE bff_session_manager;
SELECT throws_ok(
  $$SELECT public.guest_submit_rsvp_atomic(repeat('a', 64), '[]'::jsonb)$$,
  '42501', NULL, 'bff_session_manager cannot execute guest_submit_rsvp_atomic'
);

SELECT throws_ok(
  $$SELECT public.admin_update_guest_response_atomic('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444441', 'attending')$$,
  '42501', NULL, 'bff_session_manager cannot execute admin_update_guest_response_atomic'
);

SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
SELECT throws_ok(
  $$SELECT public.guest_submit_rsvp_atomic(repeat('a', 64), '[]'::jsonb)$$,
  '42501', NULL, 'authenticated owner cannot execute guest_submit_rsvp_atomic directly'
);

SET LOCAL ROLE guest_access_manager;
SELECT throws_ok(
  $$SELECT id FROM public.rsvps LIMIT 1$$,
  '42501', NULL, 'guest_access_manager has zero direct SELECT on public.rsvps'
);

SELECT throws_ok(
  $$SELECT public.admin_update_guest_response_atomic('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444441', 'attending')$$,
  '42501', NULL, 'guest_access_manager cannot execute admin_update_guest_response_atomic'
);

-- -----------------------------------------------------------------------------
-- 2. Fixture setup: Household with adult + child + plus-one allowed & another without plus-one
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

DO $$
DECLARE
  v_res jsonb;
  v_res2 jsonb;
  v_inv jsonb;
  v_inv2 jsonb;
  v_meal_adult uuid;
  v_meal_kids uuid;
  v_event_ceremony uuid;
  v_event_reception uuid;
BEGIN
  -- Ensure Wedding A has active adult & children_only meals plus future deadlines
  RESET ROLE;
  UPDATE public.wedding_settings
     SET rsvp_deadline = now() + interval '30 days',
         rsvp_editable_until = now() + interval '45 days'
   WHERE wedding_id = '11111111-1111-4111-8111-111111111111';

  SELECT id INTO v_meal_adult
    FROM public.meal_options
   WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
     AND active = true
     AND children_only = false
   ORDER BY sort_order ASC
   LIMIT 1;

  IF v_meal_adult IS NULL THEN
    INSERT INTO public.meal_options (wedding_id, label, description, category, children_only, active, sort_order)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Herb Roasted Chicken', 'Free-range breast', 'chicken', false, true, 1)
    RETURNING id INTO v_meal_adult;
  END IF;

  SELECT id INTO v_meal_kids
    FROM public.meal_options
   WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
     AND active = true
     AND children_only = true
   ORDER BY sort_order ASC
   LIMIT 1;

  IF v_meal_kids IS NULL THEN
    INSERT INTO public.meal_options (wedding_id, label, description, category, children_only, active, sort_order)
    VALUES ('11111111-1111-4111-8111-111111111111', 'Junior Pasta', 'Butter & parmesan', 'kids', true, true, 2)
    RETURNING id INTO v_meal_kids;
  END IF;

  SELECT id INTO v_event_ceremony
    FROM public.events
   WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
     AND kind = 'ceremony'
   LIMIT 1;

  SELECT id INTO v_event_reception
    FROM public.events
   WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
     AND kind = 'reception'
   LIMIT 1;

  PERFORM set_config('pgtap.meal_adult', v_meal_adult::text, true);
  PERFORM set_config('pgtap.meal_kids', v_meal_kids::text, true);
  PERFORM set_config('pgtap.event_ceremony', v_event_ceremony::text, true);
  PERFORM set_config('pgtap.event_reception', v_event_reception::text, true);

  PERFORM pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

  -- Household 1: adult + child, plus_one_allowed = true
  v_res := public.create_guests_with_household(
    '11111111-1111-4111-8111-111111111111',
    NULL,
    'Phase 5 RSVP Family',
    'Clara & Leo',
    true,
    ARRAY['family'],
    '[{"firstName":"Clara","lastName":"Rinaldi","email":"clara@example.test","ageGroup":"adult"},{"firstName":"Leo","lastName":"Rinaldi","ageGroup":"child"}]'::jsonb,
    'Owner A'
  );
  PERFORM set_config('pgtap.hh1_id', v_res -> 'household' ->> 'id', true);
  PERFORM set_config('pgtap.g1_adult', v_res -> 'guests' -> 0 ->> 'id', true);
  PERFORM set_config('pgtap.g1_child', v_res -> 'guests' -> 1 ->> 'id', true);

  v_inv := public.create_household_invitation(
    '11111111-1111-4111-8111-111111111111',
    (v_res -> 'household' ->> 'id')::uuid,
    repeat('5', 64),
    encode(repeat('c', 32)::bytea, 'base64'),
    encode(repeat('a', 12)::bytea, 'base64'),
    1::smallint,
    now() + interval '90 days',
    'Owner A'
  );
  PERFORM set_config('pgtap.inv1_id', v_inv ->> 'id', true);

  -- Household 2: single adult, plus_one_allowed = false, restricted strictly to ceremony event
  v_res2 := public.create_guests_with_household(
    '11111111-1111-4111-8111-111111111111',
    NULL,
    'Phase 5 Solo Guest',
    'Nora Bellini',
    false,
    ARRAY['friends'],
    '[{"firstName":"Nora","lastName":"Bellini","email":"nora@example.test","ageGroup":"adult"}]'::jsonb,
    'Owner A'
  );
  PERFORM set_config('pgtap.hh2_id', v_res2 -> 'household' ->> 'id', true);
  PERFORM set_config('pgtap.g2_adult', v_res2 -> 'guests' -> 0 ->> 'id', true);

  INSERT INTO public.event_invitations (wedding_id, household_id, event_id)
  VALUES ('11111111-1111-4111-8111-111111111111', (v_res2 -> 'household' ->> 'id')::uuid, v_event_ceremony);

  v_inv2 := public.create_household_invitation(
    '11111111-1111-4111-8111-111111111111',
    (v_res2 -> 'household' ->> 'id')::uuid,
    repeat('6', 64),
    encode(repeat('e', 32)::bytea, 'base64'),
    encode(repeat('f', 12)::bytea, 'base64'),
    1::smallint,
    now() + interval '90 days',
    'Owner A'
  );
  PERFORM set_config('pgtap.inv2_id', v_inv2 ->> 'id', true);
END
$$;

-- Create isolated guest sessions for both households as `guest_access_manager`
SET LOCAL ROLE guest_access_manager;
SELECT is(
  public.guest_verify_invitation_and_create_session(repeat('5', 64), repeat('7', 64), repeat('8', 64), 3600) ->> 'status',
  'ok',
  'guest_access_manager creates verified guest session for Household 1'
);
SELECT is(
  public.guest_verify_invitation_and_create_session(repeat('6', 64), repeat('9', 64), repeat('0', 64), 3600) ->> 'status',
  'ok',
  'guest_access_manager creates verified guest session for Household 2'
);

-- -----------------------------------------------------------------------------
-- 3. Transactional Mixed Household RSVP + Plus-One + Song + Message (6 assertions)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_submit jsonb;
BEGIN
  v_submit := public.guest_submit_rsvp_atomic(
    repeat('7', 64),
    jsonb_build_array(
      jsonb_build_object(
        'guestId', current_setting('pgtap.g1_adult'),
        'attending', true,
        'mealOptionId', current_setting('pgtap.meal_adult'),
        'dietaryRestrictions', 'Coeliac allergy private'
      ),
      jsonb_build_object(
        'guestId', current_setting('pgtap.g1_child'),
        'attending', false
      )
    ),
    jsonb_build_object(
      'fullName', 'Matteo Conti',
      'mealOptionId', current_setting('pgtap.meal_adult'),
      'dietaryRestrictions', 'Nut free private'
    ),
    jsonb_build_object('title', 'Volare', 'artist', 'Domenico Modugno'),
    'So excited to celebrate with you both!',
    0,
    'idem-key-hh1-initial-001',
    repeat('a', 64),
    NULL,
    'req-pgtap-001'
  );
  PERFORM set_config('pgtap.submit1', v_submit::text, true);
END
$$;

SELECT is(
  (current_setting('pgtap.submit1')::jsonb -> 'rsvp' ->> 'revision')::int,
  1,
  'initial transactional household RSVP commits with revision 1'
);

SELECT is(
  current_setting('pgtap.submit1')::jsonb -> 'rsvp' -> 'plusOne' ->> 'fullName',
  'Matteo Conti',
  'authorized plus-one is created atomically and returned in RSVP projection'
);

SELECT is(
  (public.guest_session_validate(repeat('7', 64)) -> 'invitationContext' -> 'rsvp' ->> 'message'),
  'So excited to celebrate with you both!',
  'subsequent guest_session_validate hydrates persisted RSVP with message, song, and plus-one'
);

-- Verify invitation status & non-sensitive audit log (NO dietary note or message body in audit_logs)
RESET ROLE;
SELECT is(
  (SELECT status FROM public.invitations WHERE id = current_setting('pgtap.inv1_id')::uuid),
  'rsvp_complete',
  'invitation status updates to rsvp_complete upon committed attending RSVP'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.audit_logs
     WHERE household_id = current_setting('pgtap.hh1_id')::uuid
       AND event_type = 'rsvp.submitted'
       AND metadata ->> 'source' = 'guest'
       AND metadata ->> 'requestId' = 'req-pgtap-001'
       AND summary NOT ILIKE '%Coeliac%'
       AND metadata::text NOT ILIKE '%Coeliac%'
       AND metadata::text NOT ILIKE '%Nut free%'
       AND metadata::text NOT ILIKE '%celebrate%'
  ),
  'rsvp.submitted audit entry records non-sensitive metadata without leaking dietary or message content'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.guests WHERE household_id = current_setting('pgtap.hh1_id')::uuid AND plus_one_of IS NOT NULL AND archived_at IS NULL),
  1,
  'exactly one active plus-one guest record exists for Household 1'
);

-- -----------------------------------------------------------------------------
-- 4. Idempotency Replay & Payload Mismatch Protection (3 assertions)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE guest_access_manager;
SELECT is(
  (public.guest_submit_rsvp_atomic(
    repeat('7', 64),
    jsonb_build_array(
      jsonb_build_object('guestId', current_setting('pgtap.g1_adult'), 'attending', true, 'mealOptionId', current_setting('pgtap.meal_adult')),
      jsonb_build_object('guestId', current_setting('pgtap.g1_child'), 'attending', false)
    ),
    jsonb_build_object('fullName', 'Matteo Conti', 'mealOptionId', current_setting('pgtap.meal_adult')),
    jsonb_build_object('title', 'Volare', 'artist', 'Domenico Modugno'),
    'So excited to celebrate with you both!',
    0,
    'idem-key-hh1-initial-001',
    repeat('a', 64)
  ) ->> 'idempotentReplay')::boolean,
  true,
  'replaying identical idempotency key and hash returns idempotentReplay = true even with original expected_revision 0'
);

SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(
          jsonb_build_object('guestId', %L, 'attending', false),
          jsonb_build_object('guestId', %L, 'attending', false)
        ),
        NULL, NULL, '', 0, 'idem-key-hh1-initial-001', %L
      )$$,
    repeat('7', 64), current_setting('pgtap.g1_adult'), current_setting('pgtap.g1_child'), repeat('b', 64)
  ),
  'P0008', NULL, 'reusing an idempotency key with a different payload hash is rejected (P0008)'
);

RESET ROLE;
SELECT is(
  (SELECT COUNT(*)::int FROM public.audit_logs WHERE household_id = current_setting('pgtap.hh1_id')::uuid AND event_type = 'rsvp.submitted'),
  1,
  'idempotent replay does not create duplicate audit_logs entries'
);

-- -----------------------------------------------------------------------------
-- 5. Optimistic Concurrency Control, Guest Edit & Plus-One Removal (4 assertions)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE guest_access_manager;
SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(
          jsonb_build_object('guestId', %L, 'attending', false),
          jsonb_build_object('guestId', %L, 'attending', false)
        ),
        NULL, NULL, '', 0
      )$$,
    repeat('7', 64), current_setting('pgtap.g1_adult'), current_setting('pgtap.g1_child')
  ),
  '40001', NULL, 'stale expected_revision (0 when current is 1) raises serialization conflict (40001)'
);

SELECT is(
  (public.guest_submit_rsvp_atomic(
    repeat('7', 64),
    jsonb_build_array(
      jsonb_build_object('guestId', current_setting('pgtap.g1_adult'), 'attending', false),
      jsonb_build_object('guestId', current_setting('pgtap.g1_child'), 'attending', false)
    ),
    NULL,
    NULL,
    'Sorry we have to miss it!',
    1,
    'idem-key-hh1-edit-002',
    repeat('c', 64)
  ) -> 'rsvp' ->> 'revision')::int,
  2,
  'valid guest edit with expected_revision 1 bumps revision to 2 and removes plus-one'
);

RESET ROLE;
SELECT is(
  (SELECT status FROM public.invitations WHERE id = current_setting('pgtap.inv1_id')::uuid),
  'declined',
  'declining all household members updates invitation status to declined'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.guests WHERE household_id = current_setting('pgtap.hh1_id')::uuid AND plus_one_of IS NOT NULL AND archived_at IS NULL),
  0,
  'removing plus-one archives the plus-one guest record cleanly'
);

-- -----------------------------------------------------------------------------
-- 6. Security & Domain Rejections: Plus-One, Event Eligibility, Meal, Cross-Household, Deadline (5 assertions)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE guest_access_manager;

-- Unauthorized plus-one on Household 2 (plus_one_allowed = false)
SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(jsonb_build_object('guestId', %L, 'attending', true, 'mealOptionId', %L)),
        jsonb_build_object('fullName', 'Sneaky Plusone', 'mealOptionId', %L)
      )$$,
    repeat('9', 64), current_setting('pgtap.g2_adult'), current_setting('pgtap.meal_adult'), current_setting('pgtap.meal_adult')
  ),
  '42501', NULL, 'unauthorized plus-one submission is rejected (42501)'
);

-- Unauthorized event ID (Household 2 is restricted strictly to ceremony, NOT reception)
SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(jsonb_build_object('guestId', %L, 'attending', true, 'mealOptionId', %L)),
        NULL, NULL, '', NULL, NULL, NULL, %L::uuid
      )$$,
    repeat('9', 64), current_setting('pgtap.g2_adult'), current_setting('pgtap.meal_adult'), current_setting('pgtap.event_reception')
  ),
  'P0007', NULL, 'submitting RSVP for an event the household is not invited to is rejected (P0007)'
);

-- Children-only meal option assigned to adult guest
SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(jsonb_build_object('guestId', %L, 'attending', true, 'mealOptionId', %L))
      )$$,
    repeat('9', 64), current_setting('pgtap.g2_adult'), current_setting('pgtap.meal_kids')
  ),
  '23514', NULL, 'children-only meal option for adult guest is rejected (23514)'
);

-- Cross-household guest ID injection
SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(jsonb_build_object('guestId', %L, 'attending', true, 'mealOptionId', %L))
      )$$,
    repeat('9', 64), current_setting('pgtap.g1_adult'), current_setting('pgtap.meal_adult')
  ),
  '42501', NULL, 'submitting another household guest ID is rejected (42501)'
);

-- Deadline passed rejection
RESET ROLE;
UPDATE public.wedding_settings
   SET rsvp_deadline = now() - interval '1 hour',
       rsvp_editable_until = now() - interval '1 hour'
 WHERE wedding_id = '11111111-1111-4111-8111-111111111111';

SET LOCAL ROLE guest_access_manager;
SELECT throws_ok(
  format(
    $$SELECT public.guest_submit_rsvp_atomic(
        %L,
        jsonb_build_array(jsonb_build_object('guestId', %L, 'attending', true, 'mealOptionId', %L))
      )$$,
    repeat('9', 64), current_setting('pgtap.g2_adult'), current_setting('pgtap.meal_adult')
  ),
  'P0004', NULL, 'guest submission after rsvp_deadline is rejected (P0004)'
);

-- -----------------------------------------------------------------------------
-- 7. Administrative Override, AAL2/RBAC & Auditable Deadline Override (3 assertions)
-- -----------------------------------------------------------------------------
-- AAL2 Viewer denied
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');
SELECT throws_ok(
  format(
    $$SELECT public.admin_update_guest_response_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, 'attending', %L::uuid)$$,
    current_setting('pgtap.g2_adult'), current_setting('pgtap.meal_adult')
  ),
  '42501', NULL, 'AAL2 viewer cannot invoke admin_update_guest_response_atomic'
);

-- AAL1 Owner denied
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');
SELECT throws_ok(
  format(
    $$SELECT public.admin_update_guest_response_atomic('11111111-1111-4111-8111-111111111111', %L::uuid, 'attending', %L::uuid)$$,
    current_setting('pgtap.g2_adult'), current_setting('pgtap.meal_adult')
  ),
  '42501', NULL, 'AAL1 owner cannot invoke admin_update_guest_response_atomic'
);

-- AAL2 Owner succeeds past deadline with auditable deadlineOverride = true
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
SELECT is(
  (public.admin_update_guest_response_atomic(
    '11111111-1111-4111-8111-111111111111',
    current_setting('pgtap.g2_adult')::uuid,
    'attending',
    current_setting('pgtap.meal_adult')::uuid,
    false,
    'Vegetarian preference',
    0,
    NULL,
    'Owner A',
    'req-admin-override-1'
  ) ->> 'deadlineOverride')::boolean,
  true,
  'AAL2 owner can override past deadline and response records deadlineOverride = true'
);

SELECT * FROM finish();
ROLLBACK;
