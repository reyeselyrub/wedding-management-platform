-- =============================================================================
-- pgTAP Suite 02: Data Integrity, Composite Tenant FKs, Triggers & Atomic RPCs
-- =============================================================================
-- Runs inside a transaction that rolls back cleanly at the end.
-- Verifies database-enforced invariants independent of frontend or API logic.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgtap;

BEGIN;

SELECT plan(26);

-- -----------------------------------------------------------------------------
-- 1. Duplicate RSVP & uninvited event rejection
-- -----------------------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO public.rsvps (wedding_id, household_id, invitation_id, event_id, guest_id, status, updated_by_actor)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000001-0000-4000-8000-000000000001',
      'a5000001-0000-4000-8000-000000000001',
      'a1000002-0000-4000-8000-000000000002',
      'a4000001-0000-4000-8000-000000000001',
      'attending',
      'guest'
    )$$,
  '23505',
  NULL,
  'Duplicate RSVP for the same guest and event is rejected'
);

-- Household A2 is NOT invited to Brunch (a1000003)
SELECT throws_ok(
  $$INSERT INTO public.rsvps (wedding_id, household_id, invitation_id, event_id, guest_id, status, updated_by_actor)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000002-0000-4000-8000-000000000002',
      'a5000002-0000-4000-8000-000000000002',
      'a1000003-0000-4000-8000-000000000003',
      'a4000004-0000-4000-8000-000000000004',
      'attending',
      'guest'
    )$$,
  '23503',
  NULL,
  'RSVP to an event the household was never invited to is rejected'
);

-- -----------------------------------------------------------------------------
-- 2. Cross-tenant foreign key references structurally rejected
-- -----------------------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO public.guests (wedding_id, household_id, first_name, last_name)
    VALUES ('11111111-1111-4111-8111-111111111111', 'b3000001-0000-4000-8000-000000000001', 'Cross', 'Tenant')$$,
  '23503',
  NULL,
  'Guest in Wedding A cannot reference a household in Wedding B'
);

SELECT throws_ok(
  $$INSERT INTO public.seating_assignments (wedding_id, table_id, guest_id)
    VALUES ('11111111-1111-4111-8111-111111111111', 'b8000001-0000-4000-8000-000000000001', 'a4000003-0000-4000-8000-000000000003')$$,
  '23503',
  NULL,
  'Seating assignment in Wedding A cannot reference a table in Wedding B'
);

SELECT throws_ok(
  $$UPDATE public.meal_selections
       SET meal_option_id = 'b2000001-0000-4000-8000-000000000001'
     WHERE id = 'a7000001-0000-4000-8000-000000000001'$$,
  '23503',
  NULL,
  'Meal selection in Wedding A cannot reference a meal option in Wedding B'
);

-- -----------------------------------------------------------------------------
-- 3. Plus-one authorization & atomic RPC guardrails
-- -----------------------------------------------------------------------------
-- Household A1 has plus_one_allowed = false
SELECT throws_ok(
  $$INSERT INTO public.guests (wedding_id, household_id, first_name, last_name, plus_one_of)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000001-0000-4000-8000-000000000001',
      'Unapproved', 'PlusOne',
      'a4000001-0000-4000-8000-000000000001'
    )$$,
  '23514',
  NULL,
  'Unauthorized plus-one is rejected when household.plus_one_allowed is false'
);

-- Cross-household plus-one host rejected
SELECT throws_ok(
  $$INSERT INTO public.guests (wedding_id, household_id, first_name, last_name, plus_one_of)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000004-0000-4000-8000-000000000004',
      'WrongHost', 'Guest',
      'a4000004-0000-4000-8000-000000000004'
    )$$,
  '23514',
  NULL,
  'Plus-one guest referencing a host in another household is rejected'
);

-- Second active plus-one for the same host rejected
SELECT throws_ok(
  $$INSERT INTO public.guests (wedding_id, household_id, first_name, last_name, plus_one_of)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000002-0000-4000-8000-000000000002',
      'Duplicate', 'PlusOne',
      'a4000004-0000-4000-8000-000000000004'
    )$$,
  '23505',
  NULL,
  'Duplicate active plus-one for the same host guest is rejected'
);

