-- =============================================================================
-- pgTAP Suite 09: Phase 6B — Real Interactive Seating Management, Table
--                 Configuration, Capacity Enforcement & Atomic Assignments
-- =============================================================================
BEGIN;

SELECT plan(36);

-- Helper: impersonate authenticated JWT claims (AAL1 or AAL2) or anonymous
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

GRANT USAGE ON SCHEMA extensions TO bff_session_manager, guest_access_manager;

-- -----------------------------------------------------------------------------
-- 1. Schema, Role Separation & Unauthorized Access Restrictions (7 assertions)
-- -----------------------------------------------------------------------------
-- 1. Additive columns & default reception event backfill
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM public.seating_tables
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND event_id = 'a1000002-0000-4000-8000-000000000002'
       AND version >= 1
       AND archived_at IS NULL
  ),
  2,
  'Existing Wedding A seating tables backfilled with reception event_id and version >= 1'
);

-- 2. Anonymous user denied direct SELECT and RPC execution
SELECT pg_temp.act_as(NULL);
SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Anon Table',
    8,
    'round'
  )$$,
  '42501',
  NULL,
  'Anonymous role cannot execute create_seating_table_atomic'
);

-- 3. Narrow guest_access_manager role has zero access to seating tables & RPCs
RESET ROLE;
SET LOCAL ROLE guest_access_manager;
SELECT throws_ok(
  $$SELECT * FROM public.seating_tables LIMIT 1$$,
  '42501',
  NULL,
  'guest_access_manager has zero direct SELECT access on seating_tables'
);

SELECT throws_ok(
  $$SELECT * FROM public.seating_assignments LIMIT 1$$,
  '42501',
  NULL,
  'guest_access_manager has zero direct SELECT access on seating_assignments'
);

-- 4. AAL1 owner denied seating table creation
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');
SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'AAL1 Table',
    8,
    'round'
  )$$,
  '42501',
  NULL,
  'AAL1 owner is denied create_seating_table_atomic'
);

-- 5. AAL2 Viewer denied seating table creation and guest assignment
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');
SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Viewer Table',
    8,
    'round'
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied create_seating_table_atomic'
);

SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000003-0000-4000-8000-000000000003',
    'a8000001-0000-4000-8000-000000000001'
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied assign_guest_seat_atomic'
);

-- -----------------------------------------------------------------------------
-- 2. Cross-Wedding Isolation (SELECT / INSERT / UPDATE / DELETE) (5 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('bbbb0001-0000-4000-8000-000000000001', 'aal2');

SELECT is(
  (SELECT COUNT(*)::integer FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'Wedding B owner cannot SELECT Wedding A seating tables'
);

SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Cross-Tenant Table',
    8,
    'round'
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot INSERT seating table into Wedding A'
);

SELECT throws_ok(
  $$SELECT public.update_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a8000001-0000-4000-8000-000000000001',
    'Hijacked Table'
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot UPDATE Wedding A seating table'
);

SELECT throws_ok(
  $$SELECT public.delete_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a8000001-0000-4000-8000-000000000001'
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot DELETE Wedding A seating table'
);

SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '22222222-2222-4222-8222-222222222222',
    'a4000003-0000-4000-8000-000000000003',
    'b8000001-0000-4000-8000-000000000001'
  )$$,
  'P0002',
  NULL,
  'Wedding B owner cannot assign a Wedding A guest to a Wedding B table'
);

-- -----------------------------------------------------------------------------
-- 3. Table Configuration, Validation, Optimistic Version & Coordinator Role (6 assertions)
-- -----------------------------------------------------------------------------
-- Coordinator holds `seating.manage` per Phase 3B permission matrix
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT is(
  (public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Terrace Table 3',
    2,
    'round',
    'Near the olive trees',
    NULL,
    'Marco Coordinator',
    'req-coord-create'
  ) ->> 'name'),
  'Terrace Table 3',
  'AAL2 coordinator can create a seating table via create_seating_table_atomic'
);

-- Duplicate active table name rejected case-insensitively (23505)
SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    '  terrace table 3  ',
    6,
    'long'
  )$$,
  '23505',
  NULL,
  'Case-insensitive duplicate active table name is rejected'
);

-- Invalid capacity (> 30 or < 1) rejected (23514)
SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Oversized Table',
    31,
    'long'
  )$$,
  '23514',
  NULL,
  'Invalid table capacity > 30 is rejected'
);

-- Invalid table shape rejected (23514)
SELECT throws_ok(
  $$SELECT public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Hex Table',
    8,
    'hexagon'
  )$$,
  '23514',
  NULL,
  'Invalid table shape is rejected'
);

