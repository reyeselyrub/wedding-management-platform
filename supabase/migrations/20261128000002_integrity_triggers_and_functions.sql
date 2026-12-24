-- =============================================================================
-- Migration 002: Integrity Triggers, Tenant Immutability & Domain Guardrails
-- =============================================================================
-- Enforces database-level invariants independent of frontend or API validation:
--   1. Automatic `updated_at` maintenance across mutable tables.
--   2. Immutable `wedding_id` on every tenant-scoped table (prevents cross-tenant moves).
--   3. Automatic `auth.users` -> `public.profiles` sync.
--   4. Team membership guardrails (last-owner protection, no self-elevation, owner-only
--      owner grants).
--   5. Sensitive `wedding_settings` protection (privacy, Reply-To, retention = owner only).
--   6. Household/guest/plus-one, RSVP, meal selection, and seating integrity rules.
--   7. Append-only immutability on `audit_logs`.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Automatic `updated_at` trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'weddings',
    'profiles',
    'wedding_members',
    'wedding_settings',
    'website_content',
    'events',
    'households',
    'guests',
    'invitations',
    'rsvps',
    'meal_options',
    'meal_selections',
    'seating_tables',
    'song_requests',
    'guest_messages',
    'email_templates'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_set_updated_at ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_set_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app_security.set_updated_at();',
      tbl,
      tbl
    );
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Prevent cross-tenant reassignment (`wedding_id` is immutable on UPDATE)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.prevent_wedding_id_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.wedding_id IS DISTINCT FROM OLD.wedding_id THEN
    RAISE EXCEPTION 'Cannot move record across weddings: wedding_id is immutable'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'wedding_members',
    'wedding_settings',
    'website_content',
    'events',
    'households',
    'guests',
    'invitations',
    'event_invitations',
    'rsvps',
    'meal_options',
    'meal_selections',
    'seating_tables',
    'seating_assignments',
    'song_requests',
    'guest_messages',
    'email_templates',
    'email_deliveries',
    'import_jobs',
    'audit_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_immutable_wedding_id ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_immutable_wedding_id BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app_security.prevent_wedding_id_change();',
      tbl,
      tbl
    );
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Sync `auth.users` into `public.profiles`
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.email IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data ->> 'full_name'), ''), ''),
    NEW.email
  )
  ON CONFLICT (id) DO UPDATE
  SET
    email = EXCLUDED.email,
    full_name = CASE
      WHEN public.profiles.full_name = '' AND EXCLUDED.full_name <> '' THEN EXCLUDED.full_name
      ELSE public.profiles.full_name
    END,
    updated_at = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auth_users_sync_profile ON auth.users;
CREATE TRIGGER trg_auth_users_sync_profile
  AFTER INSERT OR UPDATE OF email ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION app_security.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- 4. Wedding membership guardrails
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_wedding_member_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid;
  v_actor_role public.wedding_role;
  v_other_owners integer;
  v_target_wedding_id uuid;
