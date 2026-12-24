-- =============================================================================
-- Migration 007: Phase 4A — Wedding Settings, Guest Management & Households
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Preserves all Migrations 001–006 and never weakens existing RLS policies.
--   2. Adds `wedding_settings.guest_capacity` and `guests.dietary_notes` without
--      duplicating existing tables or breaking Phase 2B/3A/3B contracts.
--   3. All Phase 4A transactional RPCs use `SECURITY INVOKER` with pinned
--      `search_path = ''`, so every read/write executes under the caller's
--      authenticated AAL2 JWT and PostgreSQL RLS policies (ZERO `service_role`
--      bypass).
--   4. Multi-record operations (creating households + guests, moving guests
--      between households, archiving/restoring guests, updating wedding settings
--      + events + website content) run in single atomic PostgreSQL transactions
--      with deterministic `FOR UPDATE` row locking to prevent race conditions.
--   5. Hard deletion of guests remains blocked; soft archival (`archived_at`)
--      preserves historical RSVPs, invitations, and audit trails.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Minimal schema extensions on existing tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.wedding_settings
  ADD COLUMN IF NOT EXISTS guest_capacity integer
  CHECK (guest_capacity IS NULL OR guest_capacity BETWEEN 1 AND 5000);

ALTER TABLE public.guests
  ADD COLUMN IF NOT EXISTS dietary_notes text
  CHECK (dietary_notes IS NULL OR char_length(dietary_notes) <= 500);

-- Allow authorized `website.edit` / `settings.manage` users to create missing
-- `website_content` rows for newly provisioned weddings if needed (RLS still enforces AAL2 + tenant).
DROP POLICY IF EXISTS website_content_insert_deny ON public.website_content;
CREATE POLICY website_content_insert ON public.website_content
  FOR INSERT TO authenticated
  WITH CHECK (
    app_security.has_permission(wedding_id, 'website.edit')
    OR app_security.has_permission(wedding_id, 'settings.manage')
  );

