-- =============================================================================
-- Migration 003: Least-Privilege Grants, Multi-Tenant RLS (AAL2), Public
--                Projection, Security-Invoker Views & Atomic RPCs
-- =============================================================================
-- Security invariants:
--   1. Default-deny: revoke all PUBLIC/anon/authenticated privileges first.
--   2. Mandatory MFA (AAL2) enforced at the database layer for ALL 5 roles
--      (`owner`, `partner`, `planner`, `coordinator`, `viewer`).
--   3. Minimal AAL1 bootstrap allows signed-in users to read ONLY their own
--      `profiles` row and active `wedding_members` row so the app can prompt
--      MFA enrollment/verification.
--   4. Column-level protection on `public.invitations`: `token_hash`,
--      `token_ciphertext`, `token_nonce`, and `key_version` are NEVER granted
--      to `anon` or `authenticated`.
--   5. Public site reads go exclusively through `public.get_public_wedding_site(slug)`,
--      which returns NULL for private weddings (`is_public = false`) and never
--      exposes guests, households, invitations, RSVPs, or audit logs.
--   6. Explicit SELECT, INSERT, UPDATE, and DELETE policies on all 21 tables.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Baseline privilege lockdown (default-deny)
-- -----------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Authorization helper functions in private `app_security` schema
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_security.jwt_aal()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT NULLIF(auth.jwt() ->> 'aal', '');
$$;

CREATE OR REPLACE FUNCTION app_security.is_aal2()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

