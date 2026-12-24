-- =============================================================================
-- Migration 011: Phase 6B — Real Interactive Seating Management, Table
--                Configuration, Capacity Enforcement & Atomic Assignments
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Reuses existing Phase 2B tables (`public.seating_tables`,
--      `public.seating_assignments`, `public.guests`, `public.rsvps`,
--      `public.events`, `public.audit_logs`) without adding extra public
--      tables or weakening existing RLS policies.
--   2. Adds additive lifecycle, event-scope, ordering & optimistic-concurrency
--      columns on `public.seating_tables` (`event_id`, `sort_order`, `version`,
--      `archived_at`) and converts table-name uniqueness to active-only so
--      deleted (archived) table names can be reused safely.
--   3. Upgrades `app_security.enforce_seating_assignment_integrity()` to lock
--      the destination table row (`FOR UPDATE`), enforce confirmed attendance
--      for the table's event scope (blocking pending, declined, archived, and
--      ceremony-only guests), enforce authoritative table capacity (`40001`),
--      and enforce unique optional `seat_number` bounds.
--   4. Upgrades `app_security.cleanup_declined_rsvp()` and
--      `app_security.cleanup_archived_guest()` (`SECURITY DEFINER`, pinned
--      `search_path = ''`) to record append-only `seating.auto_unassigned`
--      audit history before releasing active seats when attendance changes to
--      non-attending, a guest is archived, or a plus-one is removed.
--   5. Provides five `SECURITY INVOKER` atomic RPCs (executing strictly under
--      caller AAL2 JWT + RLS + `seating.manage` permission):
--        - `public.create_seating_table_atomic`
--        - `public.update_seating_table_atomic`
--        - `public.delete_seating_table_atomic`
--        - `public.assign_guest_seat_atomic` (assign / atomic transfer / unassign)
--        - `public.bulk_assign_seating_atomic` (atomic multi-guest/household)
--      Deterministic `ORDER BY id ASC FOR UPDATE` locking prevents deadlocks
--      under concurrent cross-table transfers and final-seat contention.
--   6. Audit logs record strictly non-sensitive change metadata — NEVER
--      copying dietary/allergy notes, credentials, or invitation tokens.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Additive event-scope, ordering, version & archival columns on seating_tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.seating_tables
  ADD COLUMN IF NOT EXISTS event_id uuid,
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'seating_tables_wedding_event_fkey'
       AND conrelid = 'public.seating_tables'::regclass
  ) THEN
    ALTER TABLE public.seating_tables
      ADD CONSTRAINT seating_tables_wedding_event_fkey
      FOREIGN KEY (wedding_id, event_id)
      REFERENCES public.events(wedding_id, id)
      ON DELETE RESTRICT;
  END IF;
END;
$$;

-- Backfill existing tables to their wedding's reception event (if present) and
-- assign deterministic initial sort_order values.
WITH reception_events AS (
  SELECT DISTINCT ON (wedding_id)
         wedding_id,
         id AS reception_event_id
    FROM public.events
   WHERE kind = 'reception'
   ORDER BY wedding_id, sort_order ASC, starts_at ASC, id ASC
),
ordered_tables AS (
  SELECT st.id,
         st.wedding_id,
         re.reception_event_id,
         (ROW_NUMBER() OVER (PARTITION BY st.wedding_id ORDER BY st.created_at ASC, st.id ASC) - 1)::integer AS seq_order
    FROM public.seating_tables st
    LEFT JOIN reception_events re
      ON re.wedding_id = st.wedding_id
)
UPDATE public.seating_tables st
   SET event_id = COALESCE(st.event_id, ot.reception_event_id),
       sort_order = CASE WHEN st.sort_order = 0 THEN ot.seq_order ELSE st.sort_order END
  FROM ordered_tables ot
 WHERE st.id = ot.id;

-- Replace table-name uniqueness index with active-only partial unique index so
-- soft-archived tables preserve historical identity without blocking reuse.
DROP INDEX IF EXISTS public.seating_tables_wedding_name_uidx;
CREATE UNIQUE INDEX seating_tables_wedding_name_uidx
  ON public.seating_tables (wedding_id, lower(btrim(name)))
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS seating_tables_wedding_active_sort_idx
  ON public.seating_tables (wedding_id, sort_order, created_at)
  WHERE archived_at IS NULL;

-- Prevent duplicate seat numbers within the same table when seat_number is used.
CREATE UNIQUE INDEX IF NOT EXISTS seating_assignments_wedding_table_seat_uidx
  ON public.seating_assignments (wedding_id, table_id, seat_number)
  WHERE seat_number IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Table lifecycle triggers (default reception event, capacity protection,
--    archival guard & optimistic version bump)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.default_seating_table_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.event_id IS NULL THEN
    SELECT e.id
      INTO NEW.event_id
      FROM public.events e
     WHERE e.wedding_id = NEW.wedding_id
       AND e.kind = 'reception'
     ORDER BY e.sort_order ASC, e.starts_at ASC, e.id ASC
     LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_seating_tables_default_event ON public.seating_tables;