BEGIN
  v_actor_id := auth.uid();
  v_target_wedding_id := COALESCE(NEW.wedding_id, OLD.wedding_id);

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot reassign membership to a different user_id'
      USING ERRCODE = '42501';
  END IF;

  -- Protect the last active owner on every wedding (applies to all callers).
  IF TG_OP = 'UPDATE'
     AND OLD.role = 'owner'
     AND OLD.status = 'active'
     AND OLD.revoked_at IS NULL
     AND (NEW.role <> 'owner' OR NEW.status <> 'active' OR NEW.revoked_at IS NOT NULL) THEN
    SELECT COUNT(*)
      INTO v_other_owners
      FROM public.wedding_members
     WHERE wedding_id = OLD.wedding_id
       AND id <> OLD.id
       AND role = 'owner'
       AND status = 'active'
       AND revoked_at IS NULL;

    IF v_other_owners = 0 THEN
      RAISE EXCEPTION 'Cannot demote or revoke the last active owner of a wedding'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'DELETE'
     AND OLD.role = 'owner'
     AND OLD.status = 'active'
     AND OLD.revoked_at IS NULL THEN
    SELECT COUNT(*)
      INTO v_other_owners
      FROM public.wedding_members
     WHERE wedding_id = OLD.wedding_id
       AND id <> OLD.id
       AND role = 'owner'
       AND status = 'active'
       AND revoked_at IS NULL;

    IF v_other_owners = 0 THEN
      RAISE EXCEPTION 'Cannot remove the last active owner of a wedding'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Application-session actor checks (skipped only for superuser/service_role migrations & provisioning).
  IF v_actor_id IS NOT NULL THEN
    SELECT role
      INTO v_actor_role
      FROM public.wedding_members
     WHERE wedding_id = v_target_wedding_id
       AND user_id = v_actor_id
       AND status = 'active'
       AND revoked_at IS NULL;

    IF TG_OP = 'INSERT' THEN
      IF NEW.user_id = v_actor_id THEN
        RAISE EXCEPTION 'Users cannot self-assign wedding membership'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.role = 'owner' AND v_actor_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Only an active wedding owner may grant the owner role'
          USING ERRCODE = '42501';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF OLD.user_id = v_actor_id
         AND (
           NEW.role IS DISTINCT FROM OLD.role
           OR NEW.status IS DISTINCT FROM OLD.status
           OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
         ) THEN
        RAISE EXCEPTION 'Users cannot modify their own role or membership status'
          USING ERRCODE = '42501';
      END IF;
      IF (NEW.role = 'owner' OR OLD.role = 'owner') AND v_actor_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Only an active wedding owner may grant or modify owner memberships'
          USING ERRCODE = '42501';
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      IF OLD.user_id = v_actor_id THEN
        RAISE EXCEPTION 'Users cannot delete their own membership'
          USING ERRCODE = '42501';
      END IF;
      IF OLD.role = 'owner' AND v_actor_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Only an active wedding owner may remove an owner membership'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_wedding_members_rules ON public.wedding_members;
CREATE TRIGGER trg_wedding_members_rules
  BEFORE INSERT OR UPDATE OR DELETE ON public.wedding_members
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_wedding_member_rules();

