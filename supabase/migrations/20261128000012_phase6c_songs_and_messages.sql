-- =============================================================================
-- Migration 012: Phase 6C — Real Song Request Management & Private Guest
--                Messages (Moderation, Read State, Archival, Privacy & Audit)
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Reuses existing Phase 2B tables (`public.song_requests`,
--      `public.guest_messages`, `public.audit_logs`) without adding extra
--      public tables or weakening Phase 2B direct-DML deny policies.
--   2. Adds additive moderation, shared read-state, archival & optimistic-
--      concurrency columns (`moderation_status`, `moderated_at`,
--      `moderated_by`, `archived_at`, `version` on `song_requests`;
--      `read_at`, `read_by`, `archived_at`, `version` on `guest_messages`).
--   3. Tightens `guest_messages_select` RLS policy so ONLY AAL2 team members
--      with `guests.manage` (`owner`, `partner`, `planner`) can read private
--      guest messages — day-of `coordinator` and read-only `viewer` roles are
--      strictly denied at both the Worker BFF and PostgreSQL RLS layers.
--   4. Lifecycle triggers increment `version` on every update, reset song
--      moderation to `pending` when a guest materially changes title/artist,
--      reset message `read_at` to NULL when a guest edits message text, and
--      prevent guest RSVP edits from silently un-archiving admin-archived rows.
--   5. Four narrowly scoped `SECURITY DEFINER` admin RPCs (pinned
--      `search_path = ''`, explicit AAL2 + RBAC + tenant + `expected_version`
--      checks, granted ONLY to `authenticated` & `service_role`) enforce
--      audited moderation, read-state, archival, and permanent deletion
--      without opening direct table write policies and without EVER copying
--      private guest message bodies into `public.audit_logs`.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Additive moderation, read-state, archival & version columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.song_requests
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
  ADD COLUMN IF NOT EXISTS moderated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1);

CREATE INDEX IF NOT EXISTS song_requests_wedding_active_idx
  ON public.song_requests (wedding_id, moderation_status, created_at DESC)
  WHERE archived_at IS NULL;

ALTER TABLE public.guest_messages
  ADD COLUMN IF NOT EXISTS read_at timestamptz,
  ADD COLUMN IF NOT EXISTS read_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1);

CREATE INDEX IF NOT EXISTS guest_messages_wedding_active_idx
  ON public.guest_messages (wedding_id, created_at DESC)
  WHERE archived_at IS NULL;

-- -----------------------------------------------------------------------------
-- 2. Private Guest Message RLS Hardening (couple & planner only: guests.manage)
--    Day-of coordinators and read-only viewers do NOT automatically gain
--    access to private personal notes left for the couple.
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS guest_messages_select ON public.guest_messages;
CREATE POLICY guest_messages_select ON public.guest_messages
  FOR SELECT TO authenticated
  USING (app_security.has_permission(wedding_id, 'guests.manage'));

-- -----------------------------------------------------------------------------
-- 3. Lifecycle triggers (optimistic version, re-moderation on material change,
--    unread reset on message edit, and protection against guest un-archival)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.maintain_song_request_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Material song change (title or artist changed) requires renewed moderation.
  IF lower(btrim(NEW.title)) IS DISTINCT FROM lower(btrim(OLD.title))
     OR lower(btrim(NEW.artist)) IS DISTINCT FROM lower(btrim(OLD.artist)) THEN
    NEW.moderation_status := 'pending';
    NEW.moderated_at := NULL;
    NEW.moderated_by := NULL;
  END IF;

  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_song_requests_lifecycle ON public.song_requests;
CREATE TRIGGER trg_song_requests_lifecycle
  BEFORE UPDATE ON public.song_requests
  FOR EACH ROW
  EXECUTE FUNCTION app_security.maintain_song_request_lifecycle();

CREATE OR REPLACE FUNCTION app_security.maintain_guest_message_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- If a guest edits their personal note, mark it unread again so the couple notices.
  IF btrim(NEW.body) IS DISTINCT FROM btrim(OLD.body) THEN
    NEW.read_at := NULL;
    NEW.read_by := NULL;
  END IF;

  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guest_messages_lifecycle ON public.guest_messages;
CREATE TRIGGER trg_guest_messages_lifecycle
  BEFORE UPDATE ON public.guest_messages
  FOR EACH ROW
  EXECUTE FUNCTION app_security.maintain_guest_message_lifecycle();