CREATE TRIGGER trg_seating_tables_default_event
  BEFORE INSERT ON public.seating_tables
  FOR EACH ROW
  EXECUTE FUNCTION app_security.default_seating_table_event();

CREATE OR REPLACE FUNCTION app_security.maintain_seating_table_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_occupied integer;
  v_max_seat integer;
BEGIN
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    SELECT COUNT(*)::integer
      INTO v_occupied
      FROM public.seating_assignments sa
     WHERE sa.wedding_id = NEW.wedding_id
       AND sa.table_id = NEW.id;

    IF v_occupied > 0 THEN
      RAISE EXCEPTION 'Cannot archive a seating table while % guest(s) remain actively seated.', v_occupied
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.archived_at IS NULL AND NEW.capacity < OLD.capacity THEN
    SELECT COUNT(*)::integer, MAX(sa.seat_number)
      INTO v_occupied, v_max_seat
      FROM public.seating_assignments sa
     WHERE sa.wedding_id = NEW.wedding_id
       AND sa.table_id = NEW.id;

    IF v_occupied > NEW.capacity THEN
      RAISE EXCEPTION 'Cannot reduce table capacity to % while % guest(s) are currently seated.',
        NEW.capacity, v_occupied
        USING ERRCODE = '23514';
    END IF;

    IF v_max_seat IS NOT NULL AND v_max_seat > NEW.capacity THEN
      RAISE EXCEPTION 'Cannot reduce table capacity below assigned seat number %.', v_max_seat
        USING ERRCODE = '23514';
    END IF;
  END IF;

  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_seating_tables_lifecycle ON public.seating_tables;
CREATE TRIGGER trg_seating_tables_lifecycle
  BEFORE UPDATE ON public.seating_tables
  FOR EACH ROW
  EXECUTE FUNCTION app_security.maintain_seating_table_lifecycle();

-- -----------------------------------------------------------------------------
-- 3. Authoritative seating assignment integrity & concurrency-safe capacity trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_seating_assignment_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_table record;
  v_guest record;
  v_has_eligible_rsvp boolean;
  v_has_reception_event boolean;
  v_current_occupancy integer;
BEGIN
  -- Lock target table row to serialize concurrent seat assignments and prevent overbooking.
  SELECT id, wedding_id, event_id, capacity, archived_at
    INTO v_table
    FROM public.seating_tables
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.table_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seating table does not exist in this wedding'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_table.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot assign a guest to an archived or removed seating table'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT id, archived_at
    INTO v_guest
    FROM public.guests
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.guest_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest does not exist in this wedding'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_guest.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Archived guests cannot be assigned to a seating table'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Strictly require confirmed attending status for the table's event scope.
  IF v_table.event_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.rsvps r
       WHERE r.wedding_id = NEW.wedding_id
         AND r.guest_id = NEW.guest_id
         AND r.event_id = v_table.event_id
         AND r.status = 'attending'
    )
    INTO v_has_eligible_rsvp;
  ELSE
    SELECT EXISTS (
      SELECT 1
        FROM public.events e
       WHERE e.wedding_id = NEW.wedding_id
         AND e.kind = 'reception'
    )
    INTO v_has_reception_event;

    IF v_has_reception_event THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.rsvps r
          JOIN public.events e
            ON e.wedding_id = r.wedding_id
           AND e.id = r.event_id
         WHERE r.wedding_id = NEW.wedding_id
           AND r.guest_id = NEW.guest_id
           AND e.kind = 'reception'
           AND r.status = 'attending'
      )
      INTO v_has_eligible_rsvp;
    ELSE
      SELECT EXISTS (
        SELECT 1
          FROM public.rsvps r
         WHERE r.wedding_id = NEW.wedding_id
           AND r.guest_id = NEW.guest_id
           AND r.status = 'attending'
      )
      INTO v_has_eligible_rsvp;
    END IF;
  END IF;

  IF NOT COALESCE(v_has_eligible_rsvp, false) THEN
    RAISE EXCEPTION 'Only confirmed attending guests eligible for this event may be seated at this table'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Enforce authoritative capacity under the table FOR UPDATE lock.
  SELECT COUNT(*)::integer
    INTO v_current_occupancy
    FROM public.seating_assignments sa
   WHERE sa.wedding_id = NEW.wedding_id
     AND sa.table_id = NEW.table_id
     AND (TG_OP = 'INSERT' OR sa.id <> OLD.id);

  IF v_current_occupancy >= v_table.capacity THEN
    RAISE EXCEPTION 'Table is at full capacity (% / %).', v_current_occupancy, v_table.capacity
      USING ERRCODE = '40001';
  END IF;

  IF NEW.seat_number IS NOT NULL AND NEW.seat_number > v_table.capacity THEN
    RAISE EXCEPTION 'Seat number (%) exceeds table capacity (%)', NEW.seat_number, v_table.capacity
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Automatic attendance & archive seating cleanup with append-only audit trail
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.cleanup_declined_rsvp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_has_other_reception_attending boolean;
  v_guest record;
  v_seat record;
