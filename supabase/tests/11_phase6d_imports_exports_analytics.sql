-- =============================================================================
-- pgTAP Suite 11: Phase 6D — Real Guest Imports, Secure Data Exports,
--                 Idempotency, Concurrency, Previews, RBAC & Audit Integrity
-- =============================================================================
BEGIN;

SELECT plan(36);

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
-- 1. Schema, Forced RLS & Role Separation (8 assertions)
-- -----------------------------------------------------------------------------
SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app_security'
       AND c.relname = 'guest_import_previews'
       AND c.relrowsecurity = true
       AND c.relforcerowsecurity = true
  ),
  1,
  'app_security.guest_import_previews has RLS enabled and forced'
);

SELECT pg_temp.act_as(NULL);

SELECT throws_ok(
  $$SELECT id FROM app_security.guest_import_previews LIMIT 1$$,
  '42501',
  NULL,
  'anon cannot access app_security.guest_import_previews'
);

SELECT throws_ok(
  $$SELECT public.create_guest_import_preview_record(
    '11111111-1111-4111-8111-111111111111',
    'guests.csv',
    decode(repeat('ab', 32), 'hex'),
    1, 1, 0, 0
  )$$,
  '42501',
  NULL,
  'anon cannot execute create_guest_import_preview_record'
);

SELECT throws_ok(
  $$SELECT public.execute_guest_import_atomic(
    '11111111-1111-4111-8111-111111111111',
    'idem-anon-0001',
    decode(repeat('ab', 32), 'hex'),
    '[{"householdName":"Anon HH","firstName":"A","lastName":"B"}]'::jsonb
  )$$,
  '42501',
  NULL,
  'anon cannot execute execute_guest_import_atomic'
);

SELECT throws_ok(
  $$SELECT public.record_data_export_audit(
    '11111111-1111-4111-8111-111111111111',
    'guests',
    'csv',
    1,
    'guests.csv'
  )$$,
  '42501',
  NULL,
  'anon cannot execute record_data_export_audit'
);

RESET ROLE;
SET LOCAL ROLE guest_access_manager;

SELECT throws_ok(
  $$SELECT public.list_guest_import_runs('11111111-1111-4111-8111-111111111111')$$,
  '42501',
  NULL,
  'guest_access_manager cannot execute list_guest_import_runs'
);

SELECT throws_ok(
  $$SELECT public.record_data_export_audit(
    '11111111-1111-4111-8111-111111111111',
    'summary',
    'csv',
    1,
    'summary.csv'
  )$$,
  '42501',
  NULL,
  'guest_access_manager cannot execute record_data_export_audit'
);

-- AAL1 owner must be denied import & export RPCs
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal1');

SELECT throws_ok(
  $$SELECT public.execute_guest_import_atomic(
    '11111111-1111-4111-8111-111111111111',
    'idem-aal1-0001',
    decode(repeat('ab', 32), 'hex'),
    '[{"householdName":"AAL1 HH","firstName":"A","lastName":"B"}]'::jsonb
  )$$,
  '42501',
  NULL,
  'AAL1 owner is denied execute_guest_import_atomic'
);

-- -----------------------------------------------------------------------------
-- 2. RBAC & Cross-Wedding Authorization Matrix (10 assertions)
-- -----------------------------------------------------------------------------
-- Viewer A (AAL2): denied imports, import history, and ALL exports
RESET ROLE;
SELECT pg_temp.act_as('aaaa0005-0000-4000-8000-000000000005', 'aal2');