-- -----------------------------------------------------------------------------
-- 5. Sensitive wedding settings protection (`settings.manage` = owner only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_wedding_settings_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid;
  v_actor_role public.wedding_role;
BEGIN
  v_actor_id := auth.uid();

  IF v_actor_id IS NOT NULL THEN
    IF NEW.is_public IS DISTINCT FROM OLD.is_public
       OR NEW.reply_to_email IS DISTINCT FROM OLD.reply_to_email
       OR NEW.reply_to_verified_at IS DISTINCT FROM OLD.reply_to_verified_at
       OR NEW.retention_days_after_wedding IS DISTINCT FROM OLD.retention_days_after_wedding THEN
      SELECT role
        INTO v_actor_role
        FROM public.wedding_members
       WHERE wedding_id = NEW.wedding_id
         AND user_id = v_actor_id
         AND status = 'active'
         AND revoked_at IS NULL;

      IF v_actor_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Only a wedding owner may change privacy, Reply-To email, or retention settings'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_wedding_settings_rules ON public.wedding_settings;
CREATE TRIGGER trg_wedding_settings_rules
  BEFORE UPDATE ON public.wedding_settings
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_wedding_settings_rules();

-- -----------------------------------------------------------------------------
-- 6. Household & Guest plus-one + archive integrity
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_household_plus_one_toggle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_active_plus_ones integer;
BEGIN
  IF OLD.plus_one_allowed = true AND NEW.plus_one_allowed = false THEN
    SELECT COUNT(*)
      INTO v_active_plus_ones
      FROM public.guests
     WHERE wedding_id = NEW.wedding_id
       AND household_id = NEW.id
       AND plus_one_of IS NOT NULL
       AND archived_at IS NULL;

    IF v_active_plus_ones > 0 THEN
      RAISE EXCEPTION 'Cannot disable plus_one_allowed while an active plus-one guest exists in this household'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_households_plus_one_toggle ON public.households;
CREATE TRIGGER trg_households_plus_one_toggle
  BEFORE UPDATE OF plus_one_allowed ON public.households
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_household_plus_one_toggle();

CREATE OR REPLACE FUNCTION app_security.enforce_guest_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_host record;
  v_plus_one_allowed boolean;
BEGIN
  IF NEW.plus_one_of IS NOT NULL AND NEW.archived_at IS NULL THEN
    SELECT household_id, plus_one_of, archived_at
      INTO v_host
      FROM public.guests
     WHERE wedding_id = NEW.wedding_id
       AND id = NEW.plus_one_of;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Plus-one host guest does not exist in this wedding'
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_host.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot attach a plus-one to an archived host guest'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_host.plus_one_of IS NOT NULL THEN
      RAISE EXCEPTION 'A plus-one guest cannot host another plus-one'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_host.household_id <> NEW.household_id THEN
      RAISE EXCEPTION 'Plus-one guest must belong to the same household as the host guest'
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT plus_one_allowed
      INTO v_plus_one_allowed
      FROM public.households
     WHERE wedding_id = NEW.wedding_id
       AND id = NEW.household_id;

    IF COALESCE(v_plus_one_allowed, false) = false THEN
      RAISE EXCEPTION 'Household is not authorized for a plus-one guest'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guests_integrity ON public.guests;
CREATE TRIGGER trg_guests_integrity
  BEFORE INSERT OR UPDATE ON public.guests
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_guest_integrity();

CREATE OR REPLACE FUNCTION app_security.cleanup_archived_guest()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    DELETE FROM public.seating_assignments
     WHERE wedding_id = NEW.wedding_id
       AND guest_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guests_cleanup_archived ON public.guests;
CREATE TRIGGER trg_guests_cleanup_archived
  AFTER UPDATE OF archived_at ON public.guests
  FOR EACH ROW
  EXECUTE FUNCTION app_security.cleanup_archived_guest();

-- -----------------------------------------------------------------------------
-- 7. RSVP integrity & decline cleanup
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_rsvp_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_guest record;
  v_inv record;
BEGIN
  SELECT household_id, archived_at
    INTO v_guest
    FROM public.guests
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.guest_id;

  IF NOT FOUND OR v_guest.household_id <> NEW.household_id THEN
    RAISE EXCEPTION 'RSVP guest must belong to the specified household in the same wedding'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_guest.archived_at IS NOT NULL AND NEW.status = 'attending' THEN
    RAISE EXCEPTION 'An archived guest cannot be marked as attending'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT household_id, revoked_at, expires_at
    INTO v_inv
    FROM public.invitations
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.invitation_id;

  IF NOT FOUND OR v_inv.household_id <> NEW.household_id THEN
    RAISE EXCEPTION 'RSVP invitation must belong to the specified household in the same wedding'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.updated_by_actor = 'guest' THEN
    IF v_inv.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'Revoked invitation cannot be used to submit or update a guest RSVP'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_inv.expires_at <= now() THEN
      RAISE EXCEPTION 'Expired invitation cannot be used to submit or update a guest RSVP'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rsvps_integrity ON public.rsvps;
CREATE TRIGGER trg_rsvps_integrity
  BEFORE INSERT OR UPDATE ON public.rsvps
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_rsvp_integrity();

CREATE OR REPLACE FUNCTION app_security.cleanup_declined_rsvp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_has_attending boolean;
BEGIN
  IF NEW.status = 'declined' THEN
    DELETE FROM public.meal_selections
     WHERE wedding_id = NEW.wedding_id
       AND rsvp_id = NEW.id;

    SELECT EXISTS (
      SELECT 1
        FROM public.rsvps
       WHERE wedding_id = NEW.wedding_id
         AND guest_id = NEW.guest_id
         AND status = 'attending'
    )
    INTO v_has_attending;

    IF NOT v_has_attending THEN
      DELETE FROM public.seating_assignments
       WHERE wedding_id = NEW.wedding_id
         AND guest_id = NEW.guest_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rsvps_cleanup_declined ON public.rsvps;
CREATE TRIGGER trg_rsvps_cleanup_declined
  AFTER INSERT OR UPDATE OF status ON public.rsvps
  FOR EACH ROW
  EXECUTE FUNCTION app_security.cleanup_declined_rsvp();

-- -----------------------------------------------------------------------------
-- 8. Meal selection integrity
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_meal_selection_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_rsvp record;
  v_meal record;
  v_guest record;
BEGIN
  SELECT guest_id, status
    INTO v_rsvp
    FROM public.rsvps
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.rsvp_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meal selection references a non-existent RSVP in this wedding'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_rsvp.guest_id <> NEW.guest_id THEN
    RAISE EXCEPTION 'Meal selection guest_id must match the referenced RSVP guest_id'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_rsvp.status <> 'attending' THEN
    RAISE EXCEPTION 'Meal selections are only permitted for attending RSVPs'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT active, children_only
    INTO v_meal
    FROM public.meal_options
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.meal_option_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meal option does not exist in this wedding'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF (TG_OP = 'INSERT' OR NEW.meal_option_id IS DISTINCT FROM OLD.meal_option_id)
     AND NOT v_meal.active THEN
    RAISE EXCEPTION 'Deactivated meal options cannot be newly assigned'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_meal.children_only THEN
    SELECT age_group
      INTO v_guest
      FROM public.guests
     WHERE wedding_id = NEW.wedding_id
       AND id = NEW.guest_id;

    IF v_guest.age_group <> 'child' THEN
      RAISE EXCEPTION 'Children-only meal options may only be assigned to child guests'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_meal_selections_integrity ON public.meal_selections;
CREATE TRIGGER trg_meal_selections_integrity
  BEFORE INSERT OR UPDATE ON public.meal_selections
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_meal_selection_integrity();

-- -----------------------------------------------------------------------------
-- 9. Seating assignment integrity
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_seating_assignment_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_archived_at timestamptz;
  v_has_declined boolean;
  v_has_attending boolean;
  v_capacity integer;
BEGIN
  SELECT archived_at
    INTO v_archived_at
    FROM public.guests
   WHERE wedding_id = NEW.wedding_id
     AND id = NEW.guest_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest does not exist in this wedding'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Archived guests cannot be assigned to a seating table'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT
    EXISTS (SELECT 1 FROM public.rsvps WHERE wedding_id = NEW.wedding_id AND guest_id = NEW.guest_id AND status = 'declined'),
    EXISTS (SELECT 1 FROM public.rsvps WHERE wedding_id = NEW.wedding_id AND guest_id = NEW.guest_id AND status = 'attending')
    INTO v_has_declined, v_has_attending;

  IF v_has_declined AND NOT v_has_attending THEN
    RAISE EXCEPTION 'A guest who has declined cannot be assigned to a seating table'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.seat_number IS NOT NULL THEN
    SELECT capacity
      INTO v_capacity
      FROM public.seating_tables
     WHERE wedding_id = NEW.wedding_id
       AND id = NEW.table_id;

    IF NEW.seat_number > v_capacity THEN
      RAISE EXCEPTION 'Seat number (%) exceeds table capacity (%)', NEW.seat_number, v_capacity
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_seating_assignments_integrity ON public.seating_assignments;
CREATE TRIGGER trg_seating_assignments_integrity
  BEFORE INSERT OR UPDATE ON public.seating_assignments
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_seating_assignment_integrity();

-- -----------------------------------------------------------------------------
-- 10. Audit log immutability (append-only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.enforce_audit_log_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_setting('app.allow_audit_purge', true) = 'on' AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'audit_logs is append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_audit_log_immutability();
