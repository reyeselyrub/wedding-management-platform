-- =============================================================================
-- Migration 010: Phase 6A — Real Meal Management, Menu Configuration &
--                Dietary Requirements
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Reuses existing Phase 2B tables (`public.meal_options`,
--      `public.meal_selections`, `public.rsvps`, `public.guests`,
--      `public.audit_logs`) without duplicating tables or weakening RLS.
--   2. Adds minimal additive lifecycle/concurrency columns on
--      `public.meal_options` (`version`, `archived_at`) maintained atomically
--      by `app_security.maintain_meal_option_lifecycle()`.
--   3. Preserves historical selections on rename, description edit, and
--      deactivation (`active = false`), blocks `children_only = true` if an
--      active adult guest currently holds that selection, and blocks silent
--      deletion of in-use meal options unless an authorized admin explicitly
--      reassigns or clears affected selections in one ACID transaction.
--   4. Create, update, and reorder RPCs use `SECURITY INVOKER` with pinned
--      `search_path = ''` (executing strictly under caller AAL2 JWT + RLS).
--      Safe delete/reassign uses `SECURITY DEFINER` with explicit AAL2 +
--      `website.edit` (+ `rsvps.manage` when modifying guest selections) checks
--      and is granted ONLY to `authenticated` and `service_role`.
--   5. Audit entries record strictly non-sensitive change metadata — NEVER
--      copying private guest allergy/dietary text or session credentials.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Minimal additive lifecycle & optimistic-concurrency columns on `meal_options`
-- -----------------------------------------------------------------------------
ALTER TABLE public.meal_options
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

UPDATE public.meal_options
   SET archived_at = COALESCE(archived_at, updated_at)
 WHERE active = false
   AND archived_at IS NULL;

CREATE OR REPLACE FUNCTION app_security.maintain_meal_option_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_adult_conflicts integer;
BEGIN
  -- Prevent toggling a meal option to `children_only = true` while active attending
  -- adult guests currently hold that meal selection.
  IF NEW.children_only = true AND OLD.children_only = false THEN
    SELECT COUNT(*)::integer
      INTO v_adult_conflicts
      FROM public.meal_selections ms
      JOIN public.rsvps r
        ON r.wedding_id = ms.wedding_id
       AND r.id = ms.rsvp_id
      JOIN public.guests g
        ON g.wedding_id = ms.wedding_id
       AND g.id = ms.guest_id
     WHERE ms.wedding_id = NEW.wedding_id
       AND ms.meal_option_id = NEW.id
       AND r.status = 'attending'
       AND g.archived_at IS NULL
       AND g.age_group <> 'child';

    IF v_adult_conflicts > 0 THEN
      RAISE EXCEPTION 'Cannot restrict this option to children while % adult guest(s) have selected it.',
        v_adult_conflicts
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Maintain `archived_at` consistently with `active`.
  IF NEW.active = false AND OLD.active = true THEN
    NEW.archived_at := COALESCE(NEW.archived_at, now());
  ELSIF NEW.active = true THEN
    NEW.archived_at := NULL;
  END IF;

  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_meal_options_lifecycle ON public.meal_options;
CREATE TRIGGER trg_meal_options_lifecycle
  BEFORE UPDATE ON public.meal_options
  FOR EACH ROW
  EXECUTE FUNCTION app_security.maintain_meal_option_lifecycle();