SELECT throws_ok(
  $$SELECT public.create_guest_import_preview_record(
    '11111111-1111-4111-8111-111111111111',
    'viewer.csv',
    decode(repeat('ab', 32), 'hex'),
    1, 1, 0, 0
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied import preview creation'
);

SELECT throws_ok(
  $$SELECT public.list_guest_import_runs('11111111-1111-4111-8111-111111111111')$$,
  '42501',
  NULL,
  'AAL2 viewer is denied listing import runs'
);

SELECT throws_ok(
  $$SELECT public.record_data_export_audit(
    '11111111-1111-4111-8111-111111111111',
    'summary',
    'csv',
    5,
    'summary.csv'
  )$$,
  '42501',
  NULL,
  'AAL2 viewer is denied data export audit'
);

-- Coordinator A (AAL2): denied imports & sensitive private exports (`messages`, `guests`),
-- allowed operational exports (`meals`, `seating`, `dj_playlist`)
RESET ROLE;
SELECT pg_temp.act_as('aaaa0004-0000-4000-8000-000000000004', 'aal2');

SELECT throws_ok(
  $$SELECT public.execute_guest_import_atomic(
    '11111111-1111-4111-8111-111111111111',
    'idem-coord-0001',
    decode(repeat('ab', 32), 'hex'),
    '[{"householdName":"Coord HH","firstName":"A","lastName":"B"}]'::jsonb
  )$$,
  '42501',
  NULL,
  'AAL2 coordinator is denied guest imports'
);

SELECT throws_ok(
  $$SELECT public.record_data_export_audit(
    '11111111-1111-4111-8111-111111111111',
    'messages',
    'csv',
    2,
    'messages.csv'
  )$$,
  '42501',
  NULL,
  'AAL2 coordinator is denied private messages export'
);

SELECT throws_ok(
  $$SELECT public.record_data_export_audit(
    '11111111-1111-4111-8111-111111111111',
    'guests',
    'csv',
    2,
    'guests.csv'
  )$$,
  '42501',
  NULL,
  'AAL2 coordinator is denied full guest contact list export'
);

SELECT is(
  (
    public.record_data_export_audit(
      '11111111-1111-4111-8111-111111111111',
      'dj_playlist',
      'csv',
      3,
      'dj-playlist.csv',
      '{}'::jsonb,
      'Marco Coordinator',
      'req-coord-dj-1'
    ) ->> 'reportKey'
  ),
  'dj_playlist',
  'AAL2 coordinator can record operational DJ playlist export audit'
);

-- Wedding B Owner (AAL2): denied Wedding A imports, history, and exports
RESET ROLE;
SELECT pg_temp.act_as('bbbb0001-0000-4000-8000-000000000001', 'aal2');

SELECT throws_ok(
  $$SELECT public.create_guest_import_preview_record(
    '11111111-1111-4111-8111-111111111111',
    'cross.csv',
    decode(repeat('cd', 32), 'hex'),
    1, 1, 0, 0
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot create import preview on Wedding A'
);

SELECT throws_ok(
  $$SELECT public.list_guest_import_runs('11111111-1111-4111-8111-111111111111')$$,
  '42501',
  NULL,
  'Wedding B owner cannot list Wedding A import runs'
);

SELECT throws_ok(
  $$SELECT public.record_data_export_audit(
    '11111111-1111-4111-8111-111111111111',
    'messages',
    'csv',
    2,
    'cross-messages.csv'
  )$$,
  '42501',
  NULL,
  'Wedding B owner cannot export Wedding A private messages'
);

-- -----------------------------------------------------------------------------
-- 3. Preview Safety, Atomic Import, Household Reuse, Rollback & Audit (12 assertions)
-- -----------------------------------------------------------------------------
RESET ROLE;
SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

-- Capture baseline counts before preview
CREATE TEMP TABLE pg_temp.import_ctx (
  guests_before integer,
  households_before integer,
  invitations_before integer,
  preview_id uuid,
  snapshot_fp text,
  wedding_b_hh_id uuid,
  existing_a_hh_name text
);

INSERT INTO pg_temp.import_ctx (guests_before, households_before, invitations_before, existing_a_hh_name)
SELECT
  (SELECT COUNT(*)::integer FROM public.guests WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT COUNT(*)::integer FROM public.households WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT COUNT(*)::integer FROM public.invitations WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT name FROM public.households WHERE wedding_id = '11111111-1111-4111-8111-111111111111' ORDER BY created_at ASC LIMIT 1);

-- Grab a real Wedding B household ID as superuser to test cross-wedding household reference rejection
RESET ROLE;
UPDATE pg_temp.import_ctx
   SET wedding_b_hh_id = (
     SELECT id FROM public.households WHERE wedding_id = '22222222-2222-4222-8222-222222222222' LIMIT 1
   );

SELECT pg_temp.act_as('aaaa0001-0000-4000-8000-000000000001', 'aal2');

-- Create preview record
DO $$
DECLARE
  v_prev jsonb;
BEGIN
  v_prev := public.create_guest_import_preview_record(
    '11111111-1111-4111-8111-111111111111',
    'phase6d-guests.csv',
    decode(repeat('11', 32), 'hex'),
    4, 3, 1, 0
  );
  UPDATE pg_temp.import_ctx
     SET preview_id = (v_prev ->> 'previewId')::uuid,
         snapshot_fp = v_prev ->> 'snapshotFingerprint';
END;
$$;

SELECT ok(
  (SELECT preview_id IS NOT NULL AND char_length(snapshot_fp) = 64 FROM pg_temp.import_ctx),
  'Preview creation returns UUID and 64-char SHA-256 snapshot fingerprint'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.guests WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT guests_before FROM pg_temp.import_ctx),
  'Import preview creates zero guest records'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.households WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT households_before FROM pg_temp.import_ctx),
  'Import preview creates zero household records'
);