BEGIN
  IF NEW.status <> 'attending' THEN
    IF NEW.status = 'declined' THEN
      DELETE FROM public.meal_selections
       WHERE wedding_id = NEW.wedding_id
         AND rsvp_id = NEW.id;
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.rsvps r
        LEFT JOIN public.events e
          ON e.wedding_id = r.wedding_id
         AND e.id = r.event_id
       WHERE r.wedding_id = NEW.wedding_id
         AND r.guest_id = NEW.guest_id
         AND r.status = 'attending'
         AND (e.kind = 'reception' OR e.id IS NULL)
    )
    INTO v_has_other_reception_attending;

    SELECT id, household_id, first_name, last_name
      INTO v_guest
      FROM public.guests
     WHERE wedding_id = NEW.wedding_id
       AND id = NEW.guest_id;

    FOR v_seat IN
      SELECT sa.id, sa.table_id, st.name AS table_name, st.event_id
        FROM public.seating_assignments sa
        JOIN public.seating_tables st
          ON st.wedding_id = sa.wedding_id
         AND st.id = sa.table_id
       WHERE sa.wedding_id = NEW.wedding_id
         AND sa.guest_id = NEW.guest_id
         AND (
           st.event_id = NEW.event_id
           OR (st.event_id IS NULL AND NOT COALESCE(v_has_other_reception_attending, false))
         )
    LOOP
      INSERT INTO public.audit_logs (
        wedding_id,
        event_type,
        actor_kind,
        actor_id,
        actor_name,
        household_id,
        summary,
        metadata
      )
      VALUES (
        NEW.wedding_id,
        'seating.auto_unassigned',
        'system',
        NULL,
        'System',
        v_guest.household_id,
        'Automatically unassigned ' || btrim(v_guest.first_name || ' ' || v_guest.last_name)
          || ' from "' || v_seat.table_name || '" after RSVP changed to ' || NEW.status,
        jsonb_build_object(
          'guestId', NEW.guest_id,
          'previousTableId', v_seat.table_id,
          'eventId', NEW.event_id,
          'reason', 'rsvp_status_changed',
          'newStatus', NEW.status
        )
      );

      DELETE FROM public.seating_assignments
       WHERE wedding_id = NEW.wedding_id
         AND id = v_seat.id;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION app_security.cleanup_archived_guest()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_seat record;
  v_reason text;
