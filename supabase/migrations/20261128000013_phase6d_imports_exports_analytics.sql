-- =============================================================================
-- Migration 013: Phase 6D — Real Guest Imports, Secure Data Exports,
--                Import Idempotency, Previews & Export Audit Logging
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Reuses the existing Phase 2B `public.import_jobs` table with additive
--      columns for idempotency keys, payload hashes, household reuse counts,
--      skipped/failed counts, and report export audit metadata. Preserves all
--      23 forced-RLS tables in `public` without weakening any prior RLS policy.
--   2. Adds private server-managed `app_security.guest_import_previews` with
--      FORCE RLS and zero direct table access for `anon`, `authenticated`, or
--      guest roles. Previews store ONLY SHA-256 payload hashes, snapshot
--      fingerprints, and bounded row counts (NEVER raw spreadsheet bytes or
--      raw guest PII) with a 30-minute TTL and automatic expired cleanup.
--   3. Implements 4 hardened `SECURITY DEFINER` RPCs (`SET search_path = ''`,
--      executable ONLY by `authenticated` and `service_role`):
--        - `public.create_guest_import_preview_record`
--        - `public.execute_guest_import_atomic`
--        - `public.list_guest_import_runs`
--        - `public.record_data_export_audit`
--   4. Every import commit runs inside a single PostgreSQL transaction under a
--      deterministic wedding-scoped advisory lock (`pg_advisory_xact_lock`),
--      validating AAL2 + `guests.manage`, idempotency replay, preview freshness,
--      cross-wedding household isolation, formula-prefix rejection, and
--      non-sensitive audit logging (NEVER creating auth accounts, invitation
--      tokens, or outbound emails during import).
--   5. Export audit recording enforces AAL2 + `data.export` PLUS source-module
--      permissions (`guests.manage` for `messages`, `guests`, `households`,
--      `invitations`, `pending`; `rsvps.manage` for `rsvps`, `attending`,
--      `plus_ones`, `meals`, `dietary`, `songs`, `dj_playlist`; `seating.manage`
--      for `seating`, `tables`, `table_catering`).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Additive columns & indexes on existing `public.import_jobs`
-- -----------------------------------------------------------------------------
ALTER TABLE public.import_jobs
  ADD COLUMN IF NOT EXISTS idempotency_key text
    CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 8 AND 128),
  ADD COLUMN IF NOT EXISTS payload_hash bytea
    CHECK (payload_hash IS NULL OR octet_length(payload_hash) = 32),
  ADD COLUMN IF NOT EXISTS households_reused integer NOT NULL DEFAULT 0
    CHECK (households_reused >= 0),
  ADD COLUMN IF NOT EXISTS rows_skipped integer NOT NULL DEFAULT 0
    CHECK (rows_skipped >= 0),
  ADD COLUMN IF NOT EXISTS rows_failed integer NOT NULL DEFAULT 0
    CHECK (rows_failed >= 0),
  ADD COLUMN IF NOT EXISTS report_key text
    CHECK (report_key IS NULL OR char_length(report_key) <= 64),
  ADD COLUMN IF NOT EXISTS report_format text
    CHECK (report_format IS NULL OR report_format IN ('csv', 'xlsx', 'json')),
  ADD COLUMN IF NOT EXISTS request_id text
    CHECK (request_id IS NULL OR char_length(request_id) <= 128),
  ADD COLUMN IF NOT EXISTS result_summary jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(result_summary) = 'object');

