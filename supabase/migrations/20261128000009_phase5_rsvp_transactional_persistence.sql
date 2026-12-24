-- =============================================================================
-- Migration 009: Phase 5 — Real RSVP System, Transactional Persistence &
--                Attendance Tracking
-- =============================================================================
-- Security & Integrity Invariants:
--   1. Reuses existing Phase 2B tables (`rsvps`, `meal_selections`,
--      `song_requests`, `guest_messages`, `event_invitations`, `guests`,
--      `invitations`, `audit_logs`) without duplicating tables or weakening RLS.
--   2. Adds minimal additive audit/override columns on `public.rsvps`
--      (`updated_by_user_id`, `deadline_override`) and a private server-managed
--      idempotency store (`app_security.rsvp_idempotency_keys`) with FORCE RLS
--      and zero direct table access for `anon`, `authenticated`, or guest roles.
--   3. Upgrades `app_security.build_guest_authorized_payload` so verified guest
--      invitations and reloaded guest sessions hydrate the household's real
--      persisted `rsvp` (never `NULL` once submitted) and eligible meals
--      (active meals + any previously selected option).
--   4. Implements `public.guest_submit_rsvp_atomic` (`SECURITY DEFINER`,
--      executable ONLY by `guest_access_manager` and `service_role`) enforcing:
--        - Live guest session + non-revoked/non-expired invitation + active
--          wedding re-validation under `households FOR UPDATE` row locking;
--        - Request idempotency replay protection (with payload hash binding);
--        - Authoritative server-time deadline & edit-window enforcement;
--        - Optimistic concurrency (`expected_revision` -> SQLSTATE `40001`);
--        - Strict household member, event eligibility, seat capacity, active /
--          `children_only` meal, and authorized plus-one validation;
--        - Atomic upsert of `rsvps`, `meal_selections`, `guests` (plus-one),
--          `song_requests`, `guest_messages`, `invitations.status`, and
--          non-sensitive `audit_logs` (NEVER logging dietary notes, private
--          messages, invitation tokens, or guest session IDs).
--   5. Implements `public.admin_update_guest_response_atomic` (`SECURITY
--      DEFINER`, executable ONLY by `authenticated` and `service_role`) with
--      explicit `app_security.has_permission(p_wedding_id, 'rsvps.manage')`
--      (AAL2 + RBAC), optional `p_expected_revision` concurrency fencing,
--      explicit `updated_by_actor = 'team'`, `updated_by_user_id = auth.uid()`,
--      and auditable `deadline_override` tracking.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Minimal additive columns on `public.rsvps`
-- -----------------------------------------------------------------------------
ALTER TABLE public.rsvps
  ADD COLUMN IF NOT EXISTS updated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deadline_override boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS rsvps_wedding_household_updated_idx
  ON public.rsvps (wedding_id, household_id, updated_at DESC);