-- SECURITY DEFINER prevents RLS recursion when querying `wedding_members` from policies.
CREATE OR REPLACE FUNCTION app_security.member_role(p_wedding_id uuid)
RETURNS public.wedding_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT wm.role
    FROM public.wedding_members AS wm
   WHERE wm.wedding_id = p_wedding_id
     AND wm.user_id = auth.uid()
     AND wm.status = 'active'
     AND wm.revoked_at IS NULL
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app_security.has_mfa_access(p_wedding_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT app_security.is_aal2() AND app_security.member_role(p_wedding_id) IS NOT NULL;
$$;

-- Exact 5-role x 8-permission matrix matching `src/domain/permissions.ts`.
CREATE OR REPLACE FUNCTION app_security.has_permission(p_wedding_id uuid, p_permission text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_role public.wedding_role;
BEGIN
  IF NOT app_security.is_aal2() THEN
    RETURN false;
  END IF;

  v_role := app_security.member_role(p_wedding_id);
  IF v_role IS NULL OR v_role = 'viewer' THEN
    RETURN false;
  END IF;

  CASE v_role
    WHEN 'owner' THEN
      RETURN p_permission IN (
        'guests.manage', 'rsvps.manage', 'seating.manage', 'website.edit',
        'communications.send', 'data.export', 'users.manage', 'settings.manage'
      );
    WHEN 'partner' THEN
      RETURN p_permission IN (
        'guests.manage', 'rsvps.manage', 'seating.manage', 'website.edit',
        'communications.send', 'data.export', 'users.manage'
      );
    WHEN 'planner' THEN
      RETURN p_permission IN (
        'guests.manage', 'rsvps.manage', 'seating.manage', 'website.edit',
        'communications.send', 'data.export'
      );
    WHEN 'coordinator' THEN
      RETURN p_permission IN (
        'rsvps.manage', 'seating.manage', 'data.export'
      );
    ELSE
      RETURN false;
  END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION app_security.shares_mfa_wedding_with(p_profile_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_security.is_aal2()
     AND EXISTS (
       SELECT 1
         FROM public.wedding_members AS self_wm
         JOIN public.wedding_members AS other_wm
           ON other_wm.wedding_id = self_wm.wedding_id
        WHERE self_wm.user_id = auth.uid()
          AND self_wm.status = 'active'
          AND self_wm.revoked_at IS NULL
          AND other_wm.user_id = p_profile_id
     );
$$;

CREATE OR REPLACE FUNCTION app_security.is_public_wedding(p_wedding_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.weddings AS w
      JOIN public.wedding_settings AS ws
        ON ws.wedding_id = w.id
     WHERE w.id = p_wedding_id
       AND w.archived_at IS NULL
       AND ws.is_public = true
  );
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_security FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_security.jwt_aal() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_security.is_aal2() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_security.member_role(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_security.has_mfa_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_security.has_permission(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_security.shares_mfa_wedding_with(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_security.is_public_wedding(uuid) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Explicit least-privilege table & column grants for `authenticated`
--    (`anon` receives ZERO direct table grants.)
-- -----------------------------------------------------------------------------
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (full_name, last_active_at) ON public.profiles TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.wedding_members TO authenticated;
GRANT SELECT, UPDATE ON public.weddings TO authenticated;
GRANT SELECT, UPDATE ON public.wedding_settings TO authenticated;
GRANT SELECT, UPDATE ON public.website_content TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.households TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.guests TO authenticated;

-- COLUMN-LEVEL CREDENTIAL PROTECTION on `public.invitations`:
-- `token_hash`, `token_ciphertext`, `token_nonce`, and `key_version` are NEVER
-- granted to `anon` or `authenticated`. Token issuance/rotation and decryption
-- happen exclusively server-side using `service_role`.
GRANT SELECT (
  id,
  wedding_id,
  household_id,
  status,
  sent_at,
  opened_at,
  last_reminder_at,
  expires_at,
  revoked_at,
  revoked_reason,
  replaced_by_invitation_id,
  created_at,
  updated_at
) ON public.invitations TO authenticated;

GRANT UPDATE (
  status,
  sent_at,
  last_reminder_at,
  revoked_at,
  revoked_reason
) ON public.invitations TO authenticated;

GRANT SELECT, INSERT, DELETE ON public.event_invitations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rsvps TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meal_options TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meal_selections TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seating_tables TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seating_assignments TO authenticated;
GRANT SELECT ON public.song_requests TO authenticated;
GRANT SELECT ON public.guest_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.email_templates TO authenticated;
GRANT SELECT, INSERT ON public.email_deliveries TO authenticated;
GRANT SELECT, INSERT ON public.import_jobs TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Enable AND Force Row Level Security on all 21 tables
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  tbl text;
  all_tables text[] := ARRAY[
    'weddings',
    'profiles',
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
  FOREACH tbl IN ARRAY all_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Explicit SELECT / INSERT / UPDATE / DELETE RLS policies per table
-- -----------------------------------------------------------------------------

-- 5.1 profiles (AAL1 self-read/update for MFA onboarding + AAL2 co-members)
CREATE POLICY profiles_select ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR app_security.shares_mfa_wedding_with(id));

CREATE POLICY profiles_insert_deny ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY profiles_update_self ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

CREATE POLICY profiles_delete_deny ON public.profiles
  FOR DELETE TO authenticated
  USING (false);

-- 5.2 wedding_members (AAL1 self-read of active membership; AAL2 wedding-scoped reads/writes)
CREATE POLICY wedding_members_select ON public.wedding_members
  FOR SELECT TO authenticated
  USING (
    (user_id = auth.uid() AND status = 'active' AND revoked_at IS NULL)
    OR app_security.has_mfa_access(wedding_id)
  );

CREATE POLICY wedding_members_insert ON public.wedding_members
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'users.manage'));

CREATE POLICY wedding_members_update ON public.wedding_members
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'users.manage'))
  WITH CHECK (app_security.has_permission(wedding_id, 'users.manage'));

CREATE POLICY wedding_members_delete ON public.wedding_members
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'users.manage'));

-- 5.3 weddings
CREATE POLICY weddings_select ON public.weddings
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(id));

CREATE POLICY weddings_insert_deny ON public.weddings
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY weddings_update ON public.weddings
  FOR UPDATE TO authenticated
  USING (
    app_security.has_permission(id, 'website.edit')
    OR app_security.has_permission(id, 'settings.manage')
  )
  WITH CHECK (
    app_security.has_permission(id, 'website.edit')
    OR app_security.has_permission(id, 'settings.manage')
  );

CREATE POLICY weddings_delete_deny ON public.weddings
  FOR DELETE TO authenticated
  USING (false);

-- 5.4 wedding_settings (owner-only sensitive columns enforced by trigger 002)
CREATE POLICY wedding_settings_select ON public.wedding_settings
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY wedding_settings_insert_deny ON public.wedding_settings
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY wedding_settings_update ON public.wedding_settings
  FOR UPDATE TO authenticated
  USING (
    app_security.has_permission(wedding_id, 'settings.manage')
    OR app_security.has_permission(wedding_id, 'website.edit')
  )
  WITH CHECK (
    app_security.has_permission(wedding_id, 'settings.manage')
    OR app_security.has_permission(wedding_id, 'website.edit')
  );