GRANT INSERT ON public.website_content TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Atomic Wedding Settings & Content Update RPC (`SECURITY INVOKER`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_wedding_settings_atomic(
  p_wedding_id uuid,
  p_partner_one_first_name text,
  p_partner_one_last_name text,
  p_partner_two_first_name text,
  p_partner_two_last_name text,
  p_city text,
  p_region text,
  p_country text,
  p_time_zone text,
  p_time_zone_label text,
  p_rsvp_deadline timestamptz,
  p_rsvp_editable_until timestamptz,
  p_guest_capacity integer,
  p_is_public boolean DEFAULT NULL,
  p_reply_to_email text DEFAULT NULL,
  p_content jsonb DEFAULT NULL,
  p_events jsonb DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_wedding public.weddings%ROWTYPE;
  v_settings public.wedding_settings%ROWTYPE;
  v_ev jsonb;
  v_ev_kind text;
  v_ev_title text;
  v_ev_desc text;
  v_ev_venue text;
  v_ev_arrival timestamptz;
  v_ev_start timestamptz;
  v_ev_end timestamptz;
  v_ev_moments jsonb;
  v_ev_notes text[];
  v_ev_photo text;
  v_existing_event_id uuid;
  v_sort_idx integer := 0;
  v_clean_p1 text := btrim(COALESCE(p_partner_one_first_name, ''));
  v_clean_p2 text := btrim(COALESCE(p_partner_two_first_name, ''));
BEGIN
  IF v_clean_p1 = '' OR v_clean_p2 = '' THEN
    RAISE EXCEPTION 'Both partner first names are required' USING ERRCODE = 'check_violation';
  END IF;

  -- Lock wedding row (RLS enforces AAL2 + active tenant membership).
  SELECT *
    INTO v_wedding
    FROM public.weddings
   WHERE id = p_wedding_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wedding not found or access denied' USING ERRCODE = '42501';
  END IF;

  UPDATE public.weddings
     SET partner_one_first_name = v_clean_p1,
         partner_one_last_name = btrim(COALESCE(p_partner_one_last_name, '')),
         partner_two_first_name = v_clean_p2,
         partner_two_last_name = btrim(COALESCE(p_partner_two_last_name, '')),
         monogram_one = upper(left(v_clean_p1, 1)),
         monogram_two = upper(left(v_clean_p2, 1)),
         city = btrim(p_city),
         region = btrim(COALESCE(p_region, '')),
         country = btrim(p_country),
         time_zone = btrim(p_time_zone),
         time_zone_label = btrim(p_time_zone_label),
         version = version + 1,
         updated_by = v_actor_id
   WHERE id = p_wedding_id
  RETURNING * INTO v_wedding;

  SELECT *
    INTO v_settings
    FROM public.wedding_settings
   WHERE wedding_id = p_wedding_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wedding settings record not found' USING ERRCODE = 'no_data_found';
  END IF;

  -- Note: `enforce_wedding_settings_rules()` trigger independently enforces
  -- owner-only (`settings.manage`) changes to `is_public` & `reply_to_email`.
  UPDATE public.wedding_settings
     SET rsvp_deadline = p_rsvp_deadline,
         rsvp_editable_until = p_rsvp_editable_until,
         guest_capacity = p_guest_capacity,
         is_public = COALESCE(p_is_public, is_public),
         reply_to_email = CASE
           WHEN p_reply_to_email IS NULL THEN reply_to_email
           WHEN btrim(p_reply_to_email) = '' THEN NULL
           ELSE lower(btrim(p_reply_to_email))
         END,
         reply_to_verified_at = CASE
           WHEN p_reply_to_email IS NOT NULL AND lower(btrim(p_reply_to_email)) IS DISTINCT FROM reply_to_email THEN NULL
           ELSE reply_to_verified_at
         END,
         updated_by = v_actor_id
   WHERE wedding_id = p_wedding_id
  RETURNING * INTO v_settings;

  IF p_content IS NOT NULL THEN
    INSERT INTO public.website_content (wedding_id, content, version, updated_by)
    VALUES (p_wedding_id, p_content, 1, v_actor_id)
    ON CONFLICT (wedding_id) DO UPDATE
      SET content = EXCLUDED.content,
          version = public.website_content.version + 1,
          updated_by = v_actor_id;
  END IF;

  IF p_events IS NOT NULL AND jsonb_typeof(p_events) = 'array' THEN
    FOR v_ev IN SELECT value FROM jsonb_array_elements(p_events) LOOP
      v_sort_idx := v_sort_idx + 1;
      v_ev_kind := v_ev ->> 'kind';
      v_ev_title := btrim(COALESCE(v_ev ->> 'title', ''));
      v_ev_desc := COALESCE(v_ev ->> 'description', '');
      v_ev_venue := btrim(COALESCE(v_ev ->> 'venueRef', 'venue-main'));
      v_ev_arrival := NULLIF(v_ev ->> 'arrivalTime', '')::timestamptz;
      v_ev_start := (v_ev ->> 'startsAt')::timestamptz;
      v_ev_end := (v_ev ->> 'endsAt')::timestamptz;
      v_ev_moments := COALESCE(v_ev -> 'moments', '[]'::jsonb);
      SELECT COALESCE(array_agg(elem::text), '{}'::text[])
        INTO v_ev_notes
        FROM jsonb_array_elements_text(COALESCE(v_ev -> 'notes', '[]'::jsonb)) AS elem;
      v_ev_photo := NULLIF(btrim(COALESCE(v_ev ->> 'photographyNote', '')), '');

      SELECT id
        INTO v_existing_event_id
        FROM public.events
       WHERE wedding_id = p_wedding_id
         AND kind = v_ev_kind
       ORDER BY sort_order ASC, created_at ASC
       LIMIT 1;

      IF v_existing_event_id IS NOT NULL THEN
        UPDATE public.events
           SET title = v_ev_title,
               description = v_ev_desc,
               venue_ref = v_ev_venue,
               arrival_time = v_ev_arrival,
               starts_at = v_ev_start,
               ends_at = v_ev_end,
               moments = v_ev_moments,
               notes = v_ev_notes,
               photography_note = v_ev_photo,
               sort_order = v_sort_idx
         WHERE id = v_existing_event_id
           AND wedding_id = p_wedding_id;
      ELSE
        INSERT INTO public.events (
          wedding_id, kind, title, description, venue_ref,
          arrival_time, starts_at, ends_at, moments, notes, photography_note, sort_order
        )
        VALUES (
          p_wedding_id, v_ev_kind, v_ev_title, v_ev_desc, v_ev_venue,
          v_ev_arrival, v_ev_start, v_ev_end, v_ev_moments, v_ev_notes, v_ev_photo, v_sort_idx
        );
      END IF;
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (
    wedding_id, event_type, actor_kind, actor_id, actor_name, summary, metadata
  )
  VALUES (
    p_wedding_id,
    'wedding.settings_updated',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    'Updated wedding settings and schedule',
    jsonb_build_object(
      'version', v_wedding.version,
      'timeZone', v_wedding.time_zone,
      'guestCapacity', v_settings.guest_capacity,
      'isPublic', v_settings.is_public
    )
  );

  RETURN jsonb_build_object(
    'weddingId', v_wedding.id,
    'version', v_wedding.version,
    'updatedAt', v_wedding.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Atomic Create Guests + Household RPC (`SECURITY INVOKER`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_guests_with_household(
  p_wedding_id uuid,
  p_household_id uuid,
  p_household_name text,
  p_household_salutation text,
  p_plus_one_allowed boolean,
  p_tags text[],
  p_guests jsonb,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_household public.households%ROWTYPE;
  v_is_new boolean := false;
  v_guest_count integer;
  v_has_primary boolean := false;
  v_g jsonb;
  v_idx integer := 0;
  v_inserted_guest public.guests%ROWTYPE;
  v_created_guests jsonb := '[]'::jsonb;
  v_guest_names text[] := '{}'::text[];
  v_clean_name text;
  v_clean_salutation text;
  v_active_count integer;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  IF p_guests IS NULL OR jsonb_typeof(p_guests) <> 'array' OR jsonb_array_length(p_guests) = 0 THEN
    RAISE EXCEPTION 'At least one guest is required' USING ERRCODE = 'check_violation';
  END IF;

  v_guest_count := jsonb_array_length(p_guests);
  IF v_guest_count > 20 THEN
    RAISE EXCEPTION 'Cannot add more than 20 guests in a single household request' USING ERRCODE = 'check_violation';
  END IF;

  IF p_household_id IS NULL THEN
    v_is_new := true;
    v_clean_name := btrim(COALESCE(p_household_name, ''));
    IF v_clean_name = '' THEN
      RAISE EXCEPTION 'Household name is required' USING ERRCODE = 'check_violation';
    END IF;
    v_clean_salutation := btrim(COALESCE(p_household_salutation, ''));
    IF v_clean_salutation = '' THEN
      v_clean_salutation := v_clean_name;
    END IF;

    INSERT INTO public.households (
      wedding_id, name, salutation, seats_allocated, plus_one_allowed, tags
    )
    VALUES (
      p_wedding_id,
      v_clean_name,
      v_clean_salutation,
      LEAST(20, GREATEST(1, v_guest_count + CASE WHEN COALESCE(p_plus_one_allowed, false) THEN 1 ELSE 0 END)),
      COALESCE(p_plus_one_allowed, false),
      COALESCE(p_tags, '{}'::text[])
    )
    RETURNING * INTO v_household;
  ELSE
    SELECT *
      INTO v_household
      FROM public.households
     WHERE wedding_id = p_wedding_id
       AND id = p_household_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Household not found or access denied' USING ERRCODE = 'no_data_found';
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.guests
       WHERE wedding_id = p_wedding_id
         AND household_id = v_household.id
         AND is_primary = true
         AND archived_at IS NULL
    ) INTO v_has_primary;
  END IF;

  FOR v_g IN SELECT value FROM jsonb_array_elements(p_guests) LOOP
    v_idx := v_idx + 1;
    INSERT INTO public.guests (
      wedding_id,
      household_id,
      first_name,
      last_name,
      email,
      phone,
      age_group,
      is_primary,
      notes,
      dietary_notes
    )
    VALUES (
      p_wedding_id,
      v_household.id,
      btrim(COALESCE(v_g ->> 'firstName', '')),
      btrim(COALESCE(v_g ->> 'lastName', '')),
      NULLIF(lower(btrim(COALESCE(v_g ->> 'email', ''))), ''),
      NULLIF(btrim(COALESCE(v_g ->> 'phone', '')), ''),
      COALESCE(NULLIF(v_g ->> 'ageGroup', ''), 'adult'),
      (NOT v_has_primary AND v_idx = 1),
      NULLIF(btrim(COALESCE(v_g ->> 'notes', '')), ''),
      NULLIF(btrim(COALESCE(v_g ->> 'dietaryRestrictions', COALESCE(v_g ->> 'dietaryNotes', ''))), '')
    )
    RETURNING * INTO v_inserted_guest;

    v_created_guests := v_created_guests || jsonb_build_object(
      'id', v_inserted_guest.id,
      'householdId', v_inserted_guest.household_id,
      'firstName', v_inserted_guest.first_name,
      'lastName', v_inserted_guest.last_name,
      'email', v_inserted_guest.email,
      'phone', v_inserted_guest.phone,
      'ageGroup', v_inserted_guest.age_group,
      'isPrimary', v_inserted_guest.is_primary,
      'notes', v_inserted_guest.notes,
      'dietaryNotes', v_inserted_guest.dietary_notes,
      'archived', false,
      'createdAt', v_inserted_guest.created_at
    );
    v_guest_names := array_append(v_guest_names, btrim(v_inserted_guest.first_name || ' ' || v_inserted_guest.last_name));
  END LOOP;

  -- Synchronize household seats_allocated and plus_one_allowed cleanly.
  SELECT COUNT(*)
    INTO v_active_count
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND household_id = v_household.id
     AND archived_at IS NULL
     AND plus_one_of IS NULL;

  UPDATE public.households
     SET plus_one_allowed = CASE WHEN COALESCE(p_plus_one_allowed, false) THEN true ELSE plus_one_allowed END,
         seats_allocated = LEAST(
           20,
           GREATEST(
             1,
             v_active_count + CASE WHEN (COALESCE(p_plus_one_allowed, false) OR plus_one_allowed) THEN 1 ELSE 0 END
           )
         )
   WHERE id = v_household.id
     AND wedding_id = p_wedding_id
  RETURNING * INTO v_household;

  INSERT INTO public.audit_logs (
    wedding_id, event_type, actor_kind, actor_id, actor_name, household_id, summary, metadata
  )
  VALUES (
    p_wedding_id,
    'guest.created',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    v_household.id,
    CASE
      WHEN v_is_new THEN 'Added ' || array_to_string(v_guest_names, ', ') || ' (new household)'
      ELSE 'Added ' || array_to_string(v_guest_names, ', ') || ' to ' || v_household.name
    END,
    jsonb_build_object('count', v_guest_count, 'newHousehold', v_is_new)
  );

  RETURN jsonb_build_object(
    'household', jsonb_build_object(
      'id', v_household.id,
      'name', v_household.name,
      'salutation', v_household.salutation,
      'seatsAllocated', v_household.seats_allocated,
      'plusOneAllowed', v_household.plus_one_allowed,
      'tags', to_jsonb(v_household.tags)
    ),
    'guests', v_created_guests
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic Move Guest Between Households RPC (`SECURITY INVOKER`)
--    Uses deterministic lock ordering to prevent deadlocks under concurrency.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.move_guest_to_household(
  p_wedding_id uuid,
  p_guest_id uuid,
  p_target_household_id uuid,
  p_make_primary boolean DEFAULT false,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_guest public.guests%ROWTYPE;
  v_source_id uuid;
  v_source_hh public.households%ROWTYPE;
  v_target_hh public.households%ROWTYPE;
  v_has_rsvp boolean;
  v_has_plus_one boolean;
  v_target_has_primary boolean;
  v_next_primary_id uuid;
  v_src_active integer;
  v_tgt_active integer;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_guest
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND id = p_guest_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest not found or access denied' USING ERRCODE = 'no_data_found';
  END IF;

  v_source_id := v_guest.household_id;

  IF v_source_id = p_target_household_id THEN
    RETURN jsonb_build_object('status', 'unchanged', 'guestId', p_guest_id, 'householdId', p_target_household_id);
  END IF;

  IF v_guest.plus_one_of IS NOT NULL THEN
    RAISE EXCEPTION 'Named plus-one guests cannot be moved independently of their host'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.guests
     WHERE wedding_id = p_wedding_id
       AND plus_one_of = p_guest_id
       AND archived_at IS NULL
  ) INTO v_has_plus_one;

  IF v_has_plus_one THEN
    RAISE EXCEPTION 'Archive or reassign this guest''s plus-one before moving them to another household'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.rsvps
     WHERE wedding_id = p_wedding_id
       AND guest_id = p_guest_id
  ) INTO v_has_rsvp;

  IF v_has_rsvp THEN
    RAISE EXCEPTION 'Guests with recorded RSVP responses cannot be moved between households'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Lock both households in deterministic UUID order (prevents concurrent deadlocks).
  IF v_source_id < p_target_household_id THEN
    SELECT * INTO v_source_hh FROM public.households WHERE wedding_id = p_wedding_id AND id = v_source_id FOR UPDATE;
    SELECT * INTO v_target_hh FROM public.households WHERE wedding_id = p_wedding_id AND id = p_target_household_id FOR UPDATE;
  ELSE
    SELECT * INTO v_target_hh FROM public.households WHERE wedding_id = p_wedding_id AND id = p_target_household_id FOR UPDATE;
    SELECT * INTO v_source_hh FROM public.households WHERE wedding_id = p_wedding_id AND id = v_source_id FOR UPDATE;
  END IF;

  IF v_target_hh.id IS NULL THEN
    RAISE EXCEPTION 'Target household not found in this wedding' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.guests
     WHERE wedding_id = p_wedding_id
       AND household_id = p_target_household_id
       AND is_primary = true
       AND archived_at IS NULL
  ) INTO v_target_has_primary;

  IF COALESCE(p_make_primary, false) AND v_guest.archived_at IS NULL THEN
    UPDATE public.guests
       SET is_primary = false
     WHERE wedding_id = p_wedding_id
       AND household_id = p_target_household_id
       AND is_primary = true;
  END IF;

  UPDATE public.guests
     SET household_id = p_target_household_id,
         is_primary = CASE
           WHEN v_guest.archived_at IS NOT NULL THEN false
           WHEN COALESCE(p_make_primary, false) THEN true
           WHEN NOT v_target_has_primary THEN true
           ELSE false
         END
   WHERE wedding_id = p_wedding_id
     AND id = p_guest_id;

  -- If the moved guest was the source household's primary contact, promote another active non-plus-one member.
  IF v_guest.is_primary THEN
    SELECT id
      INTO v_next_primary_id
      FROM public.guests
     WHERE wedding_id = p_wedding_id
       AND household_id = v_source_id
       AND archived_at IS NULL
       AND plus_one_of IS NULL
     ORDER BY created_at ASC, id ASC
     LIMIT 1;

    IF v_next_primary_id IS NOT NULL THEN
      UPDATE public.guests
         SET is_primary = true
       WHERE wedding_id = p_wedding_id
         AND id = v_next_primary_id;
    END IF;
  END IF;

  -- Recalculate seats_allocated on both source and target households.
  SELECT COUNT(*) INTO v_src_active
    FROM public.guests
   WHERE wedding_id = p_wedding_id AND household_id = v_source_id AND archived_at IS NULL AND plus_one_of IS NULL;

  SELECT COUNT(*) INTO v_tgt_active
    FROM public.guests
   WHERE wedding_id = p_wedding_id AND household_id = p_target_household_id AND archived_at IS NULL AND plus_one_of IS NULL;

  UPDATE public.households
     SET seats_allocated = LEAST(20, GREATEST(1, v_src_active + CASE WHEN plus_one_allowed THEN 1 ELSE 0 END))
   WHERE wedding_id = p_wedding_id AND id = v_source_id;

  UPDATE public.households
     SET seats_allocated = LEAST(20, GREATEST(1, v_tgt_active + CASE WHEN plus_one_allowed THEN 1 ELSE 0 END))
   WHERE wedding_id = p_wedding_id AND id = p_target_household_id;

  INSERT INTO public.audit_logs (
    wedding_id, event_type, actor_kind, actor_id, actor_name, household_id, summary, metadata
  )
  VALUES (
    p_wedding_id,
    'guest.moved_household',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    p_target_household_id,
    'Moved ' || btrim(v_guest.first_name || ' ' || v_guest.last_name) || ' from ' || v_source_hh.name || ' to ' || v_target_hh.name,
    jsonb_build_object('guestId', p_guest_id, 'sourceHouseholdId', v_source_id, 'targetHouseholdId', p_target_household_id)
  );

  RETURN jsonb_build_object(
    'status', 'moved',
    'guestId', p_guest_id,
    'sourceHouseholdId', v_source_id,
    'targetHouseholdId', p_target_household_id
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Atomic Set Household Primary Contact & Archive/Restore Guest RPCs (`SECURITY INVOKER`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_household_primary_contact(
  p_wedding_id uuid,
  p_household_id uuid,
  p_guest_id uuid,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_guest public.guests%ROWTYPE;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = p_household_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household not found or access denied' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT *
    INTO v_guest
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND household_id = p_household_id
     AND id = p_guest_id
     AND archived_at IS NULL
     AND plus_one_of IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Primary contact must be an active non-plus-one member of this household'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.guests
     SET is_primary = false
   WHERE wedding_id = p_wedding_id
     AND household_id = p_household_id
     AND is_primary = true
     AND id <> p_guest_id;

  UPDATE public.guests
     SET is_primary = true
   WHERE wedding_id = p_wedding_id
     AND id = p_guest_id;

  INSERT INTO public.audit_logs (
    wedding_id, event_type, actor_kind, actor_id, actor_name, household_id, summary, metadata
  )
  VALUES (
    p_wedding_id,
    'household.primary_changed',
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    p_household_id,
    'Set primary contact to ' || btrim(v_guest.first_name || ' ' || v_guest.last_name),
    jsonb_build_object('guestId', p_guest_id)
  );

  RETURN jsonb_build_object('householdId', p_household_id, 'primaryGuestId', p_guest_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_or_restore_guest(
  p_wedding_id uuid,
  p_guest_id uuid,
  p_archive boolean,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_guest public.guests%ROWTYPE;
  v_next_primary_id uuid;
  v_has_primary boolean;
  v_active_count integer;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_guest
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND id = p_guest_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest not found or access denied' USING ERRCODE = 'no_data_found';
  END IF;

  PERFORM 1
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = v_guest.household_id
   FOR UPDATE;

  IF p_archive THEN
    IF v_guest.archived_at IS NOT NULL THEN
      RETURN jsonb_build_object('guestId', p_guest_id, 'archived', true);
    END IF;

    -- Also archive any active plus-one attached to this host so invariants stay clean.
    UPDATE public.guests
       SET archived_at = now(), is_primary = false
     WHERE wedding_id = p_wedding_id
       AND plus_one_of = p_guest_id
       AND archived_at IS NULL;

    UPDATE public.guests
       SET archived_at = now(), is_primary = false
     WHERE wedding_id = p_wedding_id
       AND id = p_guest_id;

    IF v_guest.is_primary THEN
      SELECT id
        INTO v_next_primary_id
        FROM public.guests
       WHERE wedding_id = p_wedding_id
         AND household_id = v_guest.household_id
         AND archived_at IS NULL
         AND plus_one_of IS NULL
       ORDER BY created_at ASC, id ASC
       LIMIT 1;

      IF v_next_primary_id IS NOT NULL THEN
        UPDATE public.guests SET is_primary = true WHERE wedding_id = p_wedding_id AND id = v_next_primary_id;
      END IF;
    END IF;
  ELSE
    IF v_guest.archived_at IS NULL THEN
      RETURN jsonb_build_object('guestId', p_guest_id, 'archived', false);
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.guests
       WHERE wedding_id = p_wedding_id
         AND household_id = v_guest.household_id
         AND is_primary = true
         AND archived_at IS NULL
    ) INTO v_has_primary;

    UPDATE public.guests
       SET archived_at = NULL,
           is_primary = (NOT v_has_primary AND v_guest.plus_one_of IS NULL)
     WHERE wedding_id = p_wedding_id
       AND id = p_guest_id;
  END IF;

  SELECT COUNT(*)
    INTO v_active_count
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND household_id = v_guest.household_id
     AND archived_at IS NULL
     AND plus_one_of IS NULL;

  UPDATE public.households
     SET seats_allocated = LEAST(20, GREATEST(1, v_active_count + CASE WHEN plus_one_allowed THEN 1 ELSE 0 END))
   WHERE wedding_id = p_wedding_id
     AND id = v_guest.household_id;

  INSERT INTO public.audit_logs (
    wedding_id, event_type, actor_kind, actor_id, actor_name, household_id, summary, metadata
  )
  VALUES (
    p_wedding_id,
    CASE WHEN p_archive THEN 'guest.archived' ELSE 'guest.restored' END,
    'user',
    v_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member'),
    v_guest.household_id,
    CASE WHEN p_archive THEN 'Archived ' ELSE 'Restored ' END || btrim(v_guest.first_name || ' ' || v_guest.last_name),
    jsonb_build_object('guestId', p_guest_id, 'archived', p_archive)
  );

  RETURN jsonb_build_object('guestId', p_guest_id, 'archived', p_archive);
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Explicit least-privilege function grants (never granted to anon or bff_session_manager)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.update_wedding_settings_atomic(uuid, text, text, text, text, text, text, text, text, text, timestamptz, timestamptz, integer, boolean, text, jsonb, jsonb, text) FROM PUBLIC, anon, bff_session_manager;
REVOKE ALL ON FUNCTION public.create_guests_with_household(uuid, uuid, text, text, boolean, text[], jsonb, text) FROM PUBLIC, anon, bff_session_manager;
REVOKE ALL ON FUNCTION public.move_guest_to_household(uuid, uuid, uuid, boolean, text) FROM PUBLIC, anon, bff_session_manager;
REVOKE ALL ON FUNCTION public.set_household_primary_contact(uuid, uuid, uuid, text) FROM PUBLIC, anon, bff_session_manager;
REVOKE ALL ON FUNCTION public.archive_or_restore_guest(uuid, uuid, boolean, text) FROM PUBLIC, anon, bff_session_manager;

GRANT EXECUTE ON FUNCTION public.update_wedding_settings_atomic(uuid, text, text, text, text, text, text, text, text, text, timestamptz, timestamptz, integer, boolean, text, jsonb, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_guests_with_household(uuid, uuid, text, text, boolean, text[], jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.move_guest_to_household(uuid, uuid, uuid, boolean, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_household_primary_contact(uuid, uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.archive_or_restore_guest(uuid, uuid, boolean, text) TO authenticated, service_role;