-- -----------------------------------------------------------------------------
-- 2. Private server-managed RSVP idempotency store (`app_security.rsvp_idempotency_keys`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_security.rsvp_idempotency_keys (
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE CASCADE,
  household_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
  response_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (wedding_id, household_id, idempotency_key),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS rsvp_idempotency_keys_expires_idx
  ON app_security.rsvp_idempotency_keys (expires_at);

ALTER TABLE app_security.rsvp_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.rsvp_idempotency_keys FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.rsvp_idempotency_keys
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

-- -----------------------------------------------------------------------------
-- 3. Internal helper: resolve a household's primary eligible event
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.resolve_household_primary_event(
  p_wedding_id uuid,
  p_household_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event_id uuid;
BEGIN
  -- Prefer explicit `event_invitations` when configured for this household.
  IF EXISTS (
    SELECT 1
      FROM public.event_invitations ei
     WHERE ei.wedding_id = p_wedding_id
       AND ei.household_id = p_household_id
  ) THEN
    SELECT e.id
      INTO v_event_id
      FROM public.events e
      JOIN public.event_invitations ei
        ON ei.wedding_id = e.wedding_id
       AND ei.event_id = e.id
       AND ei.household_id = p_household_id
     WHERE e.wedding_id = p_wedding_id
     ORDER BY (CASE WHEN e.kind = 'reception' THEN 0 ELSE 1 END), e.sort_order ASC, e.starts_at ASC
     LIMIT 1;
    RETURN v_event_id;
  END IF;

  -- Otherwise fall back to the wedding's primary event (reception first, else lowest sort_order).
  SELECT e.id
    INTO v_event_id
    FROM public.events e
   WHERE e.wedding_id = p_wedding_id
   ORDER BY (CASE WHEN e.kind = 'reception' THEN 0 ELSE 1 END), e.sort_order ASC, e.starts_at ASC
   LIMIT 1;

  RETURN v_event_id;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Internal helper: authoritative household RSVP projection
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.build_household_rsvp_projection(
  p_wedding_id uuid,
  p_household_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_primary_event_id uuid;
  v_rsvp_id uuid;
  v_invitation_id uuid;
  v_submitted_at timestamptz;
  v_updated_at timestamptz;
  v_revision integer;
  v_source text;
  v_responses jsonb;
  v_plus_one jsonb;
  v_song jsonb;
  v_message text;
  v_has_non_pending boolean := false;
BEGIN
  v_primary_event_id := app_security.resolve_household_primary_event(p_wedding_id, p_household_id);

  -- Choose the event that actually has recorded responses if present, preferring primary event.
  SELECT EXISTS (
    SELECT 1
      FROM public.rsvps r
      JOIN public.guests g
        ON g.wedding_id = r.wedding_id
       AND g.id = r.guest_id
     WHERE r.wedding_id = p_wedding_id
       AND r.household_id = p_household_id
       AND g.archived_at IS NULL
       AND r.status IN ('attending', 'declined')
  )
  INTO v_has_non_pending;

  IF NOT v_has_non_pending THEN
    RETURN NULL;
  END IF;

  -- Pick metadata across the household's non-pending RSVP rows (prefer primary event if it has rows).
  IF v_primary_event_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.rsvps r
      JOIN public.guests g
        ON g.wedding_id = r.wedding_id
       AND g.id = r.guest_id
     WHERE r.wedding_id = p_wedding_id
       AND r.household_id = p_household_id
       AND r.event_id = v_primary_event_id
       AND g.archived_at IS NULL
       AND r.status IN ('attending', 'declined')
  ) THEN
    SELECT r.event_id
      INTO v_primary_event_id
      FROM public.rsvps r
      JOIN public.guests g
        ON g.wedding_id = r.wedding_id
       AND g.id = r.guest_id
     WHERE r.wedding_id = p_wedding_id
       AND r.household_id = p_household_id
       AND g.archived_at IS NULL
       AND r.status IN ('attending', 'declined')
     ORDER BY r.updated_at DESC
     LIMIT 1;
  END IF;

  SELECT
    (array_agg(r.id ORDER BY g.is_primary DESC, g.created_at ASC))[1],
    (array_agg(r.invitation_id ORDER BY r.updated_at DESC))[1],
    min(r.submitted_at),
    max(r.updated_at),
    max(r.revision),
    (array_agg(r.updated_by_actor ORDER BY r.updated_at DESC, r.revision DESC))[1]
  INTO
    v_rsvp_id,
    v_invitation_id,
    v_submitted_at,
    v_updated_at,
    v_revision,
    v_source
  FROM public.rsvps r
  JOIN public.guests g
    ON g.wedding_id = r.wedding_id
   AND g.id = r.guest_id
  WHERE r.wedding_id = p_wedding_id
    AND r.household_id = p_household_id
    AND (v_primary_event_id IS NULL OR r.event_id = v_primary_event_id)
    AND g.archived_at IS NULL
    AND r.status IN ('attending', 'declined');

  SELECT COALESCE(jsonb_agg(
    jsonb_strip_nulls(jsonb_build_object(
      'guestId', g.id,
      'attending', (r.status = 'attending'),
      'mealOptionId', CASE WHEN r.status = 'attending' THEN ms.meal_option_id ELSE NULL END,
      'dietaryRestrictions', CASE WHEN r.status = 'attending' THEN NULLIF(btrim(COALESCE(r.dietary_restrictions, '')), '') ELSE NULL END
    ))
    ORDER BY g.is_primary DESC, g.created_at ASC
  ), '[]'::jsonb)
  INTO v_responses
  FROM public.rsvps r
  JOIN public.guests g
    ON g.wedding_id = r.wedding_id
   AND g.id = r.guest_id
  LEFT JOIN public.meal_selections ms
    ON ms.wedding_id = r.wedding_id
   AND ms.rsvp_id = r.id
  WHERE r.wedding_id = p_wedding_id
    AND r.household_id = p_household_id
    AND (v_primary_event_id IS NULL OR r.event_id = v_primary_event_id)
    AND g.archived_at IS NULL
    AND g.plus_one_of IS NULL
    AND r.status IN ('attending', 'declined');

  SELECT jsonb_strip_nulls(jsonb_build_object(
    'guestId', g.id,
    'fullName', btrim(g.first_name || ' ' || g.last_name),
    'mealOptionId', ms.meal_option_id,
    'dietaryRestrictions', NULLIF(btrim(COALESCE(r.dietary_restrictions, '')), '')
  ))
  INTO v_plus_one
  FROM public.guests g
  JOIN public.rsvps r
    ON r.wedding_id = g.wedding_id
   AND r.guest_id = g.id
   AND (v_primary_event_id IS NULL OR r.event_id = v_primary_event_id)
  LEFT JOIN public.meal_selections ms
    ON ms.wedding_id = r.wedding_id
   AND ms.rsvp_id = r.id
  WHERE g.wedding_id = p_wedding_id
    AND g.household_id = p_household_id
    AND g.archived_at IS NULL
    AND g.plus_one_of IS NOT NULL
    AND r.status = 'attending'
  ORDER BY g.created_at ASC
  LIMIT 1;

  SELECT jsonb_build_object('title', sr.title, 'artist', sr.artist)
    INTO v_song
    FROM public.song_requests sr
   WHERE sr.wedding_id = p_wedding_id
     AND sr.household_id = p_household_id
   LIMIT 1;

  SELECT COALESCE(gm.body, '')
    INTO v_message
    FROM public.guest_messages gm
   WHERE gm.wedding_id = p_wedding_id
     AND gm.household_id = p_household_id
   LIMIT 1;

  RETURN jsonb_build_object(
    'id', v_rsvp_id,
    'invitationId', v_invitation_id,
    'householdId', p_household_id,
    'eventId', v_primary_event_id,
    'responses', v_responses,
    'plusOne', v_plus_one,
    'song', v_song,
    'message', COALESCE(v_message, ''),
    'submittedAt', v_submitted_at,
    'updatedAt', v_updated_at,
    'revision', COALESCE(v_revision, 1),
    'source', COALESCE(v_source, 'guest')
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Upgrade `app_security.build_guest_authorized_payload` to hydrate live RSVP,
--    per-wedding RSVP limits, and active + previously-selected meal options
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.build_guest_authorized_payload(
  p_wedding_id uuid,
  p_household_id uuid,
  p_invitation public.invitations
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wedding public.weddings%ROWTYPE;
  v_settings public.wedding_settings%ROWTYPE;
  v_hh public.households%ROWTYPE;
  v_content jsonb;
  v_members jsonb;
  v_events jsonb;
  v_meals jsonb;
  v_rsvp jsonb;
BEGIN
  SELECT * INTO v_wedding
    FROM public.weddings
   WHERE id = p_wedding_id
     AND archived_at IS NULL;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_settings
    FROM public.wedding_settings AS ws
   WHERE ws.wedding_id = p_wedding_id;

  SELECT * INTO v_hh
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = p_household_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'guestId', g.id,
      'firstName', g.first_name,
      'lastName', g.last_name,
      'ageGroup', g.age_group
    )
    ORDER BY g.is_primary DESC, g.created_at ASC
  ), '[]'::jsonb)
  INTO v_members
  FROM public.guests AS g
  WHERE g.wedding_id = p_wedding_id
    AND g.household_id = p_household_id
    AND g.archived_at IS NULL
    AND g.plus_one_of IS NULL;

  IF jsonb_array_length(v_members) = 0 THEN
    RETURN NULL;
  END IF;

  SELECT content INTO v_content
    FROM public.website_content
   WHERE wedding_id = p_wedding_id;

  -- If explicit `event_invitations` exist for this household, scope strictly to those events;
  -- otherwise include all wedding events.
  IF EXISTS (
    SELECT 1 FROM public.event_invitations ei
     WHERE ei.wedding_id = p_wedding_id AND ei.household_id = p_household_id
  ) THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'kind', e.kind,
        'title', e.title,
        'description', e.description,
        'venueRef', e.venue_ref,
        'arrivalTime', e.arrival_time,
        'startsAt', e.starts_at,
        'endsAt', e.ends_at,
        'moments', e.moments,
        'notes', e.notes,
        'photographyNote', e.photography_note
      )
      ORDER BY e.sort_order ASC, e.starts_at ASC
    ), '[]'::jsonb)
    INTO v_events
    FROM public.events AS e
    JOIN public.event_invitations AS ei
      ON ei.wedding_id = e.wedding_id
     AND ei.event_id = e.id
     AND ei.household_id = p_household_id
    WHERE e.wedding_id = p_wedding_id;
  ELSE
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'kind', e.kind,
        'title', e.title,
        'description', e.description,
        'venueRef', e.venue_ref,
        'arrivalTime', e.arrival_time,
        'startsAt', e.starts_at,
        'endsAt', e.ends_at,
        'moments', e.moments,
        'notes', e.notes,
        'photographyNote', e.photography_note
      )
      ORDER BY e.sort_order ASC, e.starts_at ASC
    ), '[]'::jsonb)
    INTO v_events
    FROM public.events AS e
    WHERE e.wedding_id = p_wedding_id;
  END IF;

  -- Include all active meal options PLUS any option this household already chose
  -- so returning guests can review/keep a previously selected deactivated option.
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'label', m.label,
      'description', m.description,
      'category', m.category,
      'childrenOnly', m.children_only,
      'active', m.active
    )
    ORDER BY m.sort_order ASC
  ), '[]'::jsonb)
  INTO v_meals
  FROM public.meal_options AS m
  WHERE m.wedding_id = p_wedding_id
    AND (
      m.active = true
      OR EXISTS (
        SELECT 1
          FROM public.meal_selections ms
          JOIN public.rsvps r
            ON r.wedding_id = ms.wedding_id
           AND r.id = ms.rsvp_id
         WHERE ms.wedding_id = p_wedding_id
           AND ms.meal_option_id = m.id
           AND r.household_id = p_household_id
      )
    );

  v_rsvp := app_security.build_household_rsvp_projection(p_wedding_id, p_household_id);

  RETURN jsonb_build_object(
    'invitationContext', jsonb_build_object(
      'invitationId', p_invitation.id,
      'household', jsonb_build_object(
        'id', v_hh.id,
        'salutation', v_hh.salutation,
        'seatsAllocated', v_hh.seats_allocated,
        'plusOneAllowed', v_hh.plus_one_allowed
      ),
      'members', v_members,
      'rsvp', v_rsvp,
      'rsvpOpen', (v_settings.rsvp_deadline IS NOT NULL AND now() <= v_settings.rsvp_deadline),
      'canEdit', (v_settings.rsvp_editable_until IS NOT NULL AND now() <= v_settings.rsvp_editable_until)
    ),
    'weddingRaw', jsonb_build_object(
      'id', v_wedding.id,
      'slug', v_wedding.slug,
      'partnerOneFirstName', v_wedding.partner_one_first_name,
      'partnerOneLastName', v_wedding.partner_one_last_name,
      'partnerTwoFirstName', v_wedding.partner_two_first_name,
      'partnerTwoLastName', v_wedding.partner_two_last_name,
      'monogramFirst', v_wedding.monogram_one,
      'monogramSecond', v_wedding.monogram_two,
      'city', v_wedding.city,
      'region', v_wedding.region,
      'country', v_wedding.country,
      'timeZone', v_wedding.time_zone,
      'timeZoneLabel', v_wedding.time_zone_label,
      'rsvpDeadline', v_settings.rsvp_deadline,
      'rsvpEditableUntil', v_settings.rsvp_editable_until,
      'rsvpLimits', jsonb_build_object(
        'dietary', COALESCE(v_settings.max_dietary_length, 240),
        'song', COALESCE(v_settings.max_song_title_length, 120),
        'artist', COALESCE(v_settings.max_song_artist_length, 120),
        'message', COALESCE(v_settings.max_message_length, 500),
        'plusOneName', COALESCE(v_settings.max_plus_one_name_length, 80)
      ),
      'content', COALESCE(v_content, '{}'::jsonb),
      'events', v_events,
      'meals', v_meals
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Atomic Guest RSVP Submission & Editing RPC
--    Granted ONLY to `guest_access_manager` and `service_role`.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guest_submit_rsvp_atomic(
  p_session_id_hash_hex text,
  p_responses jsonb,
  p_plus_one jsonb DEFAULT NULL,
  p_song jsonb DEFAULT NULL,
  p_message text DEFAULT '',
  p_expected_revision integer DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_request_hash_hex text DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_sess app_security.guest_sessions%ROWTYPE;
  v_hh public.households%ROWTYPE;
  v_inv public.invitations%ROWTYPE;
  v_wedding public.weddings%ROWTYPE;
  v_settings public.wedding_settings%ROWTYPE;
  v_idem app_security.rsvp_idempotency_keys%ROWTYPE;
  v_request_hash bytea;
  v_has_explicit_events boolean;
  v_target_event_id uuid;
  v_existing_revision integer := 0;
  v_next_revision integer := 1;
  v_is_edit boolean := false;
  v_eligible_count integer := 0;
  v_seen_ids uuid[] := '{}'::uuid[];
  v_attending_members integer := 0;
  v_declined_members integer := 0;
  v_total_attending integer := 0;
  v_active_meal_count integer := 0;
  v_primary_guest public.guests%ROWTYPE;
  v_primary_name text;
  v_resp jsonb;
  v_guest_id uuid;
  v_guest public.guests%ROWTYPE;
  v_attending boolean;
  v_meal_id uuid;
  v_meal public.meal_options%ROWTYPE;
  v_prev_meal_id uuid;
  v_dietary text;
  v_rsvp_row_id uuid;
  v_plus_full_name text;
  v_plus_first text;
  v_plus_last text;
  v_plus_meal_id uuid;
  v_plus_dietary text;
  v_plus_guest public.guests%ROWTYPE;
  v_plus_rsvp_id uuid;
  v_song_title text;
  v_song_artist text;
  v_clean_message text;
  v_projected_rsvp jsonb;
  v_payload jsonb;
  v_result jsonb;
  v_prev_has_plus_one boolean := false;
  v_new_has_plus_one boolean := false;
  v_space_pos integer;
BEGIN
  -- 1. Validate guest session existence, revocation, and expiry.
  SELECT * INTO v_sess
    FROM app_security.guest_sessions
   WHERE session_id_hash = decode(p_session_id_hash_hex, 'hex');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest session is invalid or missing.' USING ERRCODE = 'P0003';
  END IF;
  IF v_sess.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Guest session has been revoked.' USING ERRCODE = 'P0005';
  END IF;
  IF v_sess.expires_at <= v_now THEN
    RAISE EXCEPTION 'Guest session has expired.' USING ERRCODE = 'P0006';
  END IF;

  -- 2. Lock household + invitation in deterministic order so concurrent
  --    submissions, admin edits, and revocations serialize cleanly.
  SELECT * INTO v_hh
    FROM public.households
   WHERE wedding_id = v_sess.wedding_id
     AND id = v_sess.household_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household is no longer available.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_inv
    FROM public.invitations
   WHERE wedding_id = v_sess.wedding_id
     AND id = v_sess.invitation_id
   FOR UPDATE;

  IF NOT FOUND OR v_inv.household_id <> v_hh.id THEN
    RAISE EXCEPTION 'Invitation is no longer valid.' USING ERRCODE = 'P0003';
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    UPDATE app_security.guest_sessions
       SET revoked_at = v_now,
           revoked_reason = COALESCE(v_inv.revoked_reason, 'invitation_revoked')
     WHERE id = v_sess.id
       AND revoked_at IS NULL;
    RAISE EXCEPTION 'This invitation link has been revoked or replaced.' USING ERRCODE = 'P0005';
  END IF;

  IF v_inv.expires_at <= v_now THEN
    RAISE EXCEPTION 'This invitation link has expired.' USING ERRCODE = 'P0006';
  END IF;

  SELECT * INTO v_wedding
    FROM public.weddings
   WHERE id = v_sess.wedding_id
     AND archived_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wedding is unavailable.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_settings
    FROM public.wedding_settings
   WHERE wedding_id = v_sess.wedding_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wedding settings are unavailable.' USING ERRCODE = 'P0002';
  END IF;

  -- 3. Idempotency replay check (BEFORE revision & deadline re-checks so a
  --    timed-out retry of a committed write returns the exact committed RSVP).
  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    IF p_request_hash_hex IS NULL OR char_length(p_request_hash_hex) <> 64 THEN
      RAISE EXCEPTION 'Idempotency requests must supply a valid SHA-256 request hash.'
        USING ERRCODE = '22023';
    END IF;
    v_request_hash := decode(p_request_hash_hex, 'hex');

    SELECT * INTO v_idem
      FROM app_security.rsvp_idempotency_keys
     WHERE wedding_id = v_sess.wedding_id
       AND household_id = v_hh.id
       AND idempotency_key = btrim(p_idempotency_key)
       AND expires_at > v_now;

    IF FOUND THEN
      IF v_idem.request_hash <> v_request_hash THEN
        RAISE EXCEPTION 'Idempotency key was already used with a different RSVP payload.'
          USING ERRCODE = 'P0008';
      END IF;
      v_payload := app_security.build_guest_authorized_payload(v_inv.wedding_id, v_inv.household_id, v_inv);
      RETURN jsonb_build_object(
        'status', 'ok',
        'idempotentReplay', true,
        'isEdit', COALESCE((v_idem.response_payload ->> 'isEdit')::boolean, false),
        'rsvp', v_idem.response_payload -> 'rsvp',
        'invitationContext', v_payload -> 'invitationContext'
      );
    END IF;
  END IF;

  -- 4. Resolve & enforce event eligibility.
  SELECT EXISTS (
    SELECT 1
      FROM public.event_invitations ei
     WHERE ei.wedding_id = v_sess.wedding_id
       AND ei.household_id = v_hh.id
  ) INTO v_has_explicit_events;

  IF v_has_explicit_events THEN
    IF p_event_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.event_invitations ei
         WHERE ei.wedding_id = v_sess.wedding_id
           AND ei.household_id = v_hh.id
           AND ei.event_id = p_event_id
      ) THEN
        RAISE EXCEPTION 'This household is not invited to the requested event.'
          USING ERRCODE = 'P0007';
      END IF;
      v_target_event_id := p_event_id;
    ELSE
      v_target_event_id := app_security.resolve_household_primary_event(v_sess.wedding_id, v_hh.id);
    END IF;
  ELSE
    IF p_event_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.events e
         WHERE e.wedding_id = v_sess.wedding_id
           AND e.id = p_event_id
      ) THEN
        RAISE EXCEPTION 'Requested event does not exist for this wedding.'
          USING ERRCODE = 'P0007';
      END IF;
      v_target_event_id := p_event_id;
    ELSE
      v_target_event_id := app_security.resolve_household_primary_event(v_sess.wedding_id, v_hh.id);
    END IF;

    IF v_target_event_id IS NOT NULL THEN
      -- Materialize implicit all-events invitation rows so the strict
      -- `rsvps -> event_invitations` FK invariant holds cleanly.
      INSERT INTO public.event_invitations (wedding_id, household_id, event_id)
      SELECT v_sess.wedding_id, v_hh.id, e.id
        FROM public.events e
       WHERE e.wedding_id = v_sess.wedding_id
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;

  IF v_target_event_id IS NULL THEN
    RAISE EXCEPTION 'No wedding events are configured for RSVP yet.' USING ERRCODE = '23514';
  END IF;

  -- 5. Compute current revision, enforce deadlines (authoritative server time)
  --    and optimistic concurrency control.
  SELECT COALESCE(MAX(r.revision), 0)
    INTO v_existing_revision
    FROM public.rsvps r
    JOIN public.guests g
      ON g.wedding_id = r.wedding_id
     AND g.id = r.guest_id
   WHERE r.wedding_id = v_sess.wedding_id
     AND r.household_id = v_hh.id
     AND r.event_id = v_target_event_id
     AND g.archived_at IS NULL
     AND r.status IN ('attending', 'declined');

  v_is_edit := (v_existing_revision > 0);

  IF NOT v_is_edit AND (v_settings.rsvp_deadline IS NULL OR v_now > v_settings.rsvp_deadline) THEN
    RAISE EXCEPTION 'The RSVP deadline has passed. Please contact our coordinator.'
      USING ERRCODE = 'P0004';
  END IF;

  IF v_is_edit AND (v_settings.rsvp_editable_until IS NULL OR v_now > v_settings.rsvp_editable_until) THEN
    RAISE EXCEPTION 'Online RSVP changes are now closed. Please contact our coordinator.'
      USING ERRCODE = 'P0004';
  END IF;

  IF p_expected_revision IS NOT NULL AND p_expected_revision <> v_existing_revision THEN
    RAISE EXCEPTION 'This RSVP was updated elsewhere (expected revision %, current revision %). Reload to review the latest response.',
      p_expected_revision, v_existing_revision
      USING ERRCODE = '40001';
  END IF;

  v_next_revision := v_existing_revision + 1;

  -- 6. Validate eligible household members (active, non-plus-one, same household & wedding).
  IF p_responses IS NULL OR jsonb_typeof(p_responses) <> 'array' OR jsonb_array_length(p_responses) = 0 THEN
    RAISE EXCEPTION 'Please provide a response for every invited guest.' USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_eligible_count
    FROM public.guests g
   WHERE g.wedding_id = v_sess.wedding_id
     AND g.household_id = v_hh.id
     AND g.archived_at IS NULL
     AND g.plus_one_of IS NULL;

  IF v_eligible_count = 0 THEN
    RAISE EXCEPTION 'No eligible guests remain on this household invitation.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_primary_guest
    FROM public.guests g
   WHERE g.wedding_id = v_sess.wedding_id
     AND g.household_id = v_hh.id
     AND g.archived_at IS NULL
     AND g.plus_one_of IS NULL
   ORDER BY g.is_primary DESC, g.created_at ASC
   LIMIT 1;

  v_primary_name := btrim(v_primary_guest.first_name || ' ' || v_primary_guest.last_name);

  SELECT COUNT(*)::integer
    INTO v_active_meal_count
    FROM public.meal_options m
   WHERE m.wedding_id = v_sess.wedding_id
     AND m.active = true;

  SELECT EXISTS (
    SELECT 1
      FROM public.guests g
      JOIN public.rsvps r
        ON r.wedding_id = g.wedding_id
       AND r.guest_id = g.id
       AND r.event_id = v_target_event_id
     WHERE g.wedding_id = v_sess.wedding_id
       AND g.household_id = v_hh.id
       AND g.archived_at IS NULL
       AND g.plus_one_of IS NOT NULL
       AND r.status = 'attending'
  ) INTO v_prev_has_plus_one;

  -- First pass: validate EVERY submitted guest response before mutating anything.
  FOR v_resp IN SELECT value FROM jsonb_array_elements(p_responses) LOOP
    BEGIN
      v_guest_id := (v_resp ->> 'guestId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid guest identifier in RSVP submission.' USING ERRCODE = '22P02';
    END;

    IF v_guest_id = ANY(v_seen_ids) THEN
      RAISE EXCEPTION 'Duplicate guest entry in RSVP submission.' USING ERRCODE = '23514';
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_guest_id);

    SELECT * INTO v_guest
      FROM public.guests g
     WHERE g.wedding_id = v_sess.wedding_id
       AND g.household_id = v_hh.id
       AND g.id = v_guest_id
       AND g.archived_at IS NULL
       AND g.plus_one_of IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RSVP includes a guest who is not eligible on this household invitation.'
        USING ERRCODE = '42501';
    END IF;

    IF jsonb_typeof(v_resp -> 'attending') <> 'boolean' THEN
      RAISE EXCEPTION 'Attendance decision must be true or false.' USING ERRCODE = '23514';
    END IF;
    v_attending := (v_resp ->> 'attending')::boolean;

    IF v_attending THEN
      v_attending_members := v_attending_members + 1;
      v_dietary := NULLIF(btrim(COALESCE(v_resp ->> 'dietaryRestrictions', '')), '');
      IF v_dietary IS NOT NULL AND char_length(v_dietary) > COALESCE(v_settings.max_dietary_length, 240) THEN
        RAISE EXCEPTION 'Dietary restrictions exceed the maximum allowed length.' USING ERRCODE = '23514';
      END IF;

      v_meal_id := NULL;
      IF NULLIF(btrim(COALESCE(v_resp ->> 'mealOptionId', '')), '') IS NOT NULL THEN
        BEGIN
          v_meal_id := (v_resp ->> 'mealOptionId')::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          RAISE EXCEPTION 'Invalid meal option identifier.' USING ERRCODE = '22P02';
        END;
      END IF;

      IF v_active_meal_count > 0 AND v_meal_id IS NULL THEN
        RAISE EXCEPTION 'Please choose a meal option for every attending guest.' USING ERRCODE = '23514';
      END IF;

      IF v_meal_id IS NOT NULL THEN
        SELECT * INTO v_meal
          FROM public.meal_options m
         WHERE m.wedding_id = v_sess.wedding_id
           AND m.id = v_meal_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Selected meal option does not exist for this wedding.' USING ERRCODE = '23514';
        END IF;

        IF NOT v_meal.active THEN
          SELECT ms.meal_option_id
            INTO v_prev_meal_id
            FROM public.meal_selections ms
            JOIN public.rsvps r
              ON r.wedding_id = ms.wedding_id
             AND r.id = ms.rsvp_id
           WHERE ms.wedding_id = v_sess.wedding_id
             AND r.guest_id = v_guest_id
             AND r.event_id = v_target_event_id;

          IF v_prev_meal_id IS DISTINCT FROM v_meal_id THEN
            RAISE EXCEPTION 'Deactivated meal options cannot be newly selected.' USING ERRCODE = '23514';
          END IF;
        END IF;

        IF v_meal.children_only AND v_guest.age_group <> 'child' THEN
          RAISE EXCEPTION 'Children-only meal options may only be selected for child guests.' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSE
      v_declined_members := v_declined_members + 1;
    END IF;
  END LOOP;

  IF array_length(v_seen_ids, 1) IS DISTINCT FROM v_eligible_count THEN
    RAISE EXCEPTION 'Please respond for every invited guest in your household.' USING ERRCODE = '23514';
  END IF;

  -- 7. Validate plus-one authorization, capacity, name, meal & dietary.
  v_new_has_plus_one := (p_plus_one IS NOT NULL AND jsonb_typeof(p_plus_one) = 'object');

  IF v_new_has_plus_one THEN
    IF NOT v_hh.plus_one_allowed THEN
      RAISE EXCEPTION 'This invitation does not include a plus-one guest.' USING ERRCODE = '42501';
    END IF;

    IF v_attending_members < 1 THEN
      RAISE EXCEPTION 'A plus-one can attend only when at least one invited guest is attending.'
        USING ERRCODE = '23514';
    END IF;

    IF (v_attending_members + 1) > v_hh.seats_allocated THEN
      RAISE EXCEPTION 'Submitted seats exceed this household''s allocated seat count.'
        USING ERRCODE = '23514';
    END IF;

    v_plus_full_name := regexp_replace(btrim(COALESCE(p_plus_one ->> 'fullName', '')), '\s+', ' ', 'g');
    IF v_plus_full_name = '' OR char_length(v_plus_full_name) > COALESCE(v_settings.max_plus_one_name_length, 80) THEN
      RAISE EXCEPTION 'Please provide a valid full name for your plus-one guest.' USING ERRCODE = '23514';
    END IF;
    v_space_pos := strpos(v_plus_full_name, ' ');
    IF v_space_pos = 0 THEN
      RAISE EXCEPTION 'Please enter both a first and last name for your plus-one guest.' USING ERRCODE = '23514';
    END IF;
    v_plus_first := left(v_plus_full_name, v_space_pos - 1);
    v_plus_last := btrim(substring(v_plus_full_name from v_space_pos + 1));
    IF v_plus_first = '' OR v_plus_last = '' THEN
      RAISE EXCEPTION 'Please enter both a first and last name for your plus-one guest.' USING ERRCODE = '23514';
    END IF;

    v_plus_dietary := NULLIF(btrim(COALESCE(p_plus_one ->> 'dietaryRestrictions', '')), '');
    IF v_plus_dietary IS NOT NULL AND char_length(v_plus_dietary) > COALESCE(v_settings.max_dietary_length, 240) THEN
      RAISE EXCEPTION 'Plus-one dietary restrictions exceed the maximum allowed length.' USING ERRCODE = '23514';
    END IF;

    v_plus_meal_id := NULL;
    IF NULLIF(btrim(COALESCE(p_plus_one ->> 'mealOptionId', '')), '') IS NOT NULL THEN
      BEGIN
        v_plus_meal_id := (p_plus_one ->> 'mealOptionId')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid meal option identifier for plus-one guest.' USING ERRCODE = '22P02';
      END;
    END IF;

    IF v_active_meal_count > 0 AND v_plus_meal_id IS NULL THEN
      RAISE EXCEPTION 'Please choose a meal option for your plus-one guest.' USING ERRCODE = '23514';
    END IF;

    IF v_plus_meal_id IS NOT NULL THEN
      SELECT * INTO v_meal
        FROM public.meal_options m
       WHERE m.wedding_id = v_sess.wedding_id
         AND m.id = v_plus_meal_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected plus-one meal option does not exist for this wedding.' USING ERRCODE = '23514';
      END IF;
      IF v_meal.children_only THEN
        RAISE EXCEPTION 'Children-only meal options may not be assigned to adult plus-one guests.' USING ERRCODE = '23514';
      END IF;
      IF NOT v_meal.active THEN
        SELECT ms.meal_option_id
          INTO v_prev_meal_id
          FROM public.meal_selections ms
          JOIN public.rsvps r
            ON r.wedding_id = ms.wedding_id
           AND r.id = ms.rsvp_id
          JOIN public.guests g
            ON g.wedding_id = r.wedding_id
           AND g.id = r.guest_id
         WHERE ms.wedding_id = v_sess.wedding_id
           AND g.household_id = v_hh.id
           AND g.plus_one_of IS NOT NULL
           AND r.event_id = v_target_event_id
         LIMIT 1;
        IF v_prev_meal_id IS DISTINCT FROM v_plus_meal_id THEN
          RAISE EXCEPTION 'Deactivated meal options cannot be newly selected for a plus-one.' USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  ELSE
    IF v_attending_members > v_hh.seats_allocated THEN
      RAISE EXCEPTION 'Submitted seats exceed this household''s allocated seat count.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- 8. Validate song & message lengths.
  v_song_title := NULLIF(btrim(COALESCE(p_song ->> 'title', '')), '');
  v_song_artist := btrim(COALESCE(p_song ->> 'artist', ''));
  IF v_song_artist <> '' AND v_song_title IS NULL THEN
    RAISE EXCEPTION 'Please include the song title along with the artist.' USING ERRCODE = '23514';
  END IF;
  IF v_song_title IS NOT NULL AND char_length(v_song_title) > COALESCE(v_settings.max_song_title_length, 120) THEN
    RAISE EXCEPTION 'Song title exceeds the maximum allowed length.' USING ERRCODE = '23514';
  END IF;
  IF char_length(v_song_artist) > COALESCE(v_settings.max_song_artist_length, 120) THEN
    RAISE EXCEPTION 'Song artist exceeds the maximum allowed length.' USING ERRCODE = '23514';
  END IF;

  v_clean_message := btrim(COALESCE(p_message, ''));
  IF char_length(v_clean_message) > COALESCE(v_settings.max_message_length, 500) THEN
    RAISE EXCEPTION 'Guest message exceeds the maximum allowed length.' USING ERRCODE = '23514';
  END IF;

  -- 9. Atomic mutations: upsert per-member RSVPs & meal selections.
  FOR v_resp IN SELECT value FROM jsonb_array_elements(p_responses) LOOP
    v_guest_id := (v_resp ->> 'guestId')::uuid;
    v_attending := (v_resp ->> 'attending')::boolean;
    v_dietary := CASE WHEN v_attending THEN NULLIF(btrim(COALESCE(v_resp ->> 'dietaryRestrictions', '')), '') ELSE NULL END;
    v_meal_id := CASE
      WHEN v_attending AND NULLIF(btrim(COALESCE(v_resp ->> 'mealOptionId', '')), '') IS NOT NULL
        THEN (v_resp ->> 'mealOptionId')::uuid
      ELSE NULL
    END;

    INSERT INTO public.rsvps (
      wedding_id,
      household_id,
      invitation_id,
      event_id,
      guest_id,
      status,
      dietary_restrictions,
      revision,
      submitted_at,
      updated_at,
      updated_by_actor,
      updated_by_user_id,
      deadline_override
    )
    VALUES (
      v_sess.wedding_id,
      v_hh.id,
      v_inv.id,
      v_target_event_id,
      v_guest_id,
      CASE WHEN v_attending THEN 'attending' ELSE 'declined' END,
      v_dietary,
      v_next_revision,
      v_now,
      v_now,
      'guest',
      NULL,
      false
    )
    ON CONFLICT (wedding_id, event_id, guest_id) DO UPDATE
      SET invitation_id = EXCLUDED.invitation_id,
          status = EXCLUDED.status,
          dietary_restrictions = EXCLUDED.dietary_restrictions,
          revision = EXCLUDED.revision,
          updated_at = v_now,
          updated_by_actor = 'guest',
          updated_by_user_id = NULL,
          deadline_override = false
    RETURNING id INTO v_rsvp_row_id;

    IF v_attending AND v_meal_id IS NOT NULL THEN
      INSERT INTO public.meal_selections (
        wedding_id,
        rsvp_id,
        guest_id,
        meal_option_id,
        dietary_notes
      )
      VALUES (
        v_sess.wedding_id,
        v_rsvp_row_id,
        v_guest_id,
        v_meal_id,
        v_dietary
      )
      ON CONFLICT (wedding_id, rsvp_id) DO UPDATE
        SET meal_option_id = EXCLUDED.meal_option_id,
            dietary_notes = EXCLUDED.dietary_notes,
            updated_at = v_now;
    ELSE
      DELETE FROM public.meal_selections
       WHERE wedding_id = v_sess.wedding_id
         AND rsvp_id = v_rsvp_row_id;
    END IF;
  END LOOP;

  -- 10. Atomic plus-one create / update / archive-removal.
  SELECT * INTO v_plus_guest
    FROM public.guests g
   WHERE g.wedding_id = v_sess.wedding_id
     AND g.household_id = v_hh.id
     AND g.plus_one_of IS NOT NULL
   ORDER BY g.archived_at NULLS FIRST, g.created_at ASC
   LIMIT 1;

  IF v_new_has_plus_one THEN
    IF v_plus_guest.id IS NOT NULL THEN
      -- Restore if previously archived and update details in-place (zero duplicate rows).
      UPDATE public.guests
         SET first_name = v_plus_first,
             last_name = v_plus_last,
             plus_one_of = v_primary_guest.id,
             dietary_notes = v_plus_dietary,
             archived_at = NULL
       WHERE wedding_id = v_sess.wedding_id
         AND id = v_plus_guest.id
      RETURNING * INTO v_plus_guest;
    ELSE
      INSERT INTO public.guests (
        wedding_id,
        household_id,
        first_name,
        last_name,
        age_group,
        is_primary,
        plus_one_of,
        dietary_notes
      )
      VALUES (
        v_sess.wedding_id,
        v_hh.id,
        v_plus_first,
        v_plus_last,
        'adult',
        false,
        v_primary_guest.id,
        v_plus_dietary
      )
      RETURNING * INTO v_plus_guest;
    END IF;

    INSERT INTO public.rsvps (
      wedding_id,
      household_id,
      invitation_id,
      event_id,
      guest_id,
      status,
      dietary_restrictions,
      revision,
      submitted_at,
      updated_at,
      updated_by_actor,
      updated_by_user_id,
      deadline_override
    )
    VALUES (
      v_sess.wedding_id,
      v_hh.id,
      v_inv.id,
      v_target_event_id,
      v_plus_guest.id,
      'attending',
      v_plus_dietary,
      v_next_revision,
      v_now,
      v_now,
      'guest',
      NULL,
      false
    )
    ON CONFLICT (wedding_id, event_id, guest_id) DO UPDATE
      SET invitation_id = EXCLUDED.invitation_id,
          status = 'attending',
          dietary_restrictions = EXCLUDED.dietary_restrictions,
          revision = EXCLUDED.revision,
          updated_at = v_now,
          updated_by_actor = 'guest',
          updated_by_user_id = NULL,
          deadline_override = false
    RETURNING id INTO v_plus_rsvp_id;

    IF v_plus_meal_id IS NOT NULL THEN
      INSERT INTO public.meal_selections (
        wedding_id,
        rsvp_id,
        guest_id,
        meal_option_id,
        dietary_notes
      )
      VALUES (
        v_sess.wedding_id,
        v_plus_rsvp_id,
        v_plus_guest.id,
        v_plus_meal_id,
        v_plus_dietary
      )
      ON CONFLICT (wedding_id, rsvp_id) DO UPDATE
        SET meal_option_id = EXCLUDED.meal_option_id,
            dietary_notes = EXCLUDED.dietary_notes,
            updated_at = v_now;
    ELSE
      DELETE FROM public.meal_selections
       WHERE wedding_id = v_sess.wedding_id
         AND rsvp_id = v_plus_rsvp_id;
    END IF;
  ELSIF v_plus_guest.id IS NOT NULL AND v_plus_guest.archived_at IS NULL THEN
    -- Mark plus-one RSVP declined FIRST (trigger cleans meal_selections & seating_assignments),
    -- then archive the plus-one guest record cleanly.
    UPDATE public.rsvps
       SET status = 'declined',
           dietary_restrictions = NULL,
           revision = v_next_revision,
           updated_at = v_now,
           updated_by_actor = 'guest',
           updated_by_user_id = NULL,
           deadline_override = false
     WHERE wedding_id = v_sess.wedding_id
       AND guest_id = v_plus_guest.id;

    UPDATE public.guests
       SET archived_at = v_now
     WHERE wedding_id = v_sess.wedding_id
       AND id = v_plus_guest.id;
  END IF;

  -- 11. Upsert or clear household song request & guest message.
  IF v_song_title IS NOT NULL AND v_attending_members > 0 THEN
    INSERT INTO public.song_requests (wedding_id, household_id, requested_by, title, artist)
    VALUES (v_sess.wedding_id, v_hh.id, v_primary_name, v_song_title, v_song_artist)
    ON CONFLICT (wedding_id, household_id) DO UPDATE
      SET requested_by = EXCLUDED.requested_by,
          title = EXCLUDED.title,
          artist = EXCLUDED.artist,
          updated_at = v_now;
  ELSE
    DELETE FROM public.song_requests
     WHERE wedding_id = v_sess.wedding_id
       AND household_id = v_hh.id;
  END IF;

  IF v_clean_message <> '' THEN
    INSERT INTO public.guest_messages (wedding_id, household_id, author_name, body)
    VALUES (v_sess.wedding_id, v_hh.id, v_primary_name, v_clean_message)
    ON CONFLICT (wedding_id, household_id) DO UPDATE
      SET author_name = EXCLUDED.author_name,
          body = EXCLUDED.body,
          updated_at = v_now;
  ELSE
    DELETE FROM public.guest_messages
     WHERE wedding_id = v_sess.wedding_id
       AND household_id = v_hh.id;
  END IF;

  -- 12. Update invitation status & `opened_at` atomically.
  v_total_attending := v_attending_members + (CASE WHEN v_new_has_plus_one THEN 1 ELSE 0 END);

  UPDATE public.invitations
     SET status = CASE WHEN v_total_attending > 0 THEN 'rsvp_complete' ELSE 'declined' END,
         opened_at = COALESCE(opened_at, v_now)
   WHERE wedding_id = v_sess.wedding_id
     AND id = v_inv.id
  RETURNING * INTO v_inv;

  -- 13. Append non-sensitive audit log entry (NEVER logs dietary details,
  --     private messages, guest session IDs, or invitation tokens).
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
    v_sess.wedding_id,
    CASE WHEN v_is_edit THEN 'rsvp.updated' ELSE 'rsvp.submitted' END,
    'guest',
    v_primary_guest.id,
    v_primary_name,
    v_hh.id,
    v_inv.id,
    CASE
      WHEN v_is_edit THEN format('RSVP updated — %s attending', v_total_attending)
      WHEN v_total_attending > 0 THEN format('RSVP submitted — %s attending', v_total_attending)
      ELSE 'RSVP submitted — unable to attend'
    END,
    jsonb_strip_nulls(jsonb_build_object(
      'source', 'guest',
      'revision', v_next_revision,
      'eventId', v_target_event_id,
      'attendingCount', v_total_attending,
      'declinedCount', v_declined_members,
      'hasPlusOne', v_new_has_plus_one,
      'plusOneChanged', (v_prev_has_plus_one IS DISTINCT FROM v_new_has_plus_one),
      'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
    ))
  );

  -- 14. Build authoritative response & store idempotency record.
  v_projected_rsvp := app_security.build_household_rsvp_projection(v_sess.wedding_id, v_hh.id);
  v_payload := app_security.build_guest_authorized_payload(v_inv.wedding_id, v_inv.household_id, v_inv);

  v_result := jsonb_build_object(
    'status', 'ok',
    'idempotentReplay', false,
    'isEdit', v_is_edit,
    'rsvp', v_projected_rsvp,
    'invitationContext', v_payload -> 'invitationContext',
    'confirmationContext', jsonb_build_object(
      'weddingTitle', btrim(v_wedding.partner_one_first_name || ' & ' || v_wedding.partner_two_first_name),
      'householdName', v_hh.name,
      'primaryGuestName', v_primary_name,
      'primaryGuestEmail', v_primary_guest.email,
      'attendingCount', v_total_attending,
      'declinedCount', v_declined_members,
      'isEdit', v_is_edit
    )
  );

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    INSERT INTO app_security.rsvp_idempotency_keys (
      wedding_id,
      household_id,
      idempotency_key,
      request_hash,
      response_payload
    )
    VALUES (
      v_sess.wedding_id,
      v_hh.id,
      btrim(p_idempotency_key),
      v_request_hash,
      jsonb_build_object('isEdit', v_is_edit, 'rsvp', v_projected_rsvp)
    )
    ON CONFLICT (wedding_id, household_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Atomic Administrative Guest Response Override RPC
--    Granted ONLY to `authenticated` (with explicit AAL2 + `rsvps.manage`)
--    and `service_role`.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_guest_response_atomic(
  p_wedding_id uuid,
  p_guest_id uuid,
  p_rsvp_status text DEFAULT NULL,
  p_meal_option_id uuid DEFAULT NULL,
  p_clear_meal boolean DEFAULT false,
  p_dietary_restrictions text DEFAULT NULL,
  p_expected_revision integer DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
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
  v_guest public.guests%ROWTYPE;
  v_hh public.households%ROWTYPE;
  v_inv public.invitations%ROWTYPE;
  v_settings public.wedding_settings%ROWTYPE;
  v_target_event_id uuid;
  v_has_explicit_events boolean;
  v_existing_rsvp public.rsvps%ROWTYPE;
  v_existing_hh_revision integer := 0;
  v_next_revision integer := 1;
  v_next_status text;
  v_prev_status text;
  v_next_dietary text;
  v_next_meal_id uuid;
  v_meal public.meal_options%ROWTYPE;
  v_prev_meal_id uuid;
  v_rsvp_row_id uuid;
  v_deadline_override boolean := false;
  v_attending_count integer := 0;
  v_declined_count integer := 0;
  v_clean_actor text := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'Team member');
BEGIN
  -- 1. Enforce AAL2 + active wedding membership + `rsvps.manage` permission.
  IF NOT app_security.has_permission(p_wedding_id, 'rsvps.manage') THEN
    RAISE EXCEPTION 'Missing required permission: rsvps.manage.' USING ERRCODE = '42501';
  END IF;

  -- 2. Lock guest & household in deterministic order.
  SELECT * INTO v_guest
    FROM public.guests g
   WHERE g.wedding_id = p_wedding_id
     AND g.id = p_guest_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest was not found in this wedding.' USING ERRCODE = 'P0002';
  END IF;

  IF v_guest.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Archived guests cannot have their RSVP modified.' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_hh
    FROM public.households h
   WHERE h.wedding_id = p_wedding_id
     AND h.id = v_guest.household_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household was not found in this wedding.' USING ERRCODE = 'P0002';
  END IF;

  -- Pick active invitation if present, otherwise most recent invitation for this household
  -- so authorized admins can still manage responses after revocation/expiration.
  SELECT * INTO v_inv
    FROM public.invitations i
   WHERE i.wedding_id = p_wedding_id
     AND i.household_id = v_hh.id
   ORDER BY (CASE WHEN i.revoked_at IS NULL THEN 0 ELSE 1 END), i.created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Generate an invitation for this household before recording an RSVP response.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_settings
    FROM public.wedding_settings ws
   WHERE ws.wedding_id = p_wedding_id;

  -- 3. Resolve & enforce event eligibility.
  SELECT EXISTS (
    SELECT 1
      FROM public.event_invitations ei
     WHERE ei.wedding_id = p_wedding_id
       AND ei.household_id = v_hh.id
  ) INTO v_has_explicit_events;

  IF v_has_explicit_events THEN
    IF p_event_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.event_invitations ei
         WHERE ei.wedding_id = p_wedding_id
           AND ei.household_id = v_hh.id
           AND ei.event_id = p_event_id
      ) THEN
        RAISE EXCEPTION 'This household is not invited to the requested event.'
          USING ERRCODE = 'P0007';
      END IF;
      v_target_event_id := p_event_id;
    ELSE
      v_target_event_id := app_security.resolve_household_primary_event(p_wedding_id, v_hh.id);
    END IF;
  ELSE
    IF p_event_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.events e
         WHERE e.wedding_id = p_wedding_id
           AND e.id = p_event_id
      ) THEN
        RAISE EXCEPTION 'Requested event does not exist for this wedding.'
          USING ERRCODE = 'P0007';
      END IF;
      v_target_event_id := p_event_id;
    ELSE
      v_target_event_id := app_security.resolve_household_primary_event(p_wedding_id, v_hh.id);
    END IF;

    IF v_target_event_id IS NOT NULL THEN
      INSERT INTO public.event_invitations (wedding_id, household_id, event_id)
      SELECT p_wedding_id, v_hh.id, e.id
        FROM public.events e
       WHERE e.wedding_id = p_wedding_id
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;

  IF v_target_event_id IS NULL THEN
    RAISE EXCEPTION 'No wedding events are configured for RSVP yet.' USING ERRCODE = '23514';
  END IF;

  -- 4. Optimistic concurrency check on household revision.
  SELECT COALESCE(MAX(r.revision), 0)
    INTO v_existing_hh_revision
    FROM public.rsvps r
    JOIN public.guests g
      ON g.wedding_id = r.wedding_id
     AND g.id = r.guest_id
   WHERE r.wedding_id = p_wedding_id
     AND r.household_id = v_hh.id
     AND r.event_id = v_target_event_id
     AND g.archived_at IS NULL
     AND r.status IN ('attending', 'declined');

  IF p_expected_revision IS NOT NULL AND p_expected_revision <> v_existing_hh_revision THEN
    RAISE EXCEPTION 'Household RSVP was modified elsewhere (expected revision %, current revision %). Refresh and try again.',
      p_expected_revision, v_existing_hh_revision
      USING ERRCODE = '40001';
  END IF;

  v_next_revision := v_existing_hh_revision + 1;

  SELECT * INTO v_existing_rsvp
    FROM public.rsvps r
   WHERE r.wedding_id = p_wedding_id
     AND r.event_id = v_target_event_id
     AND r.guest_id = p_guest_id;

  v_prev_status := COALESCE(v_existing_rsvp.status, 'pending');
  v_next_status := COALESCE(NULLIF(btrim(COALESCE(p_rsvp_status, '')), ''), v_prev_status);

  IF v_next_status NOT IN ('pending', 'attending', 'declined') THEN
    RAISE EXCEPTION 'Invalid RSVP status.' USING ERRCODE = '23514';
  END IF;

  -- Plus-one guests cannot be toggled to pending/declined independently via guest response override
  -- unless declining (which cleans up meal/seating cleanly).
  IF p_dietary_restrictions IS NOT NULL THEN
    v_next_dietary := NULLIF(btrim(p_dietary_restrictions), '');
    IF v_next_dietary IS NOT NULL AND char_length(v_next_dietary) > COALESCE(v_settings.max_dietary_length, 240) THEN
      RAISE EXCEPTION 'Dietary restrictions exceed the maximum allowed length.' USING ERRCODE = '23514';
    END IF;
  ELSE
    v_next_dietary := v_existing_rsvp.dietary_restrictions;
  END IF;

  IF v_next_status <> 'attending' THEN
    v_next_dietary := NULL;
    v_next_meal_id := NULL;
  ELSE
    IF p_clear_meal THEN
      v_next_meal_id := NULL;
    ELSIF p_meal_option_id IS NOT NULL THEN
      SELECT * INTO v_meal
        FROM public.meal_options m
       WHERE m.wedding_id = p_wedding_id
         AND m.id = p_meal_option_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected meal option does not exist for this wedding.' USING ERRCODE = '23514';
      END IF;

      IF NOT v_meal.active THEN
        SELECT ms.meal_option_id
          INTO v_prev_meal_id
          FROM public.meal_selections ms
         WHERE ms.wedding_id = p_wedding_id
           AND ms.rsvp_id = v_existing_rsvp.id;
        IF v_prev_meal_id IS DISTINCT FROM p_meal_option_id THEN
          RAISE EXCEPTION 'Deactivated meal options cannot be newly assigned.' USING ERRCODE = '23514';
        END IF;
      END IF;

      IF v_meal.children_only AND v_guest.age_group <> 'child' THEN
        RAISE EXCEPTION 'Children-only meal options may only be assigned to child guests.' USING ERRCODE = '23514';
      END IF;

      v_next_meal_id := p_meal_option_id;
    ELSE
      SELECT ms.meal_option_id
        INTO v_next_meal_id
        FROM public.meal_selections ms
       WHERE ms.wedding_id = p_wedding_id
         AND ms.rsvp_id = v_existing_rsvp.id;
    END IF;
  END IF;

  -- Track whether this administrative update occurred after the guest deadline/edit window.
  v_deadline_override := (
    (v_existing_hh_revision = 0 AND v_settings.rsvp_deadline IS NOT NULL AND v_now > v_settings.rsvp_deadline)
    OR (v_existing_hh_revision > 0 AND v_settings.rsvp_editable_until IS NOT NULL AND v_now > v_settings.rsvp_editable_until)
  );

  -- 5. Upsert the guest's RSVP row (marked explicitly as `updated_by_actor = 'team'`).
  INSERT INTO public.rsvps (
    wedding_id,
    household_id,
    invitation_id,
    event_id,
    guest_id,
    status,
    dietary_restrictions,
    revision,
    submitted_at,
    updated_at,
    updated_by_actor,
    updated_by_user_id,
    deadline_override
  )
  VALUES (
    p_wedding_id,
    v_hh.id,
    v_inv.id,
    v_target_event_id,
    p_guest_id,
    v_next_status,
    v_next_dietary,
    v_next_revision,
    v_now,
    v_now,
    'team',
    v_actor_id,
    v_deadline_override
  )
  ON CONFLICT (wedding_id, event_id, guest_id) DO UPDATE
    SET status = EXCLUDED.status,
        dietary_restrictions = EXCLUDED.dietary_restrictions,
        revision = EXCLUDED.revision,
        updated_at = v_now,
        updated_by_actor = 'team',
        updated_by_user_id = v_actor_id,
        deadline_override = EXCLUDED.deadline_override
  RETURNING id INTO v_rsvp_row_id;

  -- Synchronize meal selection cleanly.
  IF v_next_status = 'attending' AND v_next_meal_id IS NOT NULL THEN
    INSERT INTO public.meal_selections (
      wedding_id,
      rsvp_id,
      guest_id,
      meal_option_id,
      dietary_notes
    )
    VALUES (
      p_wedding_id,
      v_rsvp_row_id,
      p_guest_id,
      v_next_meal_id,
      v_next_dietary
    )
    ON CONFLICT (wedding_id, rsvp_id) DO UPDATE
      SET meal_option_id = EXCLUDED.meal_option_id,
          dietary_notes = EXCLUDED.dietary_notes,
          updated_at = v_now;
  ELSE
    DELETE FROM public.meal_selections
     WHERE wedding_id = p_wedding_id
       AND rsvp_id = v_rsvp_row_id;
  END IF;

  -- 6. Keep active invitation status consistent (never reactivate revoked/replaced invitations).
  IF v_inv.revoked_at IS NULL THEN
    SELECT
      COUNT(*) FILTER (WHERE r.status = 'attending'),
      COUNT(*) FILTER (WHERE r.status = 'declined')
    INTO v_attending_count, v_declined_count
    FROM public.rsvps r
    JOIN public.guests g
      ON g.wedding_id = r.wedding_id
     AND g.id = r.guest_id
    WHERE r.wedding_id = p_wedding_id
      AND r.household_id = v_hh.id
      AND r.event_id = v_target_event_id
      AND g.archived_at IS NULL;

    UPDATE public.invitations
       SET status = CASE
         WHEN v_attending_count > 0 THEN 'rsvp_complete'
         WHEN v_declined_count > 0 THEN 'declined'
         WHEN opened_at IS NOT NULL THEN 'opened'
         WHEN sent_at IS NOT NULL THEN 'sent'
         ELSE 'not_sent'
       END
     WHERE wedding_id = p_wedding_id
       AND id = v_inv.id;
  END IF;

  -- 7. Append non-sensitive audit record clearly distinguishing administrative writes
  --    and deadline overrides from guest-submitted responses.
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
    CASE WHEN v_deadline_override THEN 'rsvp.deadline_override' ELSE 'rsvp.admin_updated' END,
    'user',
    v_actor_id,
    v_clean_actor,
    v_hh.id,
    v_inv.id,
    format('Updated %s %s — %s%s',
      v_guest.first_name,
      v_guest.last_name,
      v_next_status,
      CASE WHEN v_deadline_override THEN ' (deadline override)' ELSE '' END
    ),
    jsonb_strip_nulls(jsonb_build_object(
      'source', 'admin',
      'guestId', p_guest_id,
      'eventId', v_target_event_id,
      'previousStatus', v_prev_status,
      'nextStatus', v_next_status,
      'revision', v_next_revision,
      'deadlineOverride', v_deadline_override,
      'requestId', NULLIF(btrim(COALESCE(p_request_id, '')), '')
    ))
  );

  RETURN jsonb_build_object(
    'guestId', p_guest_id,
    'householdId', v_hh.id,
    'eventId', v_target_event_id,
    'rsvpStatus', v_next_status,
    'revision', v_next_revision,
    'source', 'team',
    'deadlineOverride', v_deadline_override
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Strict Function Execution Grants (Least Privilege & Role Separation)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_security.resolve_household_primary_event(uuid, uuid)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
REVOKE ALL ON FUNCTION app_security.build_household_rsvp_projection(uuid, uuid)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
REVOKE ALL ON FUNCTION app_security.build_guest_authorized_payload(uuid, uuid, public.invitations)
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

-- Guest RSVP RPC: ONLY `guest_access_manager` and `service_role`.
-- NEVER executable by `PUBLIC`, `anon`, `authenticated`, or `bff_session_manager`.
REVOKE ALL ON FUNCTION public.guest_submit_rsvp_atomic(text, jsonb, jsonb, jsonb, text, integer, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT EXECUTE ON FUNCTION public.guest_submit_rsvp_atomic(text, jsonb, jsonb, jsonb, text, integer, text, text, uuid, text)
  TO guest_access_manager, service_role;

-- Admin RSVP Override RPC: ONLY `authenticated` (AAL2 + `rsvps.manage` checked inside) and `service_role`.
REVOKE ALL ON FUNCTION public.admin_update_guest_response_atomic(uuid, uuid, text, uuid, boolean, text, integer, uuid, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.admin_update_guest_response_atomic(uuid, uuid, text, uuid, boolean, text, integer, uuid, text, text)
  TO authenticated, service_role;