CREATE POLICY wedding_settings_delete_deny ON public.wedding_settings
  FOR DELETE TO authenticated
  USING (false);

-- 5.5 website_content
CREATE POLICY website_content_select ON public.website_content
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY website_content_insert_deny ON public.website_content
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY website_content_update ON public.website_content
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'website.edit'))
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY website_content_delete_deny ON public.website_content
  FOR DELETE TO authenticated
  USING (false);

-- 5.6 events
CREATE POLICY events_select ON public.events
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY events_insert ON public.events
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY events_update ON public.events
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'website.edit'))
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY events_delete ON public.events
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'website.edit'));

-- 5.7 households (no hard DELETE for authenticated)
CREATE POLICY households_select ON public.households
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY households_insert ON public.households
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'guests.manage'));

CREATE POLICY households_update ON public.households
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'guests.manage'))
  WITH CHECK (app_security.has_permission(wedding_id, 'guests.manage'));

CREATE POLICY households_delete_deny ON public.households
  FOR DELETE TO authenticated
  USING (false);

-- 5.8 guests (no hard DELETE for authenticated; soft archive via `archived_at`)
CREATE POLICY guests_select ON public.guests
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY guests_insert ON public.guests
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'guests.manage'));

CREATE POLICY guests_update ON public.guests
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'guests.manage'))
  WITH CHECK (app_security.has_permission(wedding_id, 'guests.manage'));

CREATE POLICY guests_delete_deny ON public.guests
  FOR DELETE TO authenticated
  USING (false);

-- 5.9 invitations (credential columns blocked via column grants; INSERT/DELETE via service_role only)
CREATE POLICY invitations_select ON public.invitations
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY invitations_insert_deny ON public.invitations
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY invitations_update ON public.invitations
  FOR UPDATE TO authenticated
  USING (
    app_security.has_permission(wedding_id, 'guests.manage')
    OR app_security.has_permission(wedding_id, 'communications.send')
  )
  WITH CHECK (
    app_security.has_permission(wedding_id, 'guests.manage')
    OR app_security.has_permission(wedding_id, 'communications.send')
  );

CREATE POLICY invitations_delete_deny ON public.invitations
  FOR DELETE TO authenticated
  USING (false);

-- 5.10 event_invitations
CREATE POLICY event_invitations_select ON public.event_invitations
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY event_invitations_insert ON public.event_invitations
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'guests.manage'));

CREATE POLICY event_invitations_update_deny ON public.event_invitations
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY event_invitations_delete ON public.event_invitations
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'guests.manage'));

-- 5.11 rsvps
CREATE POLICY rsvps_select ON public.rsvps
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY rsvps_insert ON public.rsvps
  FOR INSERT TO authenticated
  WITH CHECK (
    app_security.has_permission(wedding_id, 'rsvps.manage')
    AND updated_by_actor = 'team'
  );

CREATE POLICY rsvps_update ON public.rsvps
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'rsvps.manage'))
  WITH CHECK (
    app_security.has_permission(wedding_id, 'rsvps.manage')
    AND updated_by_actor = 'team'
  );

CREATE POLICY rsvps_delete_deny ON public.rsvps
  FOR DELETE TO authenticated
  USING (false);

-- 5.12 meal_options
CREATE POLICY meal_options_select ON public.meal_options
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY meal_options_insert ON public.meal_options
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY meal_options_update ON public.meal_options
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'website.edit'))
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY meal_options_delete ON public.meal_options
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'website.edit'));

-- 5.13 meal_selections
CREATE POLICY meal_selections_select ON public.meal_selections
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY meal_selections_insert ON public.meal_selections
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'rsvps.manage'));

CREATE POLICY meal_selections_update ON public.meal_selections
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'rsvps.manage'))
  WITH CHECK (app_security.has_permission(wedding_id, 'rsvps.manage'));

CREATE POLICY meal_selections_delete ON public.meal_selections
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'rsvps.manage'));

-- 5.14 seating_tables
CREATE POLICY seating_tables_select ON public.seating_tables
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY seating_tables_insert ON public.seating_tables
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'seating.manage'));

CREATE POLICY seating_tables_update ON public.seating_tables
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'seating.manage'))
  WITH CHECK (app_security.has_permission(wedding_id, 'seating.manage'));

CREATE POLICY seating_tables_delete ON public.seating_tables
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'seating.manage'));