-- -----------------------------------------------------------------------------
-- 2. Atomic Create Meal Option RPC (`SECURITY INVOKER` — executes under RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_meal_option_atomic(
  p_wedding_id uuid,
  p_label text,
  p_description text DEFAULT '',
  p_category text DEFAULT 'other',
  p_children_only boolean DEFAULT false,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_label text := btrim(COALESCE(p_label, ''));
  v_clean_desc text := btrim(COALESCE(p_description, ''));
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_next_sort integer;
  v_opt public.meal_options%ROWTYPE;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'website.edit') THEN
    RAISE EXCEPTION 'Missing required permission: website.edit.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_label = '' OR char_length(v_clean_label) > 60 THEN
    RAISE EXCEPTION 'Meal option name must be 1–60 characters.' USING ERRCODE = '23514';
  END IF;

  IF char_length(v_clean_desc) > 140 THEN
    RAISE EXCEPTION 'Meal option description must be 140 characters or fewer.' USING ERRCODE = '23514';
  END IF;

  IF p_category NOT IN ('chicken', 'beef', 'fish', 'vegetarian', 'vegan', 'kids', 'other') THEN
    RAISE EXCEPTION 'Invalid meal category.' USING ERRCODE = '23514';
  END IF;

  -- Lock wedding row in share mode and existing options to assign deterministic sort_order.
  PERFORM 1 FROM public.meal_options m WHERE m.wedding_id = p_wedding_id FOR UPDATE;
  SELECT COALESCE(MAX(m.sort_order), -1) + 1
    INTO v_next_sort
    FROM public.meal_options m
   WHERE m.wedding_id = p_wedding_id;

  INSERT INTO public.meal_options (
    wedding_id,
    label,
    description,
    category,
    children_only,
    active,
    sort_order
  )
  VALUES (
    p_wedding_id,
    v_clean_label,
    v_clean_desc,
    p_category,
    COALESCE(p_children_only, false),
    true,
    v_next_sort
  )
  RETURNING * INTO v_opt;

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
    'meal.created',
    'user',
    v_actor_id,
    v_clean_actor,
    format('Added menu option "%s"', v_opt.label),
    jsonb_strip_nulls(jsonb_build_object(
      'mealOptionId', v_opt.id,
      'category', v_opt.category,
      'childrenOnly', v_opt.children_only,
      'sortOrder', v_opt.sort_order,
      'version', v_opt.version,
      'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
    ))
  );

  RETURN jsonb_build_object(
    'id', v_opt.id,
    'label', v_opt.label,
    'description', v_opt.description,
    'category', v_opt.category,
    'childrenOnly', v_opt.children_only,
    'active', v_opt.active,
    'sortOrder', v_opt.sort_order,
    'version', v_opt.version,
    'archivedAt', v_opt.archived_at,
    'createdAt', v_opt.created_at,
    'updatedAt', v_opt.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Atomic Update / Deactivate / Reactivate Meal Option RPC (`SECURITY INVOKER`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_meal_option_atomic(
  p_wedding_id uuid,
  p_meal_option_id uuid,
  p_label text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_category text DEFAULT NULL,
  p_children_only boolean DEFAULT NULL,
  p_active boolean DEFAULT NULL,
  p_expected_version integer DEFAULT NULL,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_opt public.meal_options%ROWTYPE;
  v_was_active boolean;
  v_clean_label text;
  v_clean_desc text;
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_event_type text;
  v_summary text;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'website.edit') THEN
    RAISE EXCEPTION 'Missing required permission: website.edit.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_opt
    FROM public.meal_options m
   WHERE m.wedding_id = p_wedding_id
     AND m.id = p_meal_option_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Menu option was not found in this wedding.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_opt.version <> p_expected_version THEN
    RAISE EXCEPTION 'This menu option was modified elsewhere (expected version %, current version %). Refresh and try again.',
      p_expected_version, v_opt.version
      USING ERRCODE = '40001';
  END IF;

  v_was_active := v_opt.active;
  v_clean_label := CASE WHEN p_label IS NOT NULL THEN btrim(p_label) ELSE v_opt.label END;
  v_clean_desc := CASE WHEN p_description IS NOT NULL THEN btrim(p_description) ELSE v_opt.description END;

  IF v_clean_label = '' OR char_length(v_clean_label) > 60 THEN
    RAISE EXCEPTION 'Meal option name must be 1–60 characters.' USING ERRCODE = '23514';
  END IF;
  IF char_length(v_clean_desc) > 140 THEN
    RAISE EXCEPTION 'Meal option description must be 140 characters or fewer.' USING ERRCODE = '23514';
  END IF;
  IF p_category IS NOT NULL AND p_category NOT IN ('chicken', 'beef', 'fish', 'vegetarian', 'vegan', 'kids', 'other') THEN
    RAISE EXCEPTION 'Invalid meal category.' USING ERRCODE = '23514';
  END IF;

  UPDATE public.meal_options
     SET label = v_clean_label,
         description = v_clean_desc,
         category = COALESCE(p_category, category),
         children_only = COALESCE(p_children_only, children_only),
         active = COALESCE(p_active, active)
   WHERE wedding_id = p_wedding_id
     AND id = p_meal_option_id
  RETURNING * INTO v_opt;

  IF p_active IS NOT NULL AND p_active IS DISTINCT FROM v_was_active THEN
    v_event_type := CASE WHEN v_opt.active THEN 'meal.reactivated' ELSE 'meal.deactivated' END;
    v_summary := CASE
      WHEN v_opt.active THEN format('Reactivated menu option "%s"', v_opt.label)
      ELSE format('Deactivated menu option "%s"', v_opt.label)
    END;
  ELSE
    v_event_type := 'meal.updated';
    v_summary := format('Updated menu option "%s"', v_opt.label);
  END IF;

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
    v_event_type,
    'user',
    v_actor_id,
    v_clean_actor,
    v_summary,
    jsonb_strip_nulls(jsonb_build_object(
      'mealOptionId', v_opt.id,
      'category', v_opt.category,
      'childrenOnly', v_opt.children_only,
      'active', v_opt.active,
      'version', v_opt.version,
      'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
    ))
  );

  RETURN jsonb_build_object(
    'id', v_opt.id,
    'label', v_opt.label,
    'description', v_opt.description,
    'category', v_opt.category,
    'childrenOnly', v_opt.children_only,
    'active', v_opt.active,
    'sortOrder', v_opt.sort_order,
    'version', v_opt.version,
    'archivedAt', v_opt.archived_at,
    'createdAt', v_opt.created_at,
    'updatedAt', v_opt.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic Reorder Meal Options RPC (`SECURITY INVOKER` — executes under RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reorder_meal_options_atomic(
  p_wedding_id uuid,
  p_ordered_ids uuid[],
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_existing_count integer;
  v_distinct_input_count integer;
  v_matched_count integer;
  v_idx integer;
  v_id uuid;
  v_rows jsonb;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'website.edit') THEN
    RAISE EXCEPTION 'Missing required permission: website.edit.' USING ERRCODE = '42501';
  END IF;

  IF p_ordered_ids IS NULL OR array_length(p_ordered_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Provide the full ordered list of menu option IDs.' USING ERRCODE = '23514';
  END IF;

  -- Lock all options for this wedding in deterministic UUID order to prevent deadlocks.
  PERFORM 1
    FROM public.meal_options m
   WHERE m.wedding_id = p_wedding_id
   ORDER BY m.id ASC
   FOR UPDATE;

  SELECT COUNT(*)::integer INTO v_existing_count
    FROM public.meal_options m
   WHERE m.wedding_id = p_wedding_id;

  SELECT COUNT(DISTINCT x)::integer INTO v_distinct_input_count
    FROM unnest(p_ordered_ids) AS x;

  SELECT COUNT(*)::integer INTO v_matched_count
    FROM public.meal_options m
   WHERE m.wedding_id = p_wedding_id
     AND m.id = ANY(p_ordered_ids);

  IF v_distinct_input_count <> array_length(p_ordered_ids, 1)
     OR v_existing_count <> array_length(p_ordered_ids, 1)
     OR v_matched_count <> v_existing_count THEN
    RAISE EXCEPTION 'The menu changed in the meantime. Please refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  v_idx := 0;
  FOREACH v_id IN ARRAY p_ordered_ids LOOP
    UPDATE public.meal_options
       SET sort_order = v_idx
     WHERE wedding_id = p_wedding_id
       AND id = v_id;
    v_idx := v_idx + 1;
  END LOOP;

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
    'meal.reordered',
    'user',
    v_actor_id,
    v_clean_actor,
    'Reordered menu options',
    jsonb_strip_nulls(jsonb_build_object(
      'count', v_existing_count,
      'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
    ))
  );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'label', m.label,
      'description', m.description,
      'category', m.category,
      'childrenOnly', m.children_only,
      'active', m.active,
      'sortOrder', m.sort_order,
      'version', m.version,
      'archivedAt', m.archived_at,
      'createdAt', m.created_at,
      'updatedAt', m.updated_at
    )
    ORDER BY m.sort_order ASC, m.created_at ASC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.meal_options m
  WHERE m.wedding_id = p_wedding_id;

  RETURN v_rows;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Atomic Safe Delete / Reassign Meal Option RPC (`SECURITY DEFINER`, explicit
--    AAL2 + `website.edit` [+ `rsvps.manage` when reassigning/clearing selections])
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_meal_option_atomic(
  p_wedding_id uuid,
  p_meal_option_id uuid,
  p_reassign_mode text DEFAULT NULL, -- NULL | 'reassign' | 'clear'
  p_reassign_to_id uuid DEFAULT NULL,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_actor_id uuid := auth.uid();
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_opt public.meal_options%ROWTYPE;
  v_target public.meal_options%ROWTYPE;
  v_in_use integer := 0;
  v_adult_conflicts integer := 0;
  v_hh record;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'website.edit') THEN
    RAISE EXCEPTION 'Missing required permission: website.edit.' USING ERRCODE = '42501';
  END IF;

  IF p_reassign_mode IS NOT NULL AND p_reassign_mode NOT IN ('reassign', 'clear') THEN
    RAISE EXCEPTION 'Invalid reassignment mode.' USING ERRCODE = '23514';
  END IF;

  -- Lock target meal option row.
  SELECT * INTO v_opt
    FROM public.meal_options m
   WHERE m.wedding_id = p_wedding_id
     AND m.id = p_meal_option_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Menu option was not found in this wedding.' USING ERRCODE = 'P0002';
  END IF;

  -- Lock all meal_selections referencing this option to prevent concurrent RSVP races.
  PERFORM 1
    FROM public.meal_selections ms
   WHERE ms.wedding_id = p_wedding_id
     AND ms.meal_option_id = p_meal_option_id
   FOR UPDATE;

  SELECT COUNT(*)::integer
    INTO v_in_use
    FROM public.meal_selections ms
   WHERE ms.wedding_id = p_wedding_id
     AND ms.meal_option_id = p_meal_option_id;

  IF v_in_use > 0 AND p_reassign_mode IS NULL THEN
    RAISE EXCEPTION '% guest(s) have chosen "%". Deactivate it instead, or explicitly reassign or clear those selections before deleting.',
      v_in_use, v_opt.label
      USING ERRCODE = '40001';
  END IF;

  IF v_in_use > 0 THEN
    IF NOT app_security.has_permission(p_wedding_id, 'rsvps.manage') THEN
      RAISE EXCEPTION 'Missing required permission: rsvps.manage to modify existing guest meal selections.'
        USING ERRCODE = '42501';
    END IF;

    IF p_reassign_mode = 'reassign' THEN
      IF p_reassign_to_id IS NULL OR p_reassign_to_id = p_meal_option_id THEN
        RAISE EXCEPTION 'Choose a different active menu option to move guests to.' USING ERRCODE = '23514';
      END IF;

      SELECT * INTO v_target
        FROM public.meal_options m
       WHERE m.wedding_id = p_wedding_id
         AND m.id = p_reassign_to_id
       FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Replacement menu option does not exist in this wedding.' USING ERRCODE = '23514';
      END IF;

      IF NOT v_target.active THEN
        RAISE EXCEPTION 'Replacement menu option must be active.' USING ERRCODE = '23514';
      END IF;

      IF v_target.children_only THEN
        SELECT COUNT(*)::integer
          INTO v_adult_conflicts
          FROM public.meal_selections ms
          JOIN public.guests g
            ON g.wedding_id = ms.wedding_id
           AND g.id = ms.guest_id
         WHERE ms.wedding_id = p_wedding_id
           AND ms.meal_option_id = p_meal_option_id
           AND g.age_group <> 'child';

        IF v_adult_conflicts > 0 THEN
          RAISE EXCEPTION 'Cannot move % adult guest(s) to a children-only meal option.', v_adult_conflicts
            USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;

    -- Lock affected households & bump affected RSVP revisions, appending per-household audit logs.
    FOR v_hh IN
      SELECT DISTINCT r.household_id, r.invitation_id
        FROM public.meal_selections ms
        JOIN public.rsvps r
          ON r.wedding_id = ms.wedding_id
         AND r.id = ms.rsvp_id
       WHERE ms.wedding_id = p_wedding_id
         AND ms.meal_option_id = p_meal_option_id
       ORDER BY r.household_id ASC
    LOOP
      PERFORM 1
        FROM public.households h
       WHERE h.wedding_id = p_wedding_id
         AND h.id = v_hh.household_id
       FOR UPDATE;

      UPDATE public.rsvps r
         SET revision = r.revision + 1,
             updated_at = v_now,
             updated_by_actor = 'team',
             updated_by_user_id = v_actor_id
       WHERE r.wedding_id = p_wedding_id
         AND r.id IN (
           SELECT ms.rsvp_id
             FROM public.meal_selections ms
            WHERE ms.wedding_id = p_wedding_id
              AND ms.meal_option_id = p_meal_option_id
         )
         AND r.household_id = v_hh.household_id;

      INSERT INTO public.audit_logs (
        wedding_id,
        event_type,
        actor_kind,
        actor_id,
        actor_name,
        household_id,
        invitation_id,
        summary,
        metadata
      )
      VALUES (
        p_wedding_id,
        'rsvp.admin_updated',
        'user',
        v_actor_id,
        v_clean_actor,
        v_hh.household_id,
        v_hh.invitation_id,
        CASE
          WHEN p_reassign_mode = 'reassign'
            THEN format('Meal moved from "%s" to "%s" (menu option deleted)', v_opt.label, v_target.label)
          ELSE format('Meal "%s" cleared (menu option deleted)', v_opt.label)
        END,
        jsonb_strip_nulls(jsonb_build_object(
          'source', 'admin',
          'deletedMealOptionId', v_opt.id,
          'reassignedMealOptionId', CASE WHEN p_reassign_mode = 'reassign' THEN v_target.id ELSE NULL END,
          'mode', p_reassign_mode,
          'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
        ))
      );
    END LOOP;

    IF p_reassign_mode = 'reassign' THEN
      UPDATE public.meal_selections
         SET meal_option_id = v_target.id,
             updated_at = v_now
       WHERE wedding_id = p_wedding_id
         AND meal_option_id = p_meal_option_id;
    ELSE
      DELETE FROM public.meal_selections
       WHERE wedding_id = p_wedding_id
         AND meal_option_id = p_meal_option_id;
    END IF;
  END IF;

  DELETE FROM public.meal_options
   WHERE wedding_id = p_wedding_id
     AND id = p_meal_option_id;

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
    'meal.deleted',
    'user',
    v_actor_id,
    v_clean_actor,
    CASE
      WHEN v_in_use = 0 THEN format('Deleted menu option "%s"', v_opt.label)
      WHEN p_reassign_mode = 'reassign' THEN format('Deleted menu option "%s" and moved %s selection(s) to "%s"', v_opt.label, v_in_use, v_target.label)
      ELSE format('Deleted menu option "%s" and cleared %s selection(s)', v_opt.label, v_in_use)
    END,
    jsonb_strip_nulls(jsonb_build_object(
      'deletedMealOptionId', v_opt.id,
      'affectedSelections', v_in_use,
      'mode', COALESCE(p_reassign_mode, 'unused'),
      'reassignedMealOptionId', CASE WHEN p_reassign_mode = 'reassign' THEN v_target.id ELSE NULL END,
      'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
    ))
  );

  RETURN jsonb_build_object(
    'deletedId', v_opt.id,
    'affectedSelections', v_in_use,
    'mode', COALESCE(p_reassign_mode, 'unused')
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Strict Function Execution Grants (Least Privilege & Role Separation)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_security.maintain_meal_option_lifecycle()
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

REVOKE ALL ON FUNCTION public.create_meal_option_atomic(uuid, text, text, text, boolean, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.create_meal_option_atomic(uuid, text, text, text, boolean, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_meal_option_atomic(uuid, uuid, text, text, text, boolean, boolean, integer, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.update_meal_option_atomic(uuid, uuid, text, text, text, boolean, boolean, integer, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reorder_meal_options_atomic(uuid, uuid[], text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.reorder_meal_options_atomic(uuid, uuid[], text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.delete_meal_option_atomic(uuid, uuid, text, uuid, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.delete_meal_option_atomic(uuid, uuid, text, uuid, text, text)
  TO authenticated, service_role;