-- Cross-wedding householdId reference in row 2 MUST fail and roll back row 1 atomically!
SELECT throws_ok(
  format(
    $$SELECT public.execute_guest_import_atomic(
      '11111111-1111-4111-8111-111111111111',
      'idem-cross-hh-01',
      decode(repeat('22', 32), 'hex'),
      jsonb_build_array(
        jsonb_build_object('householdName','Rollback Brand New HH','firstName','Luca','lastName','Conti'),
        jsonb_build_object('householdId', %L, 'householdName','Cross HH','firstName','Bad','lastName','Ref')
      )
    )$$,
    (SELECT wedding_b_hh_id::text FROM pg_temp.import_ctx)
  ),
  '42501',
  NULL,
  'Cross-wedding householdId reference is rejected with 42501'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.households WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Rollback Brand New HH'),
  0,
  'Failed cross-wedding household import rolls back prior rows atomically'
);

-- Formula-leading cell in row 2 MUST fail and roll back row 1 atomically!
SELECT throws_ok(
  $$SELECT public.execute_guest_import_atomic(
    '11111111-1111-4111-8111-111111111111',
    'idem-formula-01',
    decode(repeat('33', 32), 'hex'),
    '[
      {"householdName":"Formula Rollback HH","firstName":"Safe","lastName":"Guest"},
      {"householdName":"Formula Rollback HH","firstName":"=CMD|''/C calc''!A0","lastName":"Bad"}
    ]'::jsonb
  )$$,
  '23514',
  NULL,
  'Formula-leading first name is rejected inside PostgreSQL import RPC'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.households WHERE wedding_id = '11111111-1111-4111-8111-111111111111' AND name = 'Formula Rollback HH'),
  0,
  'Formula rejection rolls back the entire import transaction'
);

-- Valid atomic import using preview_id: creates 1 new household (with 2 guests sharing one household email)
-- AND reuses 1 existing Wedding A household without creating any invitations!
SELECT is(
  (
    SELECT (
      public.execute_guest_import_atomic(
        '11111111-1111-4111-8111-111111111111',
        'idem-valid-batch-01',
        decode(repeat('11', 32), 'hex'),
        jsonb_build_array(
          jsonb_build_object(
            'householdName', 'Delacroix Family',
            'firstName', 'Mathilde',
            'lastName', 'Delacroix',
            'email', 'shared.delacroix@example.test',
            'phone', '+33 6 12 34 56 78',
            'ageGroup', 'adult',
            'plusOneAllowed', false,
            'tags', jsonb_build_array('family', 'paris')
          ),
          jsonb_build_object(
            'householdName', 'Delacroix Family',
            'firstName', 'Léonie',
            'lastName', 'Delacroix',
            'email', 'shared.delacroix@example.test',
            'ageGroup', 'child',
            'plusOneAllowed', false,
            'tags', jsonb_build_array('kids')
          ),
          jsonb_build_object(
            'householdName', (SELECT existing_a_hh_name FROM pg_temp.import_ctx),
            'firstName', 'Cousin',
            'lastName', 'ImportGuest',
            'ageGroup', 'adult',
            'plusOneAllowed', false,
            'tags', jsonb_build_array('extended')
          )
        ),
        'phase6d-guests.csv',
        (SELECT preview_id FROM pg_temp.import_ctx),
        (SELECT snapshot_fp FROM pg_temp.import_ctx),
        4,
        1,
        0,
        false,
        'Alexander Owner',
        'req-import-valid-01'
      ) ->> 'guestsCreated'
    )::integer
  ),
  3,
  'Valid atomic import creates 3 guests (including multilingual name & shared household email)'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.households WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT households_before + 1 FROM pg_temp.import_ctx),
  'Valid atomic import created 1 new household and reused 1 existing household'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.invitations WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT invitations_before FROM pg_temp.import_ctx),
  'Import does NOT automatically create invitation tokens'
);