-- 5.15 seating_assignments
CREATE POLICY seating_assignments_select ON public.seating_assignments
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY seating_assignments_insert ON public.seating_assignments
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'seating.manage'));

CREATE POLICY seating_assignments_update ON public.seating_assignments
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'seating.manage'))
  WITH CHECK (app_security.has_permission(wedding_id, 'seating.manage'));

CREATE POLICY seating_assignments_delete ON public.seating_assignments
  FOR DELETE TO authenticated
  USING (app_security.has_permission(wedding_id, 'seating.manage'));

-- 5.16 song_requests (read-only for team; guest writes happen via server BFF transaction)
CREATE POLICY song_requests_select ON public.song_requests
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY song_requests_insert_deny ON public.song_requests
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY song_requests_update_deny ON public.song_requests
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY song_requests_delete_deny ON public.song_requests
  FOR DELETE TO authenticated
  USING (false);

-- 5.17 guest_messages (read-only for team; guest writes happen via server BFF transaction)
CREATE POLICY guest_messages_select ON public.guest_messages
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY guest_messages_insert_deny ON public.guest_messages
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY guest_messages_update_deny ON public.guest_messages
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY guest_messages_delete_deny ON public.guest_messages
  FOR DELETE TO authenticated
  USING (false);

-- 5.18 email_templates
CREATE POLICY email_templates_select ON public.email_templates
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY email_templates_insert ON public.email_templates
  FOR INSERT TO authenticated
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY email_templates_update ON public.email_templates
  FOR UPDATE TO authenticated
  USING (app_security.has_permission(wedding_id, 'website.edit'))
  WITH CHECK (app_security.has_permission(wedding_id, 'website.edit'));

CREATE POLICY email_templates_delete_deny ON public.email_templates
  FOR DELETE TO authenticated
  USING (false);

-- 5.19 email_deliveries (queue via communications.send; webhook updates via service_role)
CREATE POLICY email_deliveries_select ON public.email_deliveries
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY email_deliveries_insert ON public.email_deliveries
  FOR INSERT TO authenticated
  WITH CHECK (
    app_security.has_permission(wedding_id, 'communications.send')
    AND created_by = auth.uid()
  );

CREATE POLICY email_deliveries_update_deny ON public.email_deliveries
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY email_deliveries_delete_deny ON public.email_deliveries
  FOR DELETE TO authenticated
  USING (false);

-- 5.20 import_jobs
CREATE POLICY import_jobs_select ON public.import_jobs
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY import_jobs_insert ON public.import_jobs
  FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND (
      (job_kind = 'guest_import' AND app_security.has_permission(wedding_id, 'guests.manage'))
      OR (job_kind = 'data_export' AND app_security.has_permission(wedding_id, 'data.export'))
    )
  );

CREATE POLICY import_jobs_update_deny ON public.import_jobs
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY import_jobs_delete_deny ON public.import_jobs
  FOR DELETE TO authenticated
  USING (false);

-- 5.21 audit_logs (append-only; viewers cannot write; UPDATE/DELETE always denied)
CREATE POLICY audit_logs_select ON public.audit_logs
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY audit_logs_insert ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    app_security.has_mfa_access(wedding_id)
    AND app_security.member_role(wedding_id) <> 'viewer'
    AND actor_kind = 'user'
    AND actor_id = auth.uid()
  );

CREATE POLICY audit_logs_update_deny ON public.audit_logs
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY audit_logs_delete_deny ON public.audit_logs
  FOR DELETE TO authenticated
  USING (false);