-- Cannot disable plus_one_allowed directly while active plus-one exists
SELECT throws_ok(
  $$UPDATE public.households
       SET plus_one_allowed = false
     WHERE id = 'a3000002-0000-4000-8000-000000000002'$$,
  '23514',
  NULL,
  'Disabling plus_one_allowed directly while an active plus-one exists is rejected'
);

-- Atomic RPC rejects revoking plus-one when named plus-one is confirmed attending
SELECT throws_ok(
  $$SELECT public.set_household_plus_one(
      '11111111-1111-4111-8111-111111111111',
      'a3000002-0000-4000-8000-000000000002',
      false
    )$$,
  '23514',
  NULL,
  'set_household_plus_one rejects revoking plus-one with confirmed attendance'
);

-- Atomic RPC succeeds on Household A4 (pending, no confirmed plus-one)
SELECT is(
  public.set_household_plus_one(
    '11111111-1111-4111-8111-111111111111',
    'a3000004-0000-4000-8000-000000000004',
    false
  ) ->> 'plus_one_allowed',
  'false',
  'set_household_plus_one succeeds when no confirmed plus-one exists'
);

-- -----------------------------------------------------------------------------
-- 4. Meal option & meal selection integrity
-- -----------------------------------------------------------------------------
-- Children-only meal cannot be assigned to an adult guest
SELECT throws_ok(
  $$UPDATE public.meal_selections
       SET meal_option_id = 'a2000004-0000-4000-8000-000000000004'
     WHERE id = 'a7000001-0000-4000-8000-000000000001'$$,
  '23514',
  NULL,
  'Children-only meal option cannot be assigned to an adult guest'
);

-- Deactivated meal option cannot be newly assigned
SELECT throws_ok(
  $$UPDATE public.meal_selections
       SET meal_option_id = 'a2000005-0000-4000-8000-000000000005'
     WHERE id = 'a7000001-0000-4000-8000-000000000001'$$,
  '23514',
  NULL,
  'Deactivated meal option cannot be newly assigned'
);

-- Declined RSVP cannot receive a meal selection
SELECT throws_ok(
  $$INSERT INTO public.meal_selections (wedding_id, rsvp_id, guest_id, meal_option_id)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a6000006-0000-4000-8000-000000000006',
      'a4000006-0000-4000-8000-000000000006',
      'a2000001-0000-4000-8000-000000000001'
    )$$,
  '23514',
  NULL,
  'Meal selection for a declined RSVP is rejected'
);

-- Direct delete of an in-use meal option is blocked by ON DELETE RESTRICT
SELECT throws_ok(
  $$DELETE FROM public.meal_options WHERE id = 'a2000002-0000-4000-8000-000000000002'$$,
  '23503',
  NULL,
  'Deleting an in-use meal option directly is blocked by ON DELETE RESTRICT'
);

-- Atomic RPC reassigns selections, bumps RSVP revision, and deletes meal option
SELECT is(
  public.reassign_and_delete_meal_option(
    '11111111-1111-4111-8111-111111111111',
    'a2000002-0000-4000-8000-000000000002',
    'a2000001-0000-4000-8000-000000000001',
    false
  ),
  2,
  'reassign_and_delete_meal_option atomically reassigns 2 selections and deletes the option'
);

SELECT is(
  (SELECT revision FROM public.rsvps WHERE id = 'a6000001-0000-4000-8000-000000000001'),
  2,
  'reassign_and_delete_meal_option increments RSVP revision on affected rows'
);

-- -----------------------------------------------------------------------------
-- 5. Seating assignment integrity & automatic decline cleanup
-- -----------------------------------------------------------------------------
-- Duplicate active seating assignment for same guest rejected
SELECT throws_ok(
  $$INSERT INTO public.seating_assignments (wedding_id, table_id, guest_id)
    VALUES ('11111111-1111-4111-8111-111111111111', 'a8000002-0000-4000-8000-000000000002', 'a4000001-0000-4000-8000-000000000001')$$,
  '23505',
  NULL,
  'Assigning an already-seated guest to a second table is rejected'
);

