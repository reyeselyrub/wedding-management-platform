-- =============================================================================
-- pgTAP Suite 10: Phase 6C — Real Song Request Management & Private Guest
--                 Messages (Moderation, Read State, Privacy, Archival & Audit)
-- =============================================================================
BEGIN;

SELECT plan(34);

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
-- 1. Role Separation, Anonymous & Guest Access Denial (8 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT id FROM public.song_requests LIMIT 1$$,
  '42501',
  NULL,
  'Anonymous role cannot SELECT public.song_requests'
);

SELECT throws_ok(
  $$SELECT id FROM public.guest_messages LIMIT 1$$,
  '42501',
  NULL,
  'Anonymous role cannot SELECT public.guest_messages'
);

SELECT throws_ok(
  $$SELECT public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'approved'
  )$$,
  '42501',
  NULL,
  'Anonymous role cannot execute moderate_song_request_atomic'
);

RESET ROLE;
SET LOCAL ROLE guest_access_manager;

SELECT throws_ok(
  $$SELECT id FROM public.song_requests LIMIT 1$$,
  '42501',
  NULL,
  'guest_access_manager has zero direct SELECT access on song_requests'
);

SELECT throws_ok(
  $$SELECT id FROM public.guest_messages LIMIT 1$$,
  '42501',
  NULL,
  'guest_access_manager has zero direct SELECT access on guest_messages'
);

SELECT throws_ok(
  $$SELECT public.delete_guest_message_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001'
  )$$,
  '42501',
  NULL,
  'guest_access_manager cannot execute delete_guest_message_atomic'
);

-- AAL1 owner denied both song moderation and private message access
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');

SELECT is(
  (SELECT COUNT(*)::integer FROM public.guest_messages),
  0,
  'AAL1 owner cannot read private guest_messages via RLS'
);

SELECT throws_ok(
  $$SELECT public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'approved'
  )$$,
  '42501',
  NULL,
  'AAL1 owner is denied moderate_song_request_atomic'
);

-- -----------------------------------------------------------------------------
-- 2. Private Message Access Restrictions & RBAC Boundaries (7 assertions)
-- -----------------------------------------------------------------------------
-- Viewer (AAL2): CAN read song_requests, CANNOT moderate songs, CANNOT read or mutate private guest_messages
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');

SELECT is(
  (SELECT COUNT(*)::integer FROM public.song_requests WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  2,
  'AAL2 viewer can read Wedding A song_requests'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.guest_messages WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'AAL2 viewer is strictly denied reading private guest_messages via RLS'
);

SELECT throws_ok(
  $$SELECT public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'approved'
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied song moderation'
);

SELECT throws_ok(
  $$SELECT public.update_guest_message_state_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001',
    true
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied guest message state updates'
);

-- Coordinator (AAL2): HAS rsvps.manage (can moderate songs), NO guests.manage (cannot delete songs or read/edit private messages)
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT is(
  (SELECT COUNT(*)::integer FROM public.guest_messages WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'AAL2 coordinator is denied reading private guest_messages via RLS'
);

SELECT is(
  (public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'approved',
    NULL,
    1,
    'Marco Coordinator',
    'req-coord-approve'
  ) ->> 'moderationStatus'),
  'approved',
  'AAL2 coordinator with rsvps.manage can approve a song request'
);

SELECT throws_ok(
  $$SELECT public.delete_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001'
  )$$,
  '42501',
  NULL,
  'AAL2 coordinator is denied permanently deleting song requests (requires guests.manage)'
);

-- -----------------------------------------------------------------------------
-- 3. Cross-Wedding Isolation & Preserved Direct-DML RLS Deny (6 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('bbbb0001-0000-4000-8000-000000000001', 'aal2');

SELECT is(
  (SELECT COUNT(*)::integer FROM public.song_requests WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'Wedding B owner cannot SELECT Wedding A song_requests'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.guest_messages WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'Wedding B owner cannot SELECT Wedding A guest_messages'
);

SELECT throws_ok(
  $$SELECT public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'rejected'
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot moderate Wedding A song request'
);

SELECT throws_ok(
  $$SELECT public.update_guest_message_state_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001',
    true
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot mutate Wedding A private guest message'
);

-- Direct DML write policies remain strictly denied even for AAL2 Owner A
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$INSERT INTO public.song_requests (wedding_id, household_id, requested_by, title, artist)
    VALUES ('11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003', 'Direct', 'Hack', 'Artist')$$,
  '42501',
  NULL,
  'Direct INSERT into song_requests remains denied by RLS for authenticated users'
);

SELECT throws_ok(
  $$INSERT INTO public.guest_messages (wedding_id, household_id, author_name, body)
    VALUES ('11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'Direct', 'Spoofed note')$$,
  '42501',
  NULL,
  'Direct INSERT into guest_messages remains denied by RLS for authenticated users'
);

-- -----------------------------------------------------------------------------
-- 4. Validation, Optimistic Concurrency & Guest-Edit Lifecycle Rules (7 assertions)
-- -----------------------------------------------------------------------------
-- Invalid moderation status rejected (23514)
SELECT throws_ok(
  $$SELECT public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'featured'
  )$$,
  '23514',
  NULL,
  'Invalid song moderation status is rejected'
);

-- Stale expected_version on song moderation rejected (40001; current version is 2 after coordinator approval)
SELECT throws_ok(
  $$SELECT public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000001-0000-4000-8000-000000000001',
    'rejected',
    NULL,
    1
  )$$,
  '40001',
  NULL,
  'Stale expected_version on moderate_song_request_atomic raises 40001 conflict'
);