-- -----------------------------------------------------------------------------
-- 6. Restricted Public Wedding Site Projection (Approved Decision #6)
-- -----------------------------------------------------------------------------
-- Returns strictly non-private presentation fields ONLY when `is_public = true`
-- and `archived_at IS NULL`. Returns NULL for private or unknown slugs so
-- private weddings cannot be enumerated or scraped.
CREATE OR REPLACE FUNCTION public.get_public_wedding_site(p_slug text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF p_slug IS NULL OR btrim(p_slug) = '' THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
    'wedding', jsonb_build_object(
      'id', w.id,
      'slug', w.slug,
      'partnerOneFirstName', w.partner_one_first_name,
      'partnerOneLastName', w.partner_one_last_name,
      'partnerTwoFirstName', w.partner_two_first_name,
      'partnerTwoLastName', w.partner_two_last_name,
      'monogramOne', w.monogram_one,
      'monogramTwo', w.monogram_two,
      'city', w.city,
      'region', w.region,
      'country', w.country,
      'timeZone', w.time_zone,
      'timeZoneLabel', w.time_zone_label,
      'version', w.version
    ),
    'rsvpPolicy', jsonb_build_object(
      'deadline', ws.rsvp_deadline,
      'editableUntil', ws.rsvp_editable_until,
      'maxDietaryLength', ws.max_dietary_length,
      'maxSongTitleLength', ws.max_song_title_length,
      'maxSongArtistLength', ws.max_song_artist_length,
      'maxMessageLength', ws.max_message_length,
      'maxPlusOneNameLength', ws.max_plus_one_name_length
    ),
    'content', COALESCE(wc.content, '{}'::jsonb),
    'events', COALESCE(
      (
        SELECT jsonb_agg(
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
        )
        FROM public.events AS e
        WHERE e.wedding_id = w.id
      ),
      '[]'::jsonb
    ),
    'meals', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', m.id,
            'label', m.label,
            'description', m.description,
            'category', m.category,
            'childrenOnly', m.children_only
          )
          ORDER BY m.sort_order ASC, m.label ASC
        )
        FROM public.meal_options AS m
        WHERE m.wedding_id = w.id
          AND m.active = true
      ),
      '[]'::jsonb
    )
  )
  INTO v_result
  FROM public.weddings AS w
  JOIN public.wedding_settings AS ws
    ON ws.wedding_id = w.id
  LEFT JOIN public.website_content AS wc
    ON wc.wedding_id = w.id
  WHERE lower(w.slug) = lower(btrim(p_slug))
    AND w.archived_at IS NULL
    AND ws.is_public = true;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_public_wedding_site(text) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. Dashboard summary views (`security_invoker = true` respects caller RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_dashboard_stats
WITH (security_invoker = true) AS
SELECT
  w.id AS wedding_id,
  (SELECT COUNT(*) FROM public.households h WHERE h.wedding_id = w.id) AS total_households,
  (SELECT COUNT(*) FROM public.guests g WHERE g.wedding_id = w.id AND g.archived_at IS NULL) AS total_guests,
  (SELECT COUNT(DISTINCT r.guest_id) FROM public.rsvps r WHERE r.wedding_id = w.id AND r.status = 'attending') AS attending_guests,
  (
    SELECT COUNT(*)
    FROM public.guests g
    WHERE g.wedding_id = w.id
      AND g.archived_at IS NULL
      AND EXISTS (SELECT 1 FROM public.rsvps r WHERE r.wedding_id = w.id AND r.guest_id = g.id AND r.status = 'declined')
      AND NOT EXISTS (SELECT 1 FROM public.rsvps r WHERE r.wedding_id = w.id AND r.guest_id = g.id AND r.status = 'attending')
  ) AS declined_guests,
  (SELECT COUNT(*) FROM public.seating_assignments sa WHERE sa.wedding_id = w.id) AS seated_guests,
  (SELECT COUNT(*) FROM public.song_requests sr WHERE sr.wedding_id = w.id) AS song_request_count,
  (SELECT COUNT(*) FROM public.guest_messages gm WHERE gm.wedding_id = w.id) AS guest_message_count
FROM public.weddings AS w;

CREATE OR REPLACE VIEW public.v_meal_summary
WITH (security_invoker = true) AS
SELECT
  mo.wedding_id,
  mo.id AS meal_option_id,
  mo.label,
  mo.description,
  mo.category,
  mo.children_only,
  mo.active,
  mo.sort_order,
  COUNT(ms.id) AS selection_count
FROM public.meal_options AS mo
LEFT JOIN public.meal_selections AS ms
  ON ms.wedding_id = mo.wedding_id
 AND ms.meal_option_id = mo.id
GROUP BY mo.wedding_id, mo.id;

CREATE OR REPLACE VIEW public.v_song_request_counts
WITH (security_invoker = true) AS
SELECT
  sr.wedding_id,
  lower(btrim(sr.title)) AS normalized_title,
  lower(btrim(sr.artist)) AS normalized_artist,
  MIN(sr.title) AS display_title,
  MIN(sr.artist) AS display_artist,
  COUNT(*) AS request_count
FROM public.song_requests AS sr
GROUP BY sr.wedding_id, lower(btrim(sr.title)), lower(btrim(sr.artist));

GRANT SELECT ON public.v_dashboard_stats TO authenticated, service_role;
GRANT SELECT ON public.v_meal_summary TO authenticated, service_role;
GRANT SELECT ON public.v_song_request_counts TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Atomic `SECURITY INVOKER` transactional RPC helpers
-- -----------------------------------------------------------------------------

-- 8.1 Atomically toggle `households.plus_one_allowed`, protecting confirmed plus-ones.
CREATE OR REPLACE FUNCTION public.set_household_plus_one(
  p_wedding_id uuid,
  p_household_id uuid,
  p_allowed boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_confirmed_count integer;
  v_archived_count integer := 0;
BEGIN
  PERFORM 1
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = p_household_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household not found or access denied'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF p_allowed = false THEN
    SELECT COUNT(*)
      INTO v_confirmed_count
      FROM public.guests AS g
      JOIN public.rsvps AS r
        ON r.wedding_id = g.wedding_id
       AND r.guest_id = g.id
     WHERE g.wedding_id = p_wedding_id
       AND g.household_id = p_household_id
       AND g.plus_one_of IS NOT NULL
       AND g.archived_at IS NULL
       AND r.status = 'attending';

    IF v_confirmed_count > 0 THEN
      RAISE EXCEPTION 'Cannot revoke plus-one permission while a named plus-one has confirmed attendance'
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.guests
       SET archived_at = now()
     WHERE wedding_id = p_wedding_id
       AND household_id = p_household_id
       AND plus_one_of IS NOT NULL
       AND archived_at IS NULL;

    GET DIAGNOSTICS v_archived_count = ROW_COUNT;
  END IF;

  UPDATE public.households
     SET plus_one_allowed = p_allowed
   WHERE wedding_id = p_wedding_id
     AND id = p_household_id;

  RETURN jsonb_build_object(
    'household_id', p_household_id,
    'plus_one_allowed', p_allowed,
    'archived_plus_ones', v_archived_count
  );
END;
$$;

-- 8.2 Atomically reassign or clear selections before deleting an in-use meal option.
CREATE OR REPLACE FUNCTION public.reassign_and_delete_meal_option(
  p_wedding_id uuid,
  p_meal_option_id uuid,
  p_reassign_to uuid DEFAULT NULL,
  p_clear_selections boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_in_use integer;
  v_target_active boolean;
  v_rsvp_ids uuid[];
BEGIN
  PERFORM 1
    FROM public.meal_options
   WHERE wedding_id = p_wedding_id
     AND id = p_meal_option_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meal option not found or access denied'
      USING ERRCODE = 'no_data_found';
  END IF;

  SELECT COUNT(*), COALESCE(array_agg(rsvp_id), '{}'::uuid[])
    INTO v_in_use, v_rsvp_ids
    FROM public.meal_selections
   WHERE wedding_id = p_wedding_id
     AND meal_option_id = p_meal_option_id;

  IF v_in_use > 0 THEN
    IF p_reassign_to IS NOT NULL THEN
      IF p_reassign_to = p_meal_option_id THEN
        RAISE EXCEPTION 'Target meal option must differ from the option being deleted'
          USING ERRCODE = 'check_violation';
      END IF;

      SELECT active
        INTO v_target_active
        FROM public.meal_options
       WHERE wedding_id = p_wedding_id
         AND id = p_reassign_to;

      IF NOT FOUND OR NOT v_target_active THEN
        RAISE EXCEPTION 'Target reassignment meal option must exist and be active in the same wedding'
          USING ERRCODE = 'check_violation';
      END IF;

      UPDATE public.meal_selections
         SET meal_option_id = p_reassign_to
       WHERE wedding_id = p_wedding_id
         AND meal_option_id = p_meal_option_id;
    ELSIF p_clear_selections THEN
      DELETE FROM public.meal_selections
       WHERE wedding_id = p_wedding_id
         AND meal_option_id = p_meal_option_id;
    ELSE
      RAISE EXCEPTION 'Meal option is currently selected by % guest(s); deactivate it, reassign selections, or explicitly clear selections', v_in_use
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.rsvps
       SET revision = revision + 1,
           updated_by_actor = 'team'
     WHERE wedding_id = p_wedding_id
       AND id = ANY(v_rsvp_ids);
  END IF;

  DELETE FROM public.meal_options
   WHERE wedding_id = p_wedding_id
     AND id = p_meal_option_id;

  RETURN v_in_use;
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_household_plus_one(uuid, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reassign_and_delete_meal_option(uuid, uuid, uuid, boolean) TO authenticated, service_role;