CREATE UNIQUE INDEX IF NOT EXISTS import_jobs_wedding_idempotency_uidx
  ON public.import_jobs (wedding_id, job_kind, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS import_jobs_wedding_kind_created_idx
  ON public.import_jobs (wedding_id, job_kind, created_at DESC);

-- -----------------------------------------------------------------------------
-- 2. Private bounded-TTL preview store (`app_security.guest_import_previews`)
--    Stores SHA-256 hashes & counts ONLY (zero raw spreadsheet rows or PII).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_security.guest_import_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  file_name text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 255),
  payload_hash bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
  snapshot_fingerprint text NOT NULL CHECK (char_length(snapshot_fingerprint) BETWEEN 16 AND 128),
  total_rows integer NOT NULL CHECK (total_rows BETWEEN 0 AND 1000),
  valid_rows integer NOT NULL CHECK (valid_rows BETWEEN 0 AND 1000),
  invalid_rows integer NOT NULL CHECK (invalid_rows BETWEEN 0 AND 1000),
  duplicate_rows integer NOT NULL CHECK (duplicate_rows BETWEEN 0 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS guest_import_previews_wedding_expires_idx
  ON app_security.guest_import_previews (wedding_id, expires_at);

ALTER TABLE app_security.guest_import_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.guest_import_previews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.guest_import_previews
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

-- -----------------------------------------------------------------------------
-- 3. Internal helper: deterministic wedding guest/household snapshot fingerprint
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.wedding_guest_snapshot_fingerprint(
  p_wedding_id uuid
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_guest_count bigint;
  v_guest_max timestamptz;
  v_hh_count bigint;
  v_hh_max timestamptz;
BEGIN
  SELECT COUNT(*), MAX(updated_at)
    INTO v_guest_count, v_guest_max
    FROM public.guests
   WHERE wedding_id = p_wedding_id;

  SELECT COUNT(*), MAX(updated_at)
    INTO v_hh_count, v_hh_max
    FROM public.households
   WHERE wedding_id = p_wedding_id;

  RETURN encode(
    extensions.digest(
      concat_ws(
        '|',
        p_wedding_id::text,
        COALESCE(v_guest_count, 0)::text,
        COALESCE(extract(epoch FROM v_guest_max)::text, '0'),
        COALESCE(v_hh_count, 0)::text,
        COALESCE(extract(epoch FROM v_hh_max)::text, '0')
      ),
      'sha256'
    ),
    'hex'
  );
END;
$$;

REVOKE ALL ON FUNCTION app_security.wedding_guest_snapshot_fingerprint(uuid)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

-- -----------------------------------------------------------------------------
-- 4. RPC: `public.create_guest_import_preview_record`
--    Records a 30-minute wedding+user-scoped preview fingerprint with ZERO
--    guest, household, or invitation mutations.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_guest_import_preview_record(
  p_wedding_id uuid,
  p_file_name text,
  p_payload_hash bytea,
  p_total_rows integer,
  p_valid_rows integer,
  p_invalid_rows integer,
  p_duplicate_rows integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_file text;
  v_fingerprint text;
  v_preview app_security.guest_import_previews%ROWTYPE;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  v_clean_file := left(btrim(COALESCE(p_file_name, 'import.csv')), 255);
  IF v_clean_file = '' THEN
    v_clean_file := 'import.csv';
  END IF;

  IF p_payload_hash IS NULL OR octet_length(p_payload_hash) <> 32 THEN
    RAISE EXCEPTION 'Valid 32-byte payload hash is required' USING ERRCODE = 'check_violation';
  END IF;

  IF COALESCE(p_total_rows, -1) < 0 OR p_total_rows > 1000
     OR COALESCE(p_valid_rows, -1) < 0 OR p_valid_rows > 1000
     OR COALESCE(p_invalid_rows, -1) < 0 OR p_invalid_rows > 1000
     OR COALESCE(p_duplicate_rows, -1) < 0 OR p_duplicate_rows > 1000 THEN
    RAISE EXCEPTION 'Preview row counts out of allowed bounds (0..1000)' USING ERRCODE = 'check_violation';
  END IF;

  -- Bounded retention hygiene: purge expired preview tokens for this wedding.
  DELETE FROM app_security.guest_import_previews
   WHERE wedding_id = p_wedding_id
     AND expires_at < now();

  v_fingerprint := app_security.wedding_guest_snapshot_fingerprint(p_wedding_id);

  INSERT INTO app_security.guest_import_previews (
    wedding_id,
    created_by,
    file_name,
    payload_hash,
    snapshot_fingerprint,
    total_rows,
    valid_rows,
    invalid_rows,
    duplicate_rows
  )
  VALUES (
    p_wedding_id,
    v_actor_id,
    v_clean_file,
    p_payload_hash,
    v_fingerprint,
    p_total_rows,
    p_valid_rows,
    p_invalid_rows,
    p_duplicate_rows
  )
  RETURNING * INTO v_preview;

  RETURN jsonb_build_object(
    'previewId', v_preview.id,
    'expiresAt', v_preview.expires_at,
    'snapshotFingerprint', v_preview.snapshot_fingerprint,
    'createdAt', v_preview.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_guest_import_preview_record(uuid, text, bytea, integer, integer, integer, integer)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.create_guest_import_preview_record(uuid, text, bytea, integer, integer, integer, integer)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. RPC: `public.execute_guest_import_atomic`
--    Transactional, idempotent, concurrency-safe guest & household import.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.execute_guest_import_atomic(
  p_wedding_id uuid,
  p_idempotency_key text,
  p_payload_hash bytea,
  p_rows jsonb,
  p_file_name text DEFAULT 'import.csv',
  p_preview_id uuid DEFAULT NULL,
  p_expected_snapshot_fingerprint text DEFAULT NULL,
  p_total_rows integer DEFAULT NULL,
  p_skipped_rows integer DEFAULT 0,
  p_failed_rows integer DEFAULT 0,
  p_allow_same_name_duplicates boolean DEFAULT false,
  p_actor_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_label text;
  v_clean_key text;
  v_clean_file text;
  v_existing_job public.import_jobs%ROWTYPE;
  v_preview app_security.guest_import_previews%ROWTYPE;
  v_current_fp text;
  v_row_count integer;
  v_row jsonb;
  v_hh_id_text text;
  v_hh_id uuid;
  v_hh_name text;
  v_first_name text;
  v_last_name text;
  v_email text;
  v_phone text;
  v_age_group text;
  v_plus_one boolean;
  v_notes text;
  v_tags text[];
  v_hh public.households%ROWTYPE;
  v_reused_hh_ids uuid[] := '{}'::uuid[];
  v_created_hh_ids uuid[] := '{}'::uuid[];
  v_created_guest_ids uuid[] := '{}'::uuid[];
  v_guests_created integer := 0;
  v_households_created integer := 0;
  v_households_reused integer := 0;
  v_has_primary boolean;
  v_active_member_count integer;
  v_new_seats integer;
  v_merged_tags text[];
  v_inserted_guest public.guests%ROWTYPE;
  v_job public.import_jobs%ROWTYPE;
  v_result jsonb;
  v_actor_email text;
BEGIN
  -- 1. Enforce AAL2 + active membership + `guests.manage` permission
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  v_clean_key := btrim(COALESCE(p_idempotency_key, ''));
  IF char_length(v_clean_key) < 8 OR char_length(v_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid Idempotency-Key (8..128 chars) is required' USING ERRCODE = 'check_violation';
  END IF;

  IF p_payload_hash IS NULL OR octet_length(p_payload_hash) <> 32 THEN
    RAISE EXCEPTION 'Valid 32-byte payload hash is required' USING ERRCODE = 'check_violation';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Import rows must be a JSON array' USING ERRCODE = 'check_violation';
  END IF;

  v_row_count := jsonb_array_length(p_rows);
  IF v_row_count < 1 OR v_row_count > 1000 THEN
    RAISE EXCEPTION 'Import must contain between 1 and 1000 valid rows' USING ERRCODE = 'check_violation';
  END IF;

  v_clean_file := left(btrim(COALESCE(p_file_name, 'import.csv')), 255);
  IF v_clean_file = '' THEN
    v_clean_file := 'import.csv';
  END IF;

  -- Ensure caller profile exists for FK on `public.import_jobs(created_by)`
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor_id) THEN
    SELECT email INTO v_actor_email FROM auth.users WHERE id = v_actor_id;
    INSERT INTO public.profiles (id, email, full_name)
    VALUES (
      v_actor_id,
      COALESCE(v_actor_email, 'admin@local.invalid'),
      COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member')
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  v_actor_label := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');

  -- 2. Serialize concurrent imports for the same wedding deterministically
  PERFORM pg_advisory_xact_lock(hashtextextended('guest_import:' || p_wedding_id::text, 0));

  -- 3. Idempotent replay check
  SELECT *
    INTO v_existing_job
    FROM public.import_jobs
   WHERE wedding_id = p_wedding_id
     AND job_kind = 'guest_import'
     AND idempotency_key = v_clean_key
   LIMIT 1;

  IF FOUND THEN
    IF v_existing_job.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key was already used with a different import payload' USING ERRCODE = '40001';
    END IF;
    RETURN COALESCE(v_existing_job.result_summary, '{}'::jsonb) || jsonb_build_object(
      'importId', v_existing_job.id,
      'idempotentReplay', true,
      'householdsCreated', v_existing_job.households_created,
      'householdsReused', v_existing_job.households_reused,
      'guestsCreated', v_existing_job.guests_created,
      'skippedRows', v_existing_job.rows_skipped,
      'failedRows', v_existing_job.rows_failed,
      'totalRows', v_existing_job.rows_submitted,
      'completedAt', v_existing_job.completed_at
    );
  END IF;

  -- 4. Preview token & snapshot freshness validation (when previewId supplied)
  v_current_fp := app_security.wedding_guest_snapshot_fingerprint(p_wedding_id);

  IF p_preview_id IS NOT NULL THEN
    SELECT *
      INTO v_preview
      FROM app_security.guest_import_previews
     WHERE id = p_preview_id
       AND wedding_id = p_wedding_id
       AND created_by = v_actor_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Import preview was not found or belongs to another user or wedding' USING ERRCODE = '42501';
    END IF;

    IF v_preview.consumed_at IS NOT NULL THEN
      RAISE EXCEPTION 'This import preview has already been committed' USING ERRCODE = '40001';
    END IF;

    IF v_preview.expires_at <= now() THEN
      RAISE EXCEPTION 'Import preview has expired. Please preview the file again.' USING ERRCODE = '40001';
    END IF;

    IF v_preview.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'Submitted rows do not match the approved import preview' USING ERRCODE = '40001';
    END IF;

    IF v_preview.snapshot_fingerprint <> v_current_fp THEN
      RAISE EXCEPTION 'Guest list changed since preview was generated. Refresh preview and try again.' USING ERRCODE = '40001';
    END IF;
  ELSIF p_expected_snapshot_fingerprint IS NOT NULL AND btrim(p_expected_snapshot_fingerprint) <> '' THEN
    IF p_expected_snapshot_fingerprint <> v_current_fp THEN
      RAISE EXCEPTION 'Guest list changed since preview was generated. Refresh preview and try again.' USING ERRCODE = '40001';
    END IF;
  END IF;

  -- 5. Process all approved rows atomically inside this single transaction
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(v_row) <> 'object' THEN
      RAISE EXCEPTION 'Each import row must be a JSON object' USING ERRCODE = 'check_violation';
    END IF;

    v_hh_id_text := NULLIF(btrim(COALESCE(v_row ->> 'householdId', '')), '');
    v_hh_name := btrim(COALESCE(v_row ->> 'householdName', ''));
    v_first_name := btrim(COALESCE(v_row ->> 'firstName', ''));
    v_last_name := btrim(COALESCE(v_row ->> 'lastName', ''));
    v_email := NULLIF(btrim(COALESCE(v_row ->> 'email', '')), '');
    v_phone := NULLIF(btrim(COALESCE(v_row ->> 'phone', '')), '');
    v_age_group := CASE WHEN lower(btrim(COALESCE(v_row ->> 'ageGroup', 'adult'))) = 'child' THEN 'child' ELSE 'adult' END;
    v_plus_one := COALESCE((v_row ->> 'plusOneAllowed')::boolean, false);
    v_notes := NULLIF(btrim(COALESCE(v_row ->> 'notes', '')), '');

    SELECT COALESCE(array_agg(DISTINCT btrim(t)), '{}'::text[])
      INTO v_tags
      FROM jsonb_array_elements_text(COALESCE(v_row -> 'tags', '[]'::jsonb)) AS t
     WHERE btrim(t) <> '';

    -- Field validation + formula-prefix & control-char rejection
    IF v_first_name = '' OR char_length(v_first_name) > 80 THEN
      RAISE EXCEPTION 'First name must be 1..80 characters' USING ERRCODE = 'check_violation';
    END IF;
    IF v_last_name = '' OR char_length(v_last_name) > 80 THEN
      RAISE EXCEPTION 'Last name must be 1..80 characters' USING ERRCODE = 'check_violation';
    END IF;
    IF v_hh_id_text IS NULL AND (v_hh_name = '' OR char_length(v_hh_name) > 120) THEN
      RAISE EXCEPTION 'Household name must be 1..120 characters' USING ERRCODE = 'check_violation';
    END IF;
    IF v_first_name ~ '^[=+\-@\x00-\x1f\x7f]' OR v_last_name ~ '^[=+\-@\x00-\x1f\x7f]'
       OR (v_hh_name <> '' AND v_hh_name ~ '^[=+\-@\x00-\x1f\x7f]') THEN
      RAISE EXCEPTION 'Formula-leading or control characters are rejected in names and households' USING ERRCODE = 'check_violation';
    END IF;
    IF v_email IS NOT NULL AND (v_email ~ '^[=+\-@\x00-\x1f\x7f]' OR v_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN
      RAISE EXCEPTION 'Invalid email address in import row' USING ERRCODE = 'check_violation';
    END IF;
    IF v_phone IS NOT NULL AND (char_length(v_phone) > 40 OR v_phone ~ '^[=@\x00-\x1f\x7f]') THEN
      RAISE EXCEPTION 'Invalid phone number in import row' USING ERRCODE = 'check_violation';
    END IF;
    IF v_notes IS NOT NULL AND (char_length(v_notes) > 500 OR v_notes ~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]') THEN
      RAISE EXCEPTION 'Invalid notes in import row' USING ERRCODE = 'check_violation';
    END IF;

    -- Resolve target household strictly within `p_wedding_id`
    IF v_hh_id_text IS NOT NULL THEN
      BEGIN
        v_hh_id := v_hh_id_text::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid householdId UUID in import row' USING ERRCODE = 'check_violation';
      END;

      SELECT *
        INTO v_hh
        FROM public.households
       WHERE wedding_id = p_wedding_id
         AND id = v_hh_id
       FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced household was not found in this wedding' USING ERRCODE = '42501';
      END IF;

      IF NOT (v_hh.id = ANY(v_reused_hh_ids)) AND NOT (v_hh.id = ANY(v_created_hh_ids)) THEN
        v_reused_hh_ids := array_append(v_reused_hh_ids, v_hh.id);
        v_households_reused := v_households_reused + 1;
      END IF;
    ELSE
      SELECT *
        INTO v_hh
        FROM public.households
       WHERE wedding_id = p_wedding_id
         AND lower(btrim(name)) = lower(v_hh_name)
       FOR UPDATE;

      IF FOUND THEN
        IF NOT (v_hh.id = ANY(v_reused_hh_ids)) AND NOT (v_hh.id = ANY(v_created_hh_ids)) THEN
          v_reused_hh_ids := array_append(v_reused_hh_ids, v_hh.id);
          v_households_reused := v_households_reused + 1;
        END IF;
      ELSE
        INSERT INTO public.households (
          wedding_id,
          name,
          salutation,
          seats_allocated,
          plus_one_allowed,
          tags
        )
        VALUES (
          p_wedding_id,
          v_hh_name,
          left(v_first_name, 160),
          CASE WHEN v_plus_one THEN 2 ELSE 1 END,
          v_plus_one,
          v_tags
        )
        RETURNING * INTO v_hh;

        v_created_hh_ids := array_append(v_created_hh_ids, v_hh.id);
        v_households_created := v_households_created + 1;
      END IF;
    END IF;

    -- Guard against concurrent overlapping exact same-household duplicate insertion
    -- unless administrator explicitly confirmed same-name duplicate inclusion.
    IF NOT COALESCE(p_allow_same_name_duplicates, false) THEN
      IF EXISTS (
        SELECT 1
          FROM public.guests g
         WHERE g.wedding_id = p_wedding_id
           AND g.household_id = v_hh.id
           AND g.archived_at IS NULL
           AND lower(btrim(g.first_name)) = lower(v_first_name)
           AND lower(btrim(g.last_name)) = lower(v_last_name)
      ) THEN
        RAISE EXCEPTION 'Guest % % already exists in household %', v_first_name, v_last_name, v_hh.name
          USING ERRCODE = '40001';
      END IF;
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.guests g
       WHERE g.wedding_id = p_wedding_id
         AND g.household_id = v_hh.id
         AND g.archived_at IS NULL
         AND g.is_primary = true
    ) INTO v_has_primary;

    INSERT INTO public.guests (
      wedding_id,
      household_id,
      first_name,
      last_name,
      email,
      phone,
      age_group,
      is_primary,
      notes
    )
    VALUES (
      p_wedding_id,
      v_hh.id,
      v_first_name,
      v_last_name,
      v_email,
      v_phone,
      v_age_group,
      NOT v_has_primary,
      v_notes
    )
    RETURNING * INTO v_inserted_guest;

    v_created_guest_ids := array_append(v_created_guest_ids, v_inserted_guest.id);
    v_guests_created := v_guests_created + 1;

    -- Recalculate household seats_allocated, plus_one_allowed, and merged tags safely
    SELECT COUNT(*)::integer
      INTO v_active_member_count
      FROM public.guests g
     WHERE g.wedding_id = p_wedding_id
       AND g.household_id = v_hh.id
       AND g.archived_at IS NULL
       AND g.plus_one_of IS NULL;

    v_new_seats := v_active_member_count + CASE WHEN (v_hh.plus_one_allowed OR v_plus_one) THEN 1 ELSE 0 END;
    IF v_new_seats > 20 THEN
      RAISE EXCEPTION 'Household % exceeds maximum of 20 allocated seats', v_hh.name
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT COALESCE(array_agg(DISTINCT t), '{}'::text[])
      INTO v_merged_tags
      FROM unnest(COALESCE(v_hh.tags, '{}'::text[]) || COALESCE(v_tags, '{}'::text[])) AS t
     WHERE btrim(t) <> '';

    UPDATE public.households
       SET seats_allocated = GREATEST(1, v_new_seats),
           plus_one_allowed = (v_hh.plus_one_allowed OR v_plus_one),
           tags = v_merged_tags,
           salutation = CASE
             WHEN v_hh.id = ANY(v_created_hh_ids) THEN
               left((
                 SELECT string_agg(g2.first_name, CASE WHEN v_active_member_count = 2 THEN ' & ' ELSE ', ' END ORDER BY g2.created_at, g2.id)
                   FROM public.guests g2
                  WHERE g2.wedding_id = p_wedding_id
                    AND g2.household_id = v_hh.id
                    AND g2.archived_at IS NULL
                    AND g2.plus_one_of IS NULL
               ), 160)
             ELSE salutation
           END
     WHERE id = v_hh.id
       AND wedding_id = p_wedding_id;
  END LOOP;

  -- 6. Mark preview consumed (if supplied)
  IF p_preview_id IS NOT NULL THEN
    UPDATE app_security.guest_import_previews
       SET consumed_at = now()
     WHERE id = p_preview_id
       AND wedding_id = p_wedding_id;
  END IF;

  -- 7. Record non-sensitive import history in `public.import_jobs`
  v_result := jsonb_build_object(
    'idempotentReplay', false,
    'householdsCreated', v_households_created,
    'householdsReused', v_households_reused,
    'guestsCreated', v_guests_created,
    'skippedRows', GREATEST(0, COALESCE(p_skipped_rows, 0)),
    'failedRows', GREATEST(0, COALESCE(p_failed_rows, 0)),
    'totalRows', GREATEST(v_row_count, COALESCE(p_total_rows, v_row_count)),
    'createdGuestIds', to_jsonb(v_created_guest_ids),
    'createdHouseholdIds', to_jsonb(v_created_hh_ids)
  );

  INSERT INTO public.import_jobs (
    wedding_id,
    job_kind,
    file_name,
    status,
    rows_submitted,
    households_created,
    households_reused,
    guests_created,
    rows_skipped,
    rows_failed,
    idempotency_key,
    payload_hash,
    request_id,
    result_summary,
    created_by,
    completed_at
  )
  VALUES (
    p_wedding_id,
    'guest_import',
    v_clean_file,
    'completed',
    GREATEST(v_row_count, COALESCE(p_total_rows, v_row_count)),
    v_households_created,
    v_households_reused,
    v_guests_created,
    GREATEST(0, COALESCE(p_skipped_rows, 0)),
    GREATEST(0, COALESCE(p_failed_rows, 0)),
    v_clean_key,
    p_payload_hash,
    NULLIF(btrim(COALESCE(p_request_id, '')), ''),
    v_result,
    v_actor_id,
    now()
  )
  RETURNING * INTO v_job;

  -- 8. Write non-sensitive audit event (ZERO emails, phones, or raw spreadsheet rows)
  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'guest.imported',
    'user',
    v_actor_id,
    v_actor_label,
    format('Imported %s guests (%s new households, %s existing)', v_guests_created, v_households_created, v_households_reused),
    jsonb_build_object(
      'importId', v_job.id,
      'fileName', v_clean_file,
      'guestsCreated', v_guests_created,
      'householdsCreated', v_households_created,
      'householdsReused', v_households_reused,
      'skippedRows', v_job.rows_skipped,
      'failedRows', v_job.rows_failed,
      'requestId', v_job.request_id
    )
  );

  RETURN v_result || jsonb_build_object(
    'importId', v_job.id,
    'completedAt', v_job.completed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.execute_guest_import_atomic(uuid, text, bytea, jsonb, text, uuid, text, integer, integer, integer, boolean, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.execute_guest_import_atomic(uuid, text, bytea, jsonb, text, uuid, text, integer, integer, integer, boolean, text, text)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. RPC: `public.list_guest_import_runs`
--    Returns bounded non-sensitive import history for `guests.manage` actors.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_guest_import_runs(
  p_wedding_id uuid,
  p_limit integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(50, GREATEST(1, COALESCE(p_limit, 20)));
  v_items jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'fileName', sub.file_name,
        'status', sub.status,
        'totalRows', sub.rows_submitted,
        'guestsCreated', sub.guests_created,
        'householdsCreated', sub.households_created,
        'householdsReused', sub.households_reused,
        'skippedRows', sub.rows_skipped,
        'failedRows', sub.rows_failed,
        'actorName', sub.actor_name,
        'requestId', sub.request_id,
        'createdAt', sub.created_at,
        'completedAt', sub.completed_at
      )
      ORDER BY sub.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT
      j.id,
      j.file_name,
      j.status,
      j.rows_submitted,
      j.guests_created,
      j.households_created,
      j.households_reused,
      j.rows_skipped,
      j.rows_failed,
      COALESCE(p.full_name, 'Team member') AS actor_name,
      j.request_id,
      j.created_at,
      j.completed_at
    FROM public.import_jobs j
    LEFT JOIN public.profiles p ON p.id = j.created_by
    WHERE j.wedding_id = p_wedding_id
      AND j.job_kind = 'guest_import'
    ORDER BY j.created_at DESC
    LIMIT v_limit
  ) sub;

  RETURN v_items;
END;
$$;

REVOKE ALL ON FUNCTION public.list_guest_import_runs(uuid, integer)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.list_guest_import_runs(uuid, integer)
  TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. RPC: `public.record_data_export_audit`
--    Enforces AAL2 + `data.export` + source-module permission inside PostgreSQL
--    and records non-sensitive export metadata in `import_jobs` + `audit_logs`.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_data_export_audit(
  p_wedding_id uuid,
  p_report_key text,
  p_format text,
  p_row_count integer,
  p_file_name text,
  p_filters jsonb DEFAULT '{}'::jsonb,
  p_actor_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_label text;
  v_actor_email text;
  v_report text := lower(btrim(COALESCE(p_report_key, '')));
  v_fmt text := lower(btrim(COALESCE(p_format, 'csv')));
  v_clean_file text;
  v_job public.import_jobs%ROWTYPE;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'data.export') THEN
    RAISE EXCEPTION 'Missing required permission: data.export' USING ERRCODE = '42501';
  END IF;

  IF v_report NOT IN (
    'guests', 'households', 'invitations', 'pending', 'rsvps', 'attending',
    'plus_ones', 'meals', 'dietary', 'seating', 'tables', 'table_catering',
    'songs', 'dj_playlist', 'messages', 'summary', 'workbook'
  ) THEN
    RAISE EXCEPTION 'Unsupported export report key' USING ERRCODE = 'check_violation';
  END IF;

  IF v_fmt NOT IN ('csv', 'xlsx', 'json') THEN
    RAISE EXCEPTION 'Unsupported export format' USING ERRCODE = 'check_violation';
  END IF;

  -- Enforce source-module least-privilege permission independently in PostgreSQL
  IF v_report IN ('guests', 'households', 'invitations', 'pending', 'messages') THEN
    IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
      RAISE EXCEPTION 'Missing required permission: guests.manage for % export', v_report USING ERRCODE = '42501';
    END IF;
  ELSIF v_report IN ('rsvps', 'attending', 'plus_ones', 'meals', 'dietary', 'songs', 'dj_playlist') THEN
    IF NOT app_security.has_permission(p_wedding_id, 'rsvps.manage') THEN
      RAISE EXCEPTION 'Missing required permission: rsvps.manage for % export', v_report USING ERRCODE = '42501';
    END IF;
  ELSIF v_report IN ('seating', 'tables', 'table_catering') THEN
    IF NOT app_security.has_permission(p_wedding_id, 'seating.manage') THEN
      RAISE EXCEPTION 'Missing required permission: seating.manage for % export', v_report USING ERRCODE = '42501';
    END IF;
  END IF;

  v_clean_file := left(btrim(COALESCE(p_file_name, v_report || '.' || v_fmt)), 255);
  IF v_clean_file = '' THEN
    v_clean_file := v_report || '.' || v_fmt;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor_id) THEN
    SELECT email INTO v_actor_email FROM auth.users WHERE id = v_actor_id;
    INSERT INTO public.profiles (id, email, full_name)
    VALUES (
      v_actor_id,
      COALESCE(v_actor_email, 'admin@local.invalid'),
      COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member')
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  v_actor_label := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');

  INSERT INTO public.import_jobs (
    wedding_id,
    job_kind,
    file_name,
    status,
    rows_submitted,
    report_key,
    report_format,
    request_id,
    result_summary,
    created_by,
    completed_at
  )
  VALUES (
    p_wedding_id,
    'data_export',
    v_clean_file,
    'completed',
    LEAST(1000, GREATEST(0, COALESCE(p_row_count, 0))),
    v_report,
    v_fmt,
    NULLIF(btrim(COALESCE(p_request_id, '')), ''),
    jsonb_build_object(
      'reportKey', v_report,
      'format', v_fmt,
      'rowCount', GREATEST(0, COALESCE(p_row_count, 0)),
      'filters', CASE WHEN p_filters IS NOT NULL AND jsonb_typeof(p_filters) = 'object' THEN p_filters ELSE '{}'::jsonb END
    ),
    v_actor_id,
    now()
  )
  RETURNING * INTO v_job;

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'data.exported',
    'user',
    v_actor_id,
    v_actor_label,
    format('Exported %s report (%s, %s rows)', v_report, upper(v_fmt), GREATEST(0, COALESCE(p_row_count, 0))),
    jsonb_build_object(
      'exportId', v_job.id,
      'reportKey', v_report,
      'format', v_fmt,
      'rowCount', GREATEST(0, COALESCE(p_row_count, 0)),
      'requestId', v_job.request_id
    )
  );

  RETURN jsonb_build_object(
    'exportId', v_job.id,
    'reportKey', v_report,
    'format', v_fmt,
    'rowCount', GREATEST(0, COALESCE(p_row_count, 0)),
    'exportedAt', v_job.completed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_data_export_audit(uuid, text, text, integer, text, jsonb, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.record_data_export_audit(uuid, text, text, integer, text, jsonb, text, text)
  TO authenticated, service_role;