-- Declined guest cannot be seated
SELECT throws_ok(
  $$INSERT INTO public.seating_assignments (wedding_id, table_id, guest_id)
    VALUES ('11111111-1111-4111-8111-111111111111', 'a8000001-0000-4000-8000-000000000001', 'a4000006-0000-4000-8000-000000000006')$$,
  '23514',
  NULL,
  'Declined guest cannot be seated at a table'
);

-- Archived guest cannot be seated
SELECT throws_ok(
  $$INSERT INTO public.seating_assignments (wedding_id, table_id, guest_id)
    VALUES ('11111111-1111-4111-8111-111111111111', 'a8000001-0000-4000-8000-000000000001', 'a4000099-0000-4000-8000-000000000099')$$,
  '23514',
  NULL,
  'Archived guest cannot be seated at a table'
);

-- Transitioning an attending guest to declined automatically clears meal & seat
UPDATE public.rsvps
   SET status = 'declined', updated_by_actor = 'team'
 WHERE id = 'a6000001-0000-4000-8000-000000000001';

SELECT is(
  (SELECT COUNT(*)::integer FROM public.meal_selections WHERE rsvp_id = 'a6000001-0000-4000-8000-000000000001')
  + (SELECT COUNT(*)::integer FROM public.seating_assignments WHERE guest_id = 'a4000001-0000-4000-8000-000000000001'),
  0,
  'Declining an attending RSVP automatically removes meal selection and seating assignment'
);

-- -----------------------------------------------------------------------------
-- 6. Invitation token uniqueness & lifecycle checks
-- -----------------------------------------------------------------------------
-- Second active (non-revoked) invitation per household rejected
SELECT throws_ok(
  $$INSERT INTO public.invitations (wedding_id, household_id, token_hash, token_ciphertext, token_nonce, key_version, expires_at)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000001-0000-4000-8000-000000000001',
      extensions.digest('dev-synthetic-dup-active', 'sha256'),
      decode('ff02030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
      decode('ff0000000000000000000001', 'hex'),
      1,
      now() + interval '30 days'
    )$$,
  '23505',
  NULL,
  'Duplicate active (non-revoked) invitation for the same household is rejected'
);

-- Guest RSVP using an expired invitation is rejected
SELECT throws_ok(
  $$INSERT INTO public.rsvps (wedding_id, household_id, invitation_id, event_id, guest_id, status, updated_by_actor)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000005-0000-4000-8000-000000000005',
      'a5000005-0000-4000-8000-000000000005',
      'a1000001-0000-4000-8000-000000000001',
      'a4000008-0000-4000-8000-000000000008',
      'attending',
      'guest'
    )$$,
  '23514',
  NULL,
  'Guest RSVP submitted with an expired invitation is rejected'
);

-- Guest RSVP using a revoked invitation is rejected
SELECT throws_ok(
  $$INSERT INTO public.rsvps (wedding_id, household_id, invitation_id, event_id, guest_id, status, updated_by_actor)
    VALUES (
      '11111111-1111-4111-8111-111111111111',
      'a3000001-0000-4000-8000-000000000001',
      'a5000099-0000-4000-8000-000000000099',
      'a1000001-0000-4000-8000-000000000001',
      'a4000001-0000-4000-8000-000000000001',
      'attending',
      'guest'
    )$$,
  '23514',
  NULL,
  'Guest RSVP submitted with a revoked invitation is rejected'
);

-- -----------------------------------------------------------------------------
-- 7. Last-owner protection & audit log immutability
-- -----------------------------------------------------------------------------
SELECT throws_ok(
  $$UPDATE public.wedding_members
       SET role = 'partner'
     WHERE id = 'a0000001-0000-4000-8000-000000000001'$$,
  '23514',
  NULL,
  'Demoting the last active owner of a wedding is rejected'
);

SELECT throws_ok(
  $$UPDATE public.audit_logs
       SET summary = 'Tampered summary'
     WHERE id = 'af000001-0000-4000-8000-000000000001'$$,
  '42501',
  NULL,
  'audit_logs rows cannot be updated (append-only immutability trigger)'
);

SELECT * FROM finish();
ROLLBACK;