BEGIN
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    v_reason := CASE WHEN NEW.plus_one_of IS NOT NULL THEN 'plus_one_removed' ELSE 'guest_archived' END;

    FOR v_seat IN
      SELECT sa.id, sa.table_id, st.name AS table_name
        FROM public.seating_assignments sa
        JOIN public.seating_tables st
          ON st.wedding_id = sa.wedding_id
         AND st.id = sa.table_id
       WHERE sa.wedding_id = NEW.wedding_id
         AND sa.guest_id = NEW.id
    LOOP
      INSERT INTO public.audit_logs (
        wedding_id,
        event_type,
        actor_kind,
        actor_id,
        actor_name,
        household_id,
        summary,
        metadata
      )
      VALUES (
        NEW.wedding_id,
        'seating.auto_unassigned',
        'system',
        NULL,
        'System',
        NEW.household_id,
        'Automatically unassigned ' || btrim(NEW.first_name || ' ' || NEW.last_name)
          || ' from "' || v_seat.table_name || '" (' || replace(v_reason, '_', ' ') || ')',
        jsonb_build_object(
          'guestId', NEW.id,
          'previousTableId', v_seat.table_id,
          'reason', v_reason
        )
      );

      DELETE FROM public.seating_assignments
       WHERE wedding_id = NEW.wedding_id
         AND id = v_seat.id;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Atomic Create Seating Table RPC (`SECURITY INVOKER` — executes under RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_seating_table_atomic(
  p_wedding_id uuid,
  p_name text,
  p_capacity integer,
  p_shape text DEFAULT 'round',
  p_notes text DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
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
  v_clean_name text := btrim(COALESCE(p_name, ''));
  v_clean_notes text := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_event_id uuid := p_event_id;
  v_active_count integer;
  v_next_sort integer;
  v_table public.seating_tables%ROWTYPE;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'seating.manage') THEN
    RAISE EXCEPTION 'Missing required permission: seating.manage.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_name = '' OR char_length(v_clean_name) > 40 THEN
    RAISE EXCEPTION 'Table name must be 1–40 characters.' USING ERRCODE = '23514';
  END IF;

  IF p_capacity IS NULL OR p_capacity < 1 OR p_capacity > 30 THEN
    RAISE EXCEPTION 'Table capacity must be between 1 and 30.' USING ERRCODE = '23514';
  END IF;

  IF p_shape NOT IN ('round', 'long') THEN
    RAISE EXCEPTION 'Table shape must be round or long.' USING ERRCODE = '23514';
  END IF;

  IF v_clean_notes IS NOT NULL AND char_length(v_clean_notes) > 300 THEN
    RAISE EXCEPTION 'Table notes must be 300 characters or fewer.' USING ERRCODE = '23514';
  END IF;

  IF v_event_id IS NOT NULL THEN
    PERFORM 1
      FROM public.events e
     WHERE e.wedding_id = p_wedding_id
       AND e.id = v_event_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Specified event does not belong to this wedding.' USING ERRCODE = '23503';
    END IF;
  ELSE
    SELECT e.id
      INTO v_event_id
      FROM public.events e
     WHERE e.wedding_id = p_wedding_id
       AND e.kind = 'reception'
     ORDER BY e.sort_order ASC, e.starts_at ASC, e.id ASC
     LIMIT 1;
  END IF;

  -- Serialize active table creation per wedding and enforce documented ceiling (100 active tables).
  PERFORM 1
     FROM public.seating_tables st
    WHERE st.wedding_id = p_wedding_id
      AND st.archived_at IS NULL
    ORDER BY st.id ASC
    FOR UPDATE;

  SELECT COUNT(*)::integer, COALESCE(MAX(st.sort_order), -1) + 1
    INTO v_active_count, v_next_sort
    FROM public.seating_tables st
   WHERE st.wedding_id = p_wedding_id
     AND st.archived_at IS NULL;

  IF v_active_count >= 100 THEN
    RAISE EXCEPTION 'Maximum of 100 active seating tables per wedding reached.' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.seating_tables (
    wedding_id,
    event_id,
    name,
    capacity,
    shape,
    notes,
    sort_order
  )
  VALUES (
    p_wedding_id,
    v_event_id,
    v_clean_name,
    p_capacity,
    p_shape,
    v_clean_notes,
    v_next_sort
  )
  RETURNING * INTO v_table;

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
    'seating.table_created',
    'user',
    v_actor_id,
    v_clean_actor,
    'Created seating table "' || v_table.name || '" (capacity ' || v_table.capacity || ')',
    jsonb_build_object(
      'tableId', v_table.id,
      'capacity', v_table.capacity,
      'shape', v_table.shape,
      'eventId', v_table.event_id,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'id', v_table.id,
    'name', v_table.name,
    'capacity', v_table.capacity,
    'shape', v_table.shape,
    'notes', v_table.notes,
    'eventId', v_table.event_id,
    'sortOrder', v_table.sort_order,
    'version', v_table.version,
    'createdAt', v_table.created_at,
    'updatedAt', v_table.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Atomic Update Seating Table RPC (`SECURITY INVOKER` — executes under RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_seating_table_atomic(
  p_wedding_id uuid,
  p_table_id uuid,
  p_name text DEFAULT NULL,
  p_capacity integer DEFAULT NULL,
  p_shape text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_clear_notes boolean DEFAULT false,
  p_sort_order integer DEFAULT NULL,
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
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_existing public.seating_tables%ROWTYPE;
  v_updated public.seating_tables%ROWTYPE;
  v_next_name text;
  v_next_capacity integer;
  v_next_shape text;
  v_next_notes text;
  v_next_sort integer;
  v_occupied integer;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'seating.manage') THEN
    RAISE EXCEPTION 'Missing required permission: seating.manage.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.seating_tables st
   WHERE st.wedding_id = p_wedding_id
     AND st.id = p_table_id
     AND st.archived_at IS NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seating table not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
    RAISE EXCEPTION 'This table was modified by another team member. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  v_next_name := CASE WHEN p_name IS NULL THEN v_existing.name ELSE btrim(p_name) END;
  v_next_capacity := COALESCE(p_capacity, v_existing.capacity);
  v_next_shape := COALESCE(p_shape, v_existing.shape);
  v_next_notes := CASE
    WHEN COALESCE(p_clear_notes, false) THEN NULL
    WHEN p_notes IS NOT NULL THEN NULLIF(btrim(p_notes), '')
    ELSE v_existing.notes
  END;
  v_next_sort := COALESCE(p_sort_order, v_existing.sort_order);

  IF v_next_name = '' OR char_length(v_next_name) > 40 THEN
    RAISE EXCEPTION 'Table name must be 1–40 characters.' USING ERRCODE = '23514';
  END IF;

  IF v_next_capacity < 1 OR v_next_capacity > 30 THEN
    RAISE EXCEPTION 'Table capacity must be between 1 and 30.' USING ERRCODE = '23514';
  END IF;

  IF v_next_shape NOT IN ('round', 'long') THEN
    RAISE EXCEPTION 'Table shape must be round or long.' USING ERRCODE = '23514';
  END IF;

  IF v_next_notes IS NOT NULL AND char_length(v_next_notes) > 300 THEN
    RAISE EXCEPTION 'Table notes must be 300 characters or fewer.' USING ERRCODE = '23514';
  END IF;

  IF v_next_sort < 0 THEN
    RAISE EXCEPTION 'Table sort order must be non-negative.' USING ERRCODE = '23514';
  END IF;

  IF v_next_capacity < v_existing.capacity THEN
    SELECT COUNT(*)::integer
      INTO v_occupied
      FROM public.seating_assignments sa
     WHERE sa.wedding_id = p_wedding_id
       AND sa.table_id = p_table_id;

    IF v_occupied > v_next_capacity THEN
      RAISE EXCEPTION 'Cannot reduce capacity to % while % guest(s) are seated at "%". Move guests first.',
        v_next_capacity, v_occupied, v_existing.name
        USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.seating_tables
     SET name = v_next_name,
         capacity = v_next_capacity,
         shape = v_next_shape,
         notes = v_next_notes,
         sort_order = v_next_sort
   WHERE wedding_id = p_wedding_id
     AND id = p_table_id
   RETURNING * INTO v_updated;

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
    'seating.table_updated',
    'user',
    v_actor_id,
    v_clean_actor,
    'Updated seating table "' || v_updated.name || '" (capacity ' || v_updated.capacity || ')',
    jsonb_build_object(
      'tableId', v_updated.id,
      'previousCapacity', v_existing.capacity,
      'newCapacity', v_updated.capacity,
      'shape', v_updated.shape,
      'version', v_updated.version,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'name', v_updated.name,
    'capacity', v_updated.capacity,
    'shape', v_updated.shape,
    'notes', v_updated.notes,
    'eventId', v_updated.event_id,
    'sortOrder', v_updated.sort_order,
    'version', v_updated.version,
    'createdAt', v_updated.created_at,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Atomic Delete (Soft-Archive) Seating Table RPC (`SECURITY INVOKER`)
--    Unassigns seated guests cleanly without deleting guests, RSVPs, or meals.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_seating_table_atomic(
  p_wedding_id uuid,
  p_table_id uuid,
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
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_table public.seating_tables%ROWTYPE;
  v_unassigned_ids uuid[];
  v_unassigned_count integer;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'seating.manage') THEN
    RAISE EXCEPTION 'Missing required permission: seating.manage.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_table
    FROM public.seating_tables st
   WHERE st.wedding_id = p_wedding_id
     AND st.id = p_table_id
     AND st.archived_at IS NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seating table not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_table.version <> p_expected_version THEN
    RAISE EXCEPTION 'This table was modified by another team member. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  SELECT COALESCE(array_agg(sa.guest_id ORDER BY sa.guest_id ASC), ARRAY[]::uuid[])
    INTO v_unassigned_ids
    FROM public.seating_assignments sa
   WHERE sa.wedding_id = p_wedding_id
     AND sa.table_id = p_table_id;

  v_unassigned_count := COALESCE(array_length(v_unassigned_ids, 1), 0);

  IF v_unassigned_count > 0 THEN
    DELETE FROM public.seating_assignments
     WHERE wedding_id = p_wedding_id
       AND table_id = p_table_id;
  END IF;

  -- Soft-archive table record so historical references in audit_logs remain traceable
  -- while active queries and name uniqueness treat the table as removed.
  UPDATE public.seating_tables
     SET archived_at = now()
   WHERE wedding_id = p_wedding_id
     AND id = p_table_id;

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
    'seating.table_deleted',
    'user',
    v_actor_id,
    v_clean_actor,
    'Removed seating table "' || v_table.name || '" (' || v_unassigned_count || ' guest(s) returned to unassigned)',
    jsonb_build_object(
      'tableId', v_table.id,
      'tableName', v_table.name,
      'unassignedCount', v_unassigned_count,
      'unassignedGuestIds', to_jsonb(v_unassigned_ids),
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'tableId', v_table.id,
    'tableName', v_table.name,
    'unassignedCount', v_unassigned_count,
    'unassignedGuestIds', to_jsonb(v_unassigned_ids)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Atomic Assign / Transfer / Unassign Guest RPC (`SECURITY INVOKER`)
--    Uses deterministic table lock ordering to prevent transfer deadlocks.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_guest_seat_atomic(
  p_wedding_id uuid,
  p_guest_id uuid,
  p_table_id uuid DEFAULT NULL,
  p_seat_number integer DEFAULT NULL,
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
  v_guest record;
  v_existing public.seating_assignments%ROWTYPE;
  v_has_existing boolean := false;
  v_prev_table_name text;
  v_target_table public.seating_tables%ROWTYPE;
  v_lock_ids uuid[];
  v_action text;
  v_guest_full_name text;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'seating.manage') THEN
    RAISE EXCEPTION 'Missing required permission: seating.manage.' USING ERRCODE = '42501';
  END IF;

  -- Serialize concurrent assignments for the same guest via a transaction-scoped
  -- advisory lock (avoids requiring `guests.manage` UPDATE RLS for coordinators).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_wedding_id::text || ':guest:' || p_guest_id::text, 0));

  SELECT id, household_id, first_name, last_name, archived_at
    INTO v_guest
    FROM public.guests g
   WHERE g.wedding_id = p_wedding_id
     AND g.id = p_guest_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest not found in this wedding.' USING ERRCODE = 'P0002';
  END IF;

  v_guest_full_name := btrim(v_guest.first_name || ' ' || v_guest.last_name);

  SELECT *
    INTO v_existing
    FROM public.seating_assignments sa
   WHERE sa.wedding_id = p_wedding_id
     AND sa.guest_id = p_guest_id
   FOR UPDATE;

  v_has_existing := FOUND;

  -- Case A: Unassign guest (`p_table_id IS NULL`)
  IF p_table_id IS NULL THEN
    IF NOT v_has_existing THEN
      RETURN jsonb_build_object(
        'action', 'noop',
        'guestId', p_guest_id,
        'previousTableId', NULL,
        'tableId', NULL,
        'seatNumber', NULL
      );
    END IF;

    SELECT st.name
      INTO v_prev_table_name
      FROM public.seating_tables st
     WHERE st.wedding_id = p_wedding_id
       AND st.id = v_existing.table_id
     FOR UPDATE;

    DELETE FROM public.seating_assignments
     WHERE wedding_id = p_wedding_id
       AND id = v_existing.id;

    INSERT INTO public.audit_logs (
      wedding_id,
      event_type,
      actor_kind,
      actor_id,
      actor_name,
      household_id,
      summary,
      metadata
    )
    VALUES (
      p_wedding_id,
      'seating.unassigned',
      'user',
      v_actor_id,
      v_clean_actor,
      v_guest.household_id,
      'Unassigned ' || v_guest_full_name || ' from "' || COALESCE(v_prev_table_name, 'table') || '"',
      jsonb_build_object(
        'guestId', p_guest_id,
        'previousTableId', v_existing.table_id,
        'newTableId', NULL,
        'requestId', p_request_id
      )
    );

    RETURN jsonb_build_object(
      'action', 'unassigned',
      'guestId', p_guest_id,
      'previousTableId', v_existing.table_id,
      'tableId', NULL,
      'seatNumber', NULL
    );
  END IF;

  -- Case B: Assign or atomic transfer (`p_table_id IS NOT NULL`)
  IF v_guest.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Archived guests cannot be assigned to a seating table.' USING ERRCODE = '23514';
  END IF;

  -- Lock all involved tables in deterministic UUID order to prevent transfer deadlocks.
  IF v_has_existing AND v_existing.table_id <> p_table_id THEN
    v_lock_ids := ARRAY[v_existing.table_id, p_table_id];
  ELSE
    v_lock_ids := ARRAY[p_table_id];
  END IF;

  PERFORM st.id
     FROM public.seating_tables st
    WHERE st.wedding_id = p_wedding_id
      AND st.id = ANY(v_lock_ids)
    ORDER BY st.id ASC
    FOR UPDATE;

  SELECT *
    INTO v_target_table
    FROM public.seating_tables st
   WHERE st.wedding_id = p_wedding_id
     AND st.id = p_table_id
     AND st.archived_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Destination seating table not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_has_existing THEN
    SELECT st.name
      INTO v_prev_table_name
      FROM public.seating_tables st
     WHERE st.wedding_id = p_wedding_id
       AND st.id = v_existing.table_id;

    -- Idempotent no-op if already seated at the exact same table and seat number.
    IF v_existing.table_id = p_table_id
       AND v_existing.seat_number IS NOT DISTINCT FROM p_seat_number THEN
      RETURN jsonb_build_object(
        'action', 'noop',
        'guestId', p_guest_id,
        'previousTableId', v_existing.table_id,
        'tableId', p_table_id,
        'seatNumber', p_seat_number
      );
    END IF;

    -- Atomic transfer (single UPDATE; trigger checks eligibility & capacity under lock;
    -- if full or ineligible, full rollback preserves the original assignment).
    UPDATE public.seating_assignments
       SET table_id = p_table_id,
           seat_number = p_seat_number,
           assigned_at = now(),
           assigned_by = v_actor_id
     WHERE wedding_id = p_wedding_id
       AND id = v_existing.id;

    v_action := CASE WHEN v_existing.table_id <> p_table_id THEN 'transferred' ELSE 'assigned' END;

    INSERT INTO public.audit_logs (
      wedding_id,
      event_type,
      actor_kind,
      actor_id,
      actor_name,
      household_id,
      summary,
      metadata
    )
    VALUES (
      p_wedding_id,
      CASE WHEN v_action = 'transferred' THEN 'seating.transferred' ELSE 'seating.assigned' END,
      'user',
      v_actor_id,
      v_clean_actor,
      v_guest.household_id,
      CASE
        WHEN v_action = 'transferred' THEN
          'Moved ' || v_guest_full_name || ' from "' || COALESCE(v_prev_table_name, 'table') || '" to "' || v_target_table.name || '"'
        ELSE
          'Updated seat for ' || v_guest_full_name || ' at "' || v_target_table.name || '"'
      END,
      jsonb_build_object(
        'guestId', p_guest_id,
        'previousTableId', v_existing.table_id,
        'newTableId', p_table_id,
        'seatNumber', p_seat_number,
        'requestId', p_request_id
      )
    );

    RETURN jsonb_build_object(
      'action', v_action,
      'guestId', p_guest_id,
      'previousTableId', v_existing.table_id,
      'tableId', p_table_id,
      'seatNumber', p_seat_number
    );
  END IF;

  -- Fresh assignment from unassigned list (trigger enforces eligibility & capacity under lock).
  INSERT INTO public.seating_assignments (
    wedding_id,
    table_id,
    guest_id,
    seat_number,
    assigned_by
  )
  VALUES (
    p_wedding_id,
    p_table_id,
    p_guest_id,
    p_seat_number,
    v_actor_id
  );

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    household_id,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'seating.assigned',
    'user',
    v_actor_id,
    v_clean_actor,
    v_guest.household_id,
    'Seated ' || v_guest_full_name || ' at "' || v_target_table.name || '"',
    jsonb_build_object(
      'guestId', p_guest_id,
      'previousTableId', NULL,
      'newTableId', p_table_id,
      'seatNumber', p_seat_number,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'action', 'assigned',
    'guestId', p_guest_id,
    'previousTableId', NULL,
    'tableId', p_table_id,
    'seatNumber', p_seat_number
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. Atomic Bulk Household / Multi-Guest Seating Assignment RPC (`SECURITY INVOKER`)
--    All-or-nothing: validates every guest independently and net table capacity.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bulk_assign_seating_atomic(
  p_wedding_id uuid,
  p_guest_ids uuid[],
  p_table_id uuid,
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
  v_dedup_ids uuid[];
  v_found_count integer;
  v_target_table public.seating_tables%ROWTYPE;
  v_current_at_target integer;
  v_already_at_target integer;
  v_net_needed integer;
  v_gid uuid;
  v_existing_id uuid;
  v_household_id uuid;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'seating.manage') THEN
    RAISE EXCEPTION 'Missing required permission: seating.manage.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT x ORDER BY x ASC), ARRAY[]::uuid[])
    INTO v_dedup_ids
    FROM unnest(COALESCE(p_guest_ids, ARRAY[]::uuid[])) AS x
   WHERE x IS NOT NULL;

  IF COALESCE(array_length(v_dedup_ids, 1), 0) < 1 OR array_length(v_dedup_ids, 1) > 30 THEN
    RAISE EXCEPTION 'Provide between 1 and 30 unique guests for bulk seating assignment.' USING ERRCODE = '23514';
  END IF;

  -- Serialize concurrent assignments for all target guests in deterministic UUID order
  -- without requiring `guests.manage` UPDATE RLS for coordinators.
  FOREACH v_gid IN ARRAY v_dedup_ids LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_wedding_id::text || ':guest:' || v_gid::text, 0));
  END LOOP;

  SELECT COUNT(*)::integer
    INTO v_found_count
    FROM public.guests g
   WHERE g.wedding_id = p_wedding_id
     AND g.id = ANY(v_dedup_ids);

  IF v_found_count <> array_length(v_dedup_ids, 1) THEN
    RAISE EXCEPTION 'One or more guests were not found in this wedding.' USING ERRCODE = 'P0002';
  END IF;

  -- Lock destination table and any source tables in deterministic UUID order.
  PERFORM st.id
     FROM public.seating_tables st
    WHERE st.wedding_id = p_wedding_id
      AND st.id IN (
        SELECT p_table_id
        UNION
        SELECT sa.table_id
          FROM public.seating_assignments sa
         WHERE sa.wedding_id = p_wedding_id
           AND sa.guest_id = ANY(v_dedup_ids)
      )
    ORDER BY st.id ASC
    FOR UPDATE;

  SELECT *
    INTO v_target_table
    FROM public.seating_tables st
   WHERE st.wedding_id = p_wedding_id
     AND st.id = p_table_id
     AND st.archived_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Destination seating table not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_current_at_target
    FROM public.seating_assignments sa
   WHERE sa.wedding_id = p_wedding_id
     AND sa.table_id = p_table_id;

  SELECT COUNT(*)::integer
    INTO v_already_at_target
    FROM public.seating_assignments sa
   WHERE sa.wedding_id = p_wedding_id
     AND sa.table_id = p_table_id
     AND sa.guest_id = ANY(v_dedup_ids);

  v_net_needed := array_length(v_dedup_ids, 1) - v_already_at_target;

  IF v_current_at_target + v_net_needed > v_target_table.capacity THEN
    RAISE EXCEPTION 'Not enough open seats at "%" (% open, % needed).',
      v_target_table.name,
      GREATEST(0, v_target_table.capacity - v_current_at_target),
      v_net_needed
      USING ERRCODE = '40001';
  END IF;

  -- Apply each assignment atomically; trigger validates every guest independently.
  FOREACH v_gid IN ARRAY v_dedup_ids LOOP
    SELECT sa.id
      INTO v_existing_id
      FROM public.seating_assignments sa
     WHERE sa.wedding_id = p_wedding_id
       AND sa.guest_id = v_gid;

    IF FOUND THEN
      UPDATE public.seating_assignments
         SET table_id = p_table_id,
             seat_number = NULL,
             assigned_at = now(),
             assigned_by = v_actor_id
       WHERE wedding_id = p_wedding_id
         AND id = v_existing_id;
    ELSE
      INSERT INTO public.seating_assignments (
        wedding_id,
        table_id,
        guest_id,
        seat_number,
        assigned_by
      )
      VALUES (
        p_wedding_id,
        p_table_id,
        v_gid,
        NULL,
        v_actor_id
      );
    END IF;
  END LOOP;

  -- Attach household_id if all assigned guests belong to a single household.
  SELECT CASE WHEN COUNT(DISTINCT g.household_id) = 1 THEN MIN(g.household_id::text)::uuid ELSE NULL END
    INTO v_household_id
    FROM public.guests g
   WHERE g.wedding_id = p_wedding_id
     AND g.id = ANY(v_dedup_ids);

  INSERT INTO public.audit_logs (
    wedding_id,
    event_type,
    actor_kind,
    actor_id,
    actor_name,
    household_id,
    summary,
    metadata
  )
  VALUES (
    p_wedding_id,
    'seating.bulk_assigned',
    'user',
    v_actor_id,
    v_clean_actor,
    v_household_id,
    'Seated ' || array_length(v_dedup_ids, 1) || ' guest(s) at "' || v_target_table.name || '"',
    jsonb_build_object(
      'tableId', p_table_id,
      'guestIds', to_jsonb(v_dedup_ids),
      'assignedCount', array_length(v_dedup_ids, 1),
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'tableId', p_table_id,
    'assignedCount', array_length(v_dedup_ids, 1),
    'guestIds', to_jsonb(v_dedup_ids)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 10. Strict function & role grants (ZERO anon / guest_access_manager access)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_seating_table_atomic(uuid, text, integer, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_seating_table_atomic(uuid, uuid, text, integer, text, text, boolean, integer, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_seating_table_atomic(uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assign_guest_seat_atomic(uuid, uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bulk_assign_seating_atomic(uuid, uuid[], uuid, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_seating_table_atomic(uuid, text, integer, text, text, uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_seating_table_atomic(uuid, uuid, text, integer, text, text, boolean, integer, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_seating_table_atomic(uuid, uuid, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assign_guest_seat_atomic(uuid, uuid, uuid, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bulk_assign_seating_atomic(uuid, uuid[], uuid, text, text) TO authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guest_access_manager') THEN
    REVOKE ALL ON TABLE public.seating_tables FROM guest_access_manager;
    REVOKE ALL ON TABLE public.seating_assignments FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.create_seating_table_atomic(uuid, text, integer, text, text, uuid, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.update_seating_table_atomic(uuid, uuid, text, integer, text, text, boolean, integer, integer, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.delete_seating_table_atomic(uuid, uuid, integer, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.assign_guest_seat_atomic(uuid, uuid, uuid, integer, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.bulk_assign_seating_atomic(uuid, uuid[], uuid, text, text) FROM guest_access_manager;
  END IF;
END;
$$;