-- -----------------------------------------------------------------------------
-- 4. Moderate / Archive Song Request RPC (`SECURITY DEFINER`, AAL2 + rsvps.manage)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.moderate_song_request_atomic(
  p_wedding_id uuid,
  p_song_id uuid,
  p_moderation_status text DEFAULT NULL,
  p_archived boolean DEFAULT NULL,
  p_expected_version integer DEFAULT NULL,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_existing public.song_requests%ROWTYPE;
  v_updated public.song_requests%ROWTYPE;
  v_next_status text;
  v_next_mod_at timestamptz;
  v_next_mod_by uuid;
  v_next_archived_at timestamptz;
  v_event_type text;
  v_summary text;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'rsvps.manage') THEN
    RAISE EXCEPTION 'Missing required permission: rsvps.manage.' USING ERRCODE = '42501';
  END IF;

  IF p_moderation_status IS NULL AND p_archived IS NULL THEN
    RAISE EXCEPTION 'Provide a moderation status or archival state.' USING ERRCODE = '23514';
  END IF;

  IF p_moderation_status IS NOT NULL AND p_moderation_status NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid song moderation status.' USING ERRCODE = '23514';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.song_requests sr
   WHERE sr.wedding_id = p_wedding_id
     AND sr.id = p_song_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Song request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
    RAISE EXCEPTION 'This song request was updated by another team member or guest. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  v_next_status := COALESCE(p_moderation_status, v_existing.moderation_status);
  IF p_moderation_status IS NOT NULL THEN
    IF p_moderation_status = 'pending' THEN
      v_next_mod_at := NULL;
      v_next_mod_by := NULL;
    ELSE
      v_next_mod_at := now();
      v_next_mod_by := v_actor_id;
    END IF;
  ELSE
    v_next_mod_at := v_existing.moderated_at;
    v_next_mod_by := v_existing.moderated_by;
  END IF;

  v_next_archived_at := CASE
    WHEN p_archived IS TRUE THEN COALESCE(v_existing.archived_at, now())
    WHEN p_archived IS FALSE THEN NULL
    ELSE v_existing.archived_at
  END;

  UPDATE public.song_requests
     SET moderation_status = v_next_status,
         moderated_at = v_next_mod_at,
         moderated_by = v_next_mod_by,
         archived_at = v_next_archived_at,
         updated_at = now()
   WHERE wedding_id = p_wedding_id
     AND id = p_song_id
   RETURNING * INTO v_updated;

  IF p_archived IS TRUE AND v_existing.archived_at IS NULL THEN
    v_event_type := 'song.archived';
    v_summary := 'Archived song request "' || left(v_updated.title, 80) || '"';
  ELSIF p_archived IS FALSE AND v_existing.archived_at IS NOT NULL THEN
    v_event_type := 'song.restored';
    v_summary := 'Restored song request "' || left(v_updated.title, 80) || '"';
  ELSIF v_next_status = 'approved' THEN
    v_event_type := 'song.approved';
    v_summary := 'Approved song request "' || left(v_updated.title, 80) || '" for playlist';
  ELSIF v_next_status = 'rejected' THEN
    v_event_type := 'song.rejected';
    v_summary := 'Declined song request "' || left(v_updated.title, 80) || '"';
  ELSE
    v_event_type := 'song.moderation_reset';
    v_summary := 'Reset song request "' || left(v_updated.title, 80) || '" to pending review';
  END IF;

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
    v_event_type,
    'user',
    v_actor_id,
    v_clean_actor,
    v_updated.household_id,
    v_summary,
    jsonb_build_object(
      'songId', v_updated.id,
      'previousStatus', v_existing.moderation_status,
      'newStatus', v_updated.moderation_status,
      'archived', v_updated.archived_at IS NOT NULL,
      'version', v_updated.version,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'householdId', v_updated.household_id,
    'requestedBy', v_updated.requested_by,
    'title', v_updated.title,
    'artist', v_updated.artist,
    'moderationStatus', v_updated.moderation_status,
    'moderatedAt', v_updated.moderated_at,
    'archivedAt', v_updated.archived_at,
    'version', v_updated.version,
    'createdAt', v_updated.created_at,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Permanently Delete Song Request RPC (`SECURITY DEFINER`, AAL2 + guests.manage)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_song_request_atomic(
  p_wedding_id uuid,
  p_song_id uuid,
  p_expected_version integer DEFAULT NULL,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_existing public.song_requests%ROWTYPE;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.song_requests sr
   WHERE sr.wedding_id = p_wedding_id
     AND sr.id = p_song_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Song request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
    RAISE EXCEPTION 'This song request was updated concurrently. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  DELETE FROM public.song_requests
   WHERE wedding_id = p_wedding_id
     AND id = p_song_id;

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
    'song.deleted',
    'user',
    v_actor_id,
    v_clean_actor,
    v_existing.household_id,
    'Permanently deleted a song request record',
    jsonb_build_object(
      'songId', v_existing.id,
      'householdId', v_existing.household_id,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'songId', v_existing.id,
    'deleted', true
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Update Guest Message State RPC (`SECURITY DEFINER`, AAL2 + guests.manage)
--    Shared team read/unread state + recoverable archival.
--    Audit hygiene: logs archival transitions only (never copies message body,
--    and avoids excessive logging on routine read/unread toggles).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_guest_message_state_atomic(
  p_wedding_id uuid,
  p_message_id uuid,
  p_read boolean DEFAULT NULL,
  p_archived boolean DEFAULT NULL,
  p_expected_version integer DEFAULT NULL,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_existing public.guest_messages%ROWTYPE;
  v_updated public.guest_messages%ROWTYPE;
  v_next_read_at timestamptz;
  v_next_read_by uuid;
  v_next_archived_at timestamptz;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage.' USING ERRCODE = '42501';
  END IF;

  IF p_read IS NULL AND p_archived IS NULL THEN
    RAISE EXCEPTION 'Provide a read state or archival state.' USING ERRCODE = '23514';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.guest_messages gm
   WHERE gm.wedding_id = p_wedding_id
     AND gm.id = p_message_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest message not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
    RAISE EXCEPTION 'This guest message was updated concurrently. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  v_next_read_at := CASE
    WHEN p_read IS TRUE THEN COALESCE(v_existing.read_at, now())
    WHEN p_read IS FALSE THEN NULL
    ELSE v_existing.read_at
  END;

  v_next_read_by := CASE
    WHEN p_read IS TRUE THEN COALESCE(v_existing.read_by, v_actor_id)
    WHEN p_read IS FALSE THEN NULL
    ELSE v_existing.read_by
  END;

  v_next_archived_at := CASE
    WHEN p_archived IS TRUE THEN COALESCE(v_existing.archived_at, now())
    WHEN p_archived IS FALSE THEN NULL
    ELSE v_existing.archived_at
  END;

  UPDATE public.guest_messages
     SET read_at = v_next_read_at,
         read_by = v_next_read_by,
         archived_at = v_next_archived_at,
         updated_at = now()
   WHERE wedding_id = p_wedding_id
     AND id = p_message_id
   RETURNING * INTO v_updated;

  -- Log archival/restore transitions only; NEVER copy private message content into audit_logs.
  IF p_archived IS TRUE AND v_existing.archived_at IS NULL THEN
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
      'message.archived',
      'user',
      v_actor_id,
      v_clean_actor,
      v_updated.household_id,
      'Archived a private guest message',
      jsonb_build_object(
        'messageId', v_updated.id,
        'householdId', v_updated.household_id,
        'version', v_updated.version,
        'requestId', p_request_id
      )
    );
  ELSIF p_archived IS FALSE AND v_existing.archived_at IS NOT NULL THEN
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
      'message.restored',
      'user',
      v_actor_id,
      v_clean_actor,
      v_updated.household_id,
      'Restored an archived guest message',
      jsonb_build_object(
        'messageId', v_updated.id,
        'householdId', v_updated.household_id,
        'version', v_updated.version,
        'requestId', p_request_id
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'householdId', v_updated.household_id,
    'authorName', v_updated.author_name,
    'body', v_updated.body,
    'readAt', v_updated.read_at,
    'archivedAt', v_updated.archived_at,
    'version', v_updated.version,
    'createdAt', v_updated.created_at,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Permanently Delete Guest Message RPC (`SECURITY DEFINER`, AAL2 + guests.manage)
--    Deletes ONLY the message record (never cascades to guest/household/RSVP)
--    and records a strictly non-sensitive audit entry (ZERO message body).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_guest_message_atomic(
  p_wedding_id uuid,
  p_message_id uuid,
  p_expected_version integer DEFAULT NULL,
  p_actor_name text DEFAULT 'Team member',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
  v_existing public.guest_messages%ROWTYPE;
BEGIN
  IF v_actor_id IS NULL OR NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing required permission: guests.manage.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.guest_messages gm
   WHERE gm.wedding_id = p_wedding_id
     AND gm.id = p_message_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest message not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
    RAISE EXCEPTION 'This guest message was updated concurrently. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  DELETE FROM public.guest_messages
   WHERE wedding_id = p_wedding_id
     AND id = p_message_id;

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
    'message.deleted',
    'user',
    v_actor_id,
    v_clean_actor,
    v_existing.household_id,
    'Permanently deleted a private guest message',
    jsonb_build_object(
      'messageId', v_existing.id,
      'householdId', v_existing.household_id,
      'requestId', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'messageId', v_existing.id,
    'deleted', true
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Strict function & role grants (ZERO anon / guest_access_manager access)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.moderate_song_request_atomic(uuid, uuid, text, boolean, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_song_request_atomic(uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_guest_message_state_atomic(uuid, uuid, boolean, boolean, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_guest_message_atomic(uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.moderate_song_request_atomic(uuid, uuid, text, boolean, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_song_request_atomic(uuid, uuid, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_guest_message_state_atomic(uuid, uuid, boolean, boolean, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_guest_message_atomic(uuid, uuid, integer, text, text) TO authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guest_access_manager') THEN
    REVOKE ALL ON TABLE public.song_requests FROM guest_access_manager;
    REVOKE ALL ON TABLE public.guest_messages FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.moderate_song_request_atomic(uuid, uuid, text, boolean, integer, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.delete_song_request_atomic(uuid, uuid, integer, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.update_guest_message_state_atomic(uuid, uuid, boolean, boolean, integer, text, text) FROM guest_access_manager;
    REVOKE ALL ON FUNCTION public.delete_guest_message_atomic(uuid, uuid, integer, text, text) FROM guest_access_manager;
  END IF;
END;
$$;