-- Valid update bumps version from 1 to 2
SELECT is(
  (public.update_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3'),
    'Terrace Table 3',
    2,
    'long',
    NULL,
    false,
    NULL,
    1,
    'Marco Coordinator',
    'req-coord-upd'
  ) ->> 'version')::integer,
  2,
  'update_seating_table_atomic increments optimistic version cleanly'
);

-- Stale expected_version rejected with 40001
SELECT throws_ok(
  $$SELECT public.update_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3'),
    'Stale Overwrite',
    4,
    'round',
    NULL,
    false,
    NULL,
    1
  )$$,
  '40001',
  NULL,
  'Stale expected_version on update_seating_table_atomic raises 40001 conflict'
);

-- -----------------------------------------------------------------------------
-- 4. Guest Eligibility, Plus-Ones & Event Scope Enforcement (5 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

-- Pending guest (a4000007 Lucas Beaumont) cannot be seated at a reception table
SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000007-0000-4000-8000-000000000007',
    'a8000001-0000-4000-8000-000000000001'
  )$$,
  '23514',
  NULL,
  'Pending guest cannot receive an active reception seating assignment'
);

-- Declined guest (a4000006 Eleanor Sterling) cannot be seated
SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000006-0000-4000-8000-000000000006',
    'a8000001-0000-4000-8000-000000000001'
  )$$,
  '23514',
  NULL,
  'Declined guest cannot be seated'
);

-- Archived guest (a4000099) cannot be seated
SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000099-0000-4000-8000-000000000099',
    'a8000001-0000-4000-8000-000000000001'
  )$$,
  '23514',
  NULL,
  'Archived guest cannot be seated'
);

-- Ceremony-only attending guest cannot be seated at a reception-scoped table
-- (a4000007 Lucas has pending reception RSVP; insert ceremony attending RSVP only)
RESET ROLE;
INSERT INTO public.rsvps (wedding_id, household_id, invitation_id, event_id, guest_id, status, updated_by_actor)
VALUES (
  '11111111-1111-4111-8111-111111111111',
  'a3000004-0000-4000-8000-000000000004',
  'a5000004-0000-4000-8000-000000000004',
  'a1000001-0000-4000-8000-000000000001',
  'a4000007-0000-4000-8000-000000000007',
  'attending',
  'team'
);
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000007-0000-4000-8000-000000000007',
    'a8000001-0000-4000-8000-000000000001'
  )$$,
  '23514',
  NULL,
  'Guest attending ceremony only is rejected from reception-scoped seating table'
);

-- Confirmed plus-one (a4000005 Nadia Chen) CAN be assigned to Terrace Table 3 (capacity 2)
SELECT is(
  (public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000005-0000-4000-8000-000000000005',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3'),
    1,
    'Alexander Owner',
    'req-plusone-seat'
  ) ->> 'action'),
  'assigned',
  'Confirmed attending plus-one guest can be seated via assign_guest_seat_atomic'
);

-- -----------------------------------------------------------------------------
-- 5. Capacity Enforcement, Atomic Transfers & Rollback Preservation (6 assertions)
-- -----------------------------------------------------------------------------
-- Seat Leo Vance (a4000003) in seat 2 of Terrace Table 3 -> now full (2/2)
SELECT is(
  (public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000003-0000-4000-8000-000000000003',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3'),
    2,
    'Alexander Owner',
    'req-fill-seat2'
  ) ->> 'action'),
  'assigned',
  'Second attending guest fills Terrace Table 3 to exact capacity (2/2)'
);

-- Attempting to transfer Richard Vance (a4000001, currently at Lakeview Table 1) into full Terrace Table 3 fails (40001)
SELECT throws_ok(
  $$SELECT public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000001-0000-4000-8000-000000000001',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3')
  )$$,
  '40001',
  NULL,
  'Transferring guest into a full table is rejected with 40001 capacity conflict'
);

-- Failed transfer preserved Richard Vance original assignment at Lakeview Table 1
SELECT is(
  (SELECT table_id FROM public.seating_assignments WHERE guest_id = 'a4000001-0000-4000-8000-000000000001'),
  'a8000001-0000-4000-8000-000000000001'::uuid,
  'Failed transfer preserves the guest original seating assignment'
);

-- Reducing Terrace Table 3 capacity from 2 to 1 while 2 are seated is rejected (40001)
SELECT throws_ok(
  $$SELECT public.update_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3'),
    NULL,
    1
  )$$,
  '40001',
  NULL,
  'Reducing table capacity below current occupancy is rejected'
);

-- Valid atomic transfer: move Julian Mercer (a4000004) from Garden Table 2 to Lakeview Table 1
SELECT is(
  (public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000004-0000-4000-8000-000000000004',
    'a8000001-0000-4000-8000-000000000001',
    NULL,
    'Alexander Owner',
    'req-valid-transfer'
  ) ->> 'action'),
  'transferred',
  'Valid atomic transfer moves guest to destination table and reports transferred'
);