SELECT is(
  (
    SELECT COUNT(*)::integer
      FROM public.audit_logs
     WHERE wedding_id = '11111111-1111-4111-8111-111111111111'
       AND event_type = 'guest.imported'
       AND metadata::text LIKE '%shared.delacroix@example.test%'
  ),
  0,
  'Import audit_logs record contains ZERO guest emails or raw spreadsheet PII'
);

SELECT ok(
  (
    SELECT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(public.list_guest_import_runs('11111111-1111-4111-8111-111111111111', 10)) elem
       WHERE elem ->> 'requestId' = 'req-import-valid-01'
         AND (elem ->> 'guestsCreated')::integer = 3
         AND (elem ->> 'householdsCreated')::integer = 1
         AND (elem ->> 'householdsReused')::integer = 1
    )
  ),
  'list_guest_import_runs returns recorded non-sensitive import history'
);

-- -----------------------------------------------------------------------------
-- 4. Idempotency, Duplicate Safety, Same-Name Guests & Stale Preview (6 assertions)
-- -----------------------------------------------------------------------------
-- Exact retry with same idempotency_key + same payload_hash returns idempotentReplay = true
SELECT is(
  (
    public.execute_guest_import_atomic(
      '11111111-1111-4111-8111-111111111111',
      'idem-valid-batch-01',
      decode(repeat('11', 32), 'hex'),
      '[{"householdName":"Delacroix Family","firstName":"Mathilde","lastName":"Delacroix"}]'::jsonb
    ) ->> 'idempotentReplay'
  )::boolean,
  true,
  'Retrying completed import with same idempotency key & payload hash replays cleanly'
);

SELECT is(
  (SELECT COUNT(*)::integer FROM public.guests WHERE wedding_id = '11111111-1111-4111-8111-111111111111'),
  (SELECT guests_before + 3 FROM pg_temp.import_ctx),
  'Idempotent replay does not duplicate guests'
);

-- Same idempotency_key with DIFFERENT payload_hash must fail with 40001
SELECT throws_ok(
  $$SELECT public.execute_guest_import_atomic(
    '11111111-1111-4111-8111-111111111111',
    'idem-valid-batch-01',
    decode(repeat('99', 32), 'hex'),
    '[{"householdName":"Other HH","firstName":"Other","lastName":"Guest"}]'::jsonb
  )$$,
  '40001',
  NULL,
  'Reusing idempotency key with a different payload hash raises 40001 conflict'
);

-- Reusing already-consumed preview_id with a new idempotency key raises 40001
SELECT throws_ok(
  format(
    $$SELECT public.execute_guest_import_atomic(
      '11111111-1111-4111-8111-111111111111',
      'idem-reuse-preview-01',
      decode(repeat('11', 32), 'hex'),
      '[{"householdName":"Another HH","firstName":"New","lastName":"Guest"}]'::jsonb,
      'phase6d-guests.csv',
      %L::uuid
    )$$,
    (SELECT preview_id::text FROM pg_temp.import_ctx)
  ),
  '40001',
  NULL,
  'Reusing an already-consumed preview ID raises 40001 conflict'
);

-- Overlapping same-household duplicate without allow_same_name_duplicates raises 40001
SELECT throws_ok(
  $$SELECT public.execute_guest_import_atomic(
    '11111111-1111-4111-8111-111111111111',
    'idem-dup-guard-01',
    decode(repeat('44', 32), 'hex'),
    '[{"householdName":"Delacroix Family","firstName":"Mathilde","lastName":"Delacroix"}]'::jsonb,
    'dup.csv',
    NULL,
    NULL,
    1, 0, 0,
    false
  )$$,
  '40001',
  NULL,
  'Same-household duplicate without explicit override raises 40001 conflict'
);

-- Legitimate same-name guest in another household (or explicit override) succeeds cleanly!
SELECT is(
  (
    public.execute_guest_import_atomic(
      '11111111-1111-4111-8111-111111111111',
      'idem-same-name-ok-01',
      decode(repeat('55', 32), 'hex'),
      '[{"householdName":"Delacroix Cousins","firstName":"Mathilde","lastName":"Delacroix"}]'::jsonb,
      'same-name.csv',
      NULL,
      NULL,
      1, 0, 0,
      true,
      'Alexander Owner',
      'req-same-name-01'
    ) ->> 'guestsCreated'
  )::integer,
  1,
  'Legitimate same-name guest in separate household is allowed cleanly'
);

SELECT * FROM finish();

ROLLBACK;