-- Material guest edit on an approved song resets moderation_status to pending and increments version
RESET ROLE;
UPDATE public.song_requests
   SET title = 'Nel Blu Dipinto di Blu (Remix)'
 WHERE id = 'aa000001-0000-4000-8000-000000000001';

SELECT is(
  (SELECT moderation_status || ':' || version::text FROM public.song_requests WHERE id = 'aa000001-0000-4000-8000-000000000001'),
  'pending:3',
  'Materially changing a song title resets moderation_status to pending and increments version'
);

-- Legitimate repeated song from a second household preserves both rows cleanly
INSERT INTO public.song_requests (wedding_id, household_id, requested_by, title, artist)
VALUES (
  '11111111-1111-4111-8111-111111111111',
  'a3000004-0000-4000-8000-000000000004',
  'Lucas Beaumont',
  'la vie en rose',
  'Edith Piaf'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.song_requests WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND lower(title) = 'la vie en rose'),
  2,
  'Two independent households requesting the same song preserve both individual rows'
);

-- Owner A marks private message ab000001 as read -> version bumps to 2, read_at set
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');
SELECT is(
  (public.update_guest_message_state_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001',
    true,
    NULL,
    1,
    'Alexander Owner',
    'req-msg-read'
  ) ->> 'version')::integer,
  2,
  'Owner A can mark a private guest message read with version bump'
);

-- Stale expected_version on guest message update raises 40001
SELECT throws_ok(
  $$SELECT public.update_guest_message_state_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001',
    false,
    NULL,
    1
  )$$,
  '40001',
  NULL,
  'Stale expected_version on update_guest_message_state_atomic raises 40001 conflict'
);

-- Guest editing their message resets read_at to NULL so couple notices the updated note
RESET ROLE;
UPDATE public.guest_messages
   SET body = 'Updated private secret note: see you in Como! 🥂'
 WHERE id = 'ab000001-0000-4000-8000-000000000001';

SELECT is(
  (SELECT (read_at IS NULL)::text || ':' || version::text FROM public.guest_messages WHERE id = 'ab000001-0000-4000-8000-000000000001'),
  'true:3',
  'Guest editing message text resets read_at to NULL and increments version'
);

-- -----------------------------------------------------------------------------
-- 5. Archival, Permanent Deletion (Non-Cascading) & Audit Privacy (6 assertions)
-- -----------------------------------------------------------------------------
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

-- Archive song aa000002 -> archived_at set and audited
SELECT is(
  ((public.moderate_song_request_atomic(
    '11111111-1111-4111-8111-111111111111',
    'aa000002-0000-4000-8000-000000000002',
    NULL,
    true,
    1,
    'Alexander Owner',
    'req-song-archive'
  ) ->> 'archivedAt') IS NOT NULL),
  true,
  'Owner A can archive a song request'
);

-- Archive private message ab000001 -> archived_at set
SELECT is(
  ((public.update_guest_message_state_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001',
    NULL,
    true,
    3,
    'Alexander Owner',
    'req-msg-archive'
  ) ->> 'archivedAt') IS NOT NULL),
  true,
  'Owner A can archive a private guest message'
);

-- Permanently delete archived message ab000001 -> deletes ONLY message row, NOT household/guests/RSVPs
SELECT is(
  (public.delete_guest_message_atomic(
    '11111111-1111-4111-8111-111111111111',
    'ab000001-0000-4000-8000-000000000001',
    4,
    'Alexander Owner',
    'req-msg-delete'
  ) ->> 'deleted')::boolean,
  true,
  'Owner A can permanently delete a guest message'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.households WHERE id = 'a3000001-0000-4000-8000-000000000001')
  + (SELECT COUNT(*)::integer FROM public.rsvps WHERE household_id = 'a3000001-0000-4000-8000-000000000001'),
  4,
  'Deleting a guest message does NOT cascade-delete household or RSVP rows'
);

-- Routine read toggle was NOT logged in audit_logs, while archive & delete WERE logged
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM public.audit_logs
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND event_type IN ('message.archived', 'message.deleted')
  ),
  2,
  'Message archival and deletion are recorded in immutable audit_logs'
);

-- Audit logs NEVER retain private message body text
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM public.audit_logs
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND (
         summary ILIKE '%private secret note%'
         OR metadata::text ILIKE '%private secret note%'
       )
  ),
  0,
  'Audit logs never copy or retain private guest message body content'
);

SELECT * FROM finish();
ROLLBACK;