-- Atomic bulk assignment rejects whole batch when one guest is ineligible (no partial assignment)
SELECT throws_ok(
  $$SELECT public.bulk_assign_seating_atomic(
    '11111111-1111-4111-8111-111111111111',
    ARRAY['a4000001-0000-4000-8000-000000000001'::uuid, 'a4000006-0000-4000-8000-000000000006'::uuid],
    'a8000002-0000-4000-8000-000000000002'
  )$$,
  '23514',
  NULL,
  'bulk_assign_seating_atomic aborts atomically if any guest is ineligible'
);

-- -----------------------------------------------------------------------------
-- 6. Table Deletion (Soft-Archival), Attendance Sync, Plus-One Removal & Audit (5 assertions)
-- -----------------------------------------------------------------------------
-- Delete (soft-archive) Terrace Table 3 -> unassigns 2 guests without deleting guests/RSVPs/meals
SELECT is(
  (public.delete_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    (SELECT id FROM public.seating_tables WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Terrace Table 3'),
    NULL,
    'Alexander Owner',
    'req-delete-table'
  ) ->> 'unassignedCount')::integer,
  2,
  'delete_seating_table_atomic unassigns all 2 seated guests cleanly'
);

-- Deleted table name can be reused on a fresh table while archived table row remains traceable
SELECT is(
  (public.create_seating_table_atomic(
    '11111111-1111-4111-8111-111111111111',
    'Terrace Table 3',
    6,
    'round',
    NULL,
    NULL,
    'Alexander Owner',
    'req-recreate-table'
  ) ->> 'name'),
  'Terrace Table 3',
  'Active-only unique index allows reusing the name of a soft-archived table'
);

-- Seat plus-one Nadia Chen (a4000005) at Garden Table 2, then archive her (plus-one removal) -> auto-unassigned & audited
SELECT is(
  (public.assign_guest_seat_atomic(
    '11111111-1111-4111-8111-111111111111',
    'a4000005-0000-4000-8000-000000000005',
    'a8000002-0000-4000-8000-000000000002'
  ) ->> 'action'),
  'assigned',
  'Plus-one Nadia Chen seated at Garden Table 2 before removal test'
);

RESET ROLE;
UPDATE public.guests
   SET archived_at = now()
 WHERE id = 'a4000005-0000-4000-8000-000000000005';

SELECT is(
  (SELECT COUNT(*)::integer FROM public.seating_assignments WHERE guest_id = 'a4000005-0000-4000-8000-000000000005')
  + (CASE WHEN EXISTS (
      SELECT 1 FROM public.audit_logs
       WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
         AND event_type = 'seating.auto_unassigned'
         AND metadata ->> 'guestId' = 'a4000005-0000-4000-8000-000000000005'
         AND metadata ->> 'reason' = 'plus_one_removed'
    ) THEN 0 ELSE 1 END),
  0,
  'Archiving a seated plus-one automatically releases seat and logs seating.auto_unassigned'
);

-- Decline a seated guest (a4000001 Richard Vance) -> seat released & logged; re-accepting does NOT auto-restore old seat
UPDATE public.rsvps
   SET status = 'declined', updated_by_actor = 'team'
 WHERE id = 'a6000001-0000-4000-8000-000000000001';

SELECT is(
  (SELECT COUNT(*)::integer FROM public.seating_assignments WHERE guest_id = 'a4000001-0000-4000-8000-000000000001')
  + (CASE WHEN EXISTS (
      SELECT 1 FROM public.audit_logs
       WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
         AND event_type = 'seating.auto_unassigned'
         AND metadata ->> 'guestId' = 'a4000001-0000-4000-8000-000000000001'
         AND metadata ->> 'reason' = 'rsvp_status_changed'
    ) THEN 0 ELSE 1 END),
  0,
  'Declining a seated guest releases active seat and records seating.auto_unassigned audit'
);

UPDATE public.rsvps
   SET status = 'attending', updated_by_actor = 'team'
 WHERE id = 'a6000001-0000-4000-8000-000000000001';

SELECT is(
  (SELECT COUNT(*)::integer FROM public.seating_assignments WHERE guest_id = 'a4000001-0000-4000-8000-000000000001'),
  0,
  'Re-accepting after declining returns guest to unassigned rather than silently restoring an old seat'
);

-- Audit logs for seating events contain zero dietary text (privacy guarantee)
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM public.audit_logs
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND event_type LIKE 'seating.%'
       AND (
         summary ILIKE '%peanut%'
         OR summary ILIKE '%gluten%'
         OR metadata::text ILIKE '%peanut%'
         OR metadata::text ILIKE '%gluten%'
       )
  ),
  0,
  'Seating audit logs never expose private guest dietary/allergy text'
);

SELECT * FROM finish();
ROLLBACK;
