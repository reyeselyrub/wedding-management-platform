-- =============================================================================
-- Migration 008: Phase 4B Secure Personalized Invitations & Guest Access Sessions
-- =============================================================================
-- Architecture & Security Invariants:
--   1. Reuses `public.invitations` (SHA-256 `token_hash`, AES-256-GCM
--      `token_ciphertext`, unique 96-bit `token_nonce`, `key_version`, partial
--      unique index enforcing at most ONE active invitation per household).
--   2. Preserves strict column-level credential protection: `anon` and
--      `authenticated` NEVER gain SELECT/INSERT/UPDATE on `token_hash`,
--      `token_ciphertext`, `token_nonce`, or `key_version`.
--   3. Enforces immutable invitation credentials and irreversible revocation
--      via trigger (`app_security.enforce_invitation_lifecycle_rules`).
--   4. Introduces dedicated least-privilege PostgreSQL role `guest_access_manager`
--      and private server-managed session table `app_security.guest_sessions`,
--      completely isolated from administrative `app_security.bff_sessions` and
--      `bff_session_manager`. Zero `service_role` usage for guest authorization.
--   5. Automatically revokes all active guest sessions in the same ACID
--      transaction whenever an invitation is revoked or rotated.
--   6. Evaluates live household membership, wedding status, expiration, and
--      revocation on every guest session validation (no stale snapshots).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Dedicated narrowly scoped guest-access role (`guest_access_manager`)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guest_access_manager') THEN
    CREATE ROLE guest_access_manager NOLOGIN NOINHERIT;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    GRANT guest_access_manager TO authenticator;
  END IF;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM guest_access_manager;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM guest_access_manager;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM guest_access_manager;
GRANT USAGE ON SCHEMA public TO guest_access_manager;

-- -----------------------------------------------------------------------------
-- 2. Additive invitation lifecycle columns, status constraint & trigger
-- -----------------------------------------------------------------------------
ALTER TABLE public.invitations
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_accessed_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_count integer NOT NULL DEFAULT 0 CHECK (access_count >= 0),
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN IF NOT EXISTS delivery_mode text CHECK (delivery_mode IS NULL OR delivery_mode IN ('manual_link', 'local_mailpit', 'resend'));

-- Expand `status` CHECK cleanly to include explicit `revoked` and `replaced` states
-- alongside all existing statuses.
ALTER TABLE public.invitations DROP CONSTRAINT IF EXISTS invitations_status_check;
ALTER TABLE public.invitations
  ADD CONSTRAINT invitations_status_check
  CHECK (status IN (
    'not_sent',
    'sent',
    'opened',
    'rsvp_complete',
    'declined',
    'delivery_failed',
    'revoked',
    'replaced'
  ));

CREATE INDEX IF NOT EXISTS invitations_wedding_household_created_idx
  ON public.invitations (wedding_id, household_id, created_at DESC);

CREATE INDEX IF NOT EXISTS invitations_wedding_expires_idx
  ON public.invitations (wedding_id, expires_at)
  WHERE revoked_at IS NULL;

-- Safe non-credential SELECT grants for the newly added metadata columns only.
GRANT SELECT (
  created_by_user_id,
  last_accessed_at,
  access_count,
  version,
  delivery_mode
) ON public.invitations TO authenticated;

-- Enforce immutable credentials and irreversible revocation on `public.invitations`.
CREATE OR REPLACE FUNCTION app_security.enforce_invitation_lifecycle_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.wedding_id IS DISTINCT FROM OLD.wedding_id
     OR NEW.household_id IS DISTINCT FROM OLD.household_id
     OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.token_ciphertext IS DISTINCT FROM OLD.token_ciphertext
     OR NEW.token_nonce IS DISTINCT FROM OLD.token_nonce
     OR NEW.key_version IS DISTINCT FROM OLD.key_version THEN
    RAISE EXCEPTION 'Invitation credentials and tenant ownership are immutable; rotate to issue a new token.'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.revoked_at IS NOT NULL THEN
    IF NEW.revoked_at IS NULL OR NEW.status NOT IN ('revoked', 'replaced') THEN
      RAISE EXCEPTION 'A revoked or replaced invitation cannot become active again.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.status IN ('revoked', 'replaced') AND NEW.revoked_at IS NULL THEN
    NEW.revoked_at := now();
  END IF;

  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invitations_lifecycle_rules_trg ON public.invitations;
CREATE TRIGGER invitations_lifecycle_rules_trg
  BEFORE UPDATE ON public.invitations
  FOR EACH ROW
  EXECUTE FUNCTION app_security.enforce_invitation_lifecycle_rules();

-- -----------------------------------------------------------------------------
-- 3. Private guest access session store (`app_security.guest_sessions`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_security.guest_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 32-byte SHA-256 digest of the opaque 256-bit CSPRNG guest cookie ID.
  session_id_hash bytea NOT NULL UNIQUE CHECK (octet_length(session_id_hash) = 32),
  -- 32-byte SHA-256 digest of the guest-session-bound CSRF token.
  csrf_token_hash bytea NOT NULL CHECK (octet_length(csrf_token_hash) = 32),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE CASCADE,
  household_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_accessed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IS NULL OR char_length(revoked_reason) <= 120),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE CASCADE,
  FOREIGN KEY (wedding_id, invitation_id) REFERENCES public.invitations(wedding_id, id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS guest_sessions_invitation_active_idx
  ON app_security.guest_sessions (invitation_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS guest_sessions_expiry_idx
  ON app_security.guest_sessions (expires_at);

ALTER TABLE app_security.guest_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.guest_sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.guest_sessions
  FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

-- Immediately revoke all active guest sessions whenever an invitation is revoked or replaced.
CREATE OR REPLACE FUNCTION app_security.cascade_invitation_revocation_to_guest_sessions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    UPDATE app_security.guest_sessions
       SET revoked_at = now(),
           revoked_reason = COALESCE(NEW.revoked_reason, 'invitation_revoked')
     WHERE invitation_id = NEW.id
       AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invitations_cascade_guest_sessions_trg ON public.invitations;
CREATE TRIGGER invitations_cascade_guest_sessions_trg
  AFTER UPDATE OF revoked_at ON public.invitations
  FOR EACH ROW
  EXECUTE FUNCTION app_security.cascade_invitation_revocation_to_guest_sessions();

-- -----------------------------------------------------------------------------
-- 4. Administrative Invitation RPCs (`SECURITY DEFINER`, explicit AAL2 + RBAC)
--    Credential columns remain inaccessible to direct `authenticated` queries.
-- -----------------------------------------------------------------------------

-- 4.1 Create a new invitation for an eligible household (at most one active per household).
CREATE OR REPLACE FUNCTION public.create_household_invitation(
  p_wedding_id uuid,
  p_household_id uuid,
  p_token_hash_hex text,
  p_token_ciphertext_b64 text,
  p_token_nonce_b64 text,
  p_key_version smallint,
  p_expires_at timestamptz,
  p_actor_name text DEFAULT 'Team member',
  p_invitation_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hh public.households%ROWTYPE;
  v_active_guests integer;
  v_inv public.invitations%ROWTYPE;
  v_token_hash bytea;
  v_ciphertext bytea;
  v_nonce bytea;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing permission guests.manage for this wedding.'
      USING ERRCODE = '42501';
  END IF;

  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'Invitation expiration must be in the future.'
      USING ERRCODE = '23514';
  END IF;

  v_token_hash := decode(p_token_hash_hex, 'hex');
  v_ciphertext := decode(p_token_ciphertext_b64, 'base64');
  v_nonce := decode(p_token_nonce_b64, 'base64');

  -- Lock household row to serialize concurrent invitation generation and household updates.
  SELECT * INTO v_hh
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = p_household_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household was not found in this wedding.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*)::integer INTO v_active_guests
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND household_id = p_household_id
     AND archived_at IS NULL
     AND plus_one_of IS NULL;

  IF v_active_guests < 1 THEN
    RAISE EXCEPTION 'Household must have at least one active guest before generating an invitation.'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.invitations (
    id,
    wedding_id,
    household_id,
    token_hash,
    token_ciphertext,
    token_nonce,
    key_version,
    status,
    expires_at,
    created_by_user_id,
    delivery_mode
  )
  VALUES (
    COALESCE(p_invitation_id, gen_random_uuid()),
    p_wedding_id,
    p_household_id,
    v_token_hash,
    v_ciphertext,
    v_nonce,
    p_key_version,
    'not_sent',
    p_expires_at,
    auth.uid(),
    'manual_link'
  )
  RETURNING * INTO v_inv;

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
    'invitation.created',
    'user',
    auth.uid(),
    COALESCE(NULLIF(btrim(p_actor_name), ''), 'Team member'),
    p_household_id,
    v_inv.id,
    format('Generated invitation for %s', v_hh.name),
    jsonb_build_object(
      'keyVersion', v_inv.key_version,
      'expiresAt', v_inv.expires_at
    )
  );

  RETURN jsonb_build_object(
    'id', v_inv.id,
    'householdId', v_inv.household_id,
    'status', v_inv.status,
    'expiresAt', v_inv.expires_at,
    'createdAt', v_inv.created_at,
    'version', v_inv.version
  );
END;
$$;

-- 4.2 Authorized retrieval of encrypted invitation credential for stable link copying.
--     Explicitly requires `guests.manage` OR `communications.send` (NEVER granted to `viewer` or `coordinator`).
CREATE OR REPLACE FUNCTION public.retrieve_invitation_credential(
  p_wedding_id uuid,
  p_invitation_id uuid,
  p_actor_name text DEFAULT 'Team member'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_hh_name text;
BEGIN
  IF NOT (
    app_security.has_permission(p_wedding_id, 'guests.manage')
    OR app_security.has_permission(p_wedding_id, 'communications.send')
  ) THEN
    RAISE EXCEPTION 'Your role is not authorized to retrieve usable invitation links.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
    FROM public.invitations
   WHERE wedding_id = p_wedding_id
     AND id = p_invitation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation was not found in this wedding.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot retrieve link for a revoked or replaced invitation.'
      USING ERRCODE = '23514';
  END IF;

  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'Cannot retrieve link for an expired invitation.'
      USING ERRCODE = '23514';
  END IF;

  SELECT name INTO v_hh_name
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = v_inv.household_id;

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
    'invitation.link_retrieved',
    'user',
    auth.uid(),
    COALESCE(NULLIF(btrim(p_actor_name), ''), 'Team member'),
    v_inv.household_id,
    v_inv.id,
    format('Retrieved invitation link for %s', COALESCE(v_hh_name, 'household')),
    jsonb_build_object('keyVersion', v_inv.key_version)
  );

  RETURN jsonb_build_object(
    'id', v_inv.id,
    'weddingId', v_inv.wedding_id,
    'householdId', v_inv.household_id,
    'status', v_inv.status,
    'expiresAt', v_inv.expires_at,
    'keyVersion', v_inv.key_version,
    'tokenCiphertextB64', replace(encode(v_inv.token_ciphertext, 'base64'), E'\n', ''),
    'tokenNonceB64', replace(encode(v_inv.token_nonce, 'base64'), E'\n', '')
  );
END;
$$;

-- 4.3 Atomic invitation revocation (+ immediate guest session invalidation via trigger).
CREATE OR REPLACE FUNCTION public.revoke_household_invitation(
  p_wedding_id uuid,
  p_invitation_id uuid,
  p_reason text DEFAULT 'Revoked by team',
  p_actor_name text DEFAULT 'Team member'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_hh_name text;
  v_clean_reason text;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing permission guests.manage for this wedding.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
    FROM public.invitations
   WHERE wedding_id = p_wedding_id
     AND id = p_invitation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation was not found in this wedding.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been revoked or replaced.'
      USING ERRCODE = '23514';
  END IF;

  v_clean_reason := COALESCE(NULLIF(btrim(p_reason), ''), 'Revoked by team');

  UPDATE public.invitations
     SET status = 'revoked',
         revoked_at = now(),
         revoked_reason = left(v_clean_reason, 240)
   WHERE wedding_id = p_wedding_id
     AND id = p_invitation_id
  RETURNING * INTO v_inv;

  SELECT name INTO v_hh_name
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = v_inv.household_id;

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
    'invitation.revoked',
    'user',
    auth.uid(),
    COALESCE(NULLIF(btrim(p_actor_name), ''), 'Team member'),
    v_inv.household_id,
    v_inv.id,
    format('Revoked invitation for %s', COALESCE(v_hh_name, 'household')),
    jsonb_build_object('reason', v_inv.revoked_reason)
  );

  RETURN jsonb_build_object(
    'id', v_inv.id,
    'householdId', v_inv.household_id,
    'status', v_inv.status,
    'revokedAt', v_inv.revoked_at,
    'revokedReason', v_inv.revoked_reason
  );
END;
$$;

-- 4.4 Atomic invitation rotation / replacement with household row lock.
CREATE OR REPLACE FUNCTION public.rotate_household_invitation(
  p_wedding_id uuid,
  p_invitation_id uuid,
  p_token_hash_hex text,
  p_token_ciphertext_b64 text,
  p_token_nonce_b64 text,
  p_key_version smallint,
  p_expires_at timestamptz,
  p_reason text DEFAULT 'Rotated by team',
  p_actor_name text DEFAULT 'Team member',
  p_new_invitation_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old public.invitations%ROWTYPE;
  v_new public.invitations%ROWTYPE;
  v_hh public.households%ROWTYPE;
  v_active_guests integer;
  v_clean_reason text;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'guests.manage') THEN
    RAISE EXCEPTION 'Missing permission guests.manage for this wedding.'
      USING ERRCODE = '42501';
  END IF;

  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'New invitation expiration must be in the future.'
      USING ERRCODE = '23514';
  END IF;

  -- First locate old invitation to find household_id, then lock household + invitation in deterministic order.
  SELECT * INTO v_old
    FROM public.invitations
   WHERE wedding_id = p_wedding_id
     AND id = p_invitation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation was not found in this wedding.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_hh
    FROM public.households
   WHERE wedding_id = p_wedding_id
     AND id = v_old.household_id
   FOR UPDATE;

  SELECT * INTO v_old
    FROM public.invitations
   WHERE wedding_id = p_wedding_id
     AND id = p_invitation_id
   FOR UPDATE;

  IF v_old.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot rotate an invitation that has already been revoked or replaced.'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer INTO v_active_guests
    FROM public.guests
   WHERE wedding_id = p_wedding_id
     AND household_id = v_old.household_id
     AND archived_at IS NULL
     AND plus_one_of IS NULL;

  IF v_active_guests < 1 THEN
    RAISE EXCEPTION 'Household has no active guests eligible for a replacement invitation.'
      USING ERRCODE = '23514';
  END IF;

  v_clean_reason := COALESCE(NULLIF(btrim(p_reason), ''), 'Rotated by team');

  -- 1. Mark old invitation replaced/revoked (releases partial unique index & revokes active guest sessions).
  UPDATE public.invitations
     SET status = 'replaced',
         revoked_at = now(),
         revoked_reason = left(v_clean_reason, 240)
   WHERE wedding_id = p_wedding_id
     AND id = v_old.id;

  -- 2. Issue brand-new replacement invitation.
  INSERT INTO public.invitations (
    id,
    wedding_id,
    household_id,
    token_hash,
    token_ciphertext,
    token_nonce,
    key_version,
    status,
    expires_at,
    created_by_user_id,
    delivery_mode
  )
  VALUES (
    COALESCE(p_new_invitation_id, gen_random_uuid()),
    p_wedding_id,
    v_old.household_id,
    decode(p_token_hash_hex, 'hex'),
    decode(p_token_ciphertext_b64, 'base64'),
    decode(p_token_nonce_b64, 'base64'),
    p_key_version,
    'not_sent',
    p_expires_at,
    auth.uid(),
    'manual_link'
  )
  RETURNING * INTO v_new;

  -- 3. Link replacement pointer on old invitation.
  UPDATE public.invitations
     SET replaced_by_invitation_id = v_new.id
   WHERE wedding_id = p_wedding_id
     AND id = v_old.id;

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
    'invitation.rotated',
    'user',
    auth.uid(),
    COALESCE(NULLIF(btrim(p_actor_name), ''), 'Team member'),
    v_old.household_id,
    v_new.id,
    format('Replaced invitation link for %s', v_hh.name),
    jsonb_build_object(
      'previousInvitationId', v_old.id,
      'newInvitationId', v_new.id,
      'reason', v_clean_reason,
      'keyVersion', v_new.key_version,
      'expiresAt', v_new.expires_at
    )
  );

  RETURN jsonb_build_object(
    'previousInvitationId', v_old.id,
    'invitation', jsonb_build_object(
      'id', v_new.id,
      'householdId', v_new.household_id,
      'status', v_new.status,
      'expiresAt', v_new.expires_at,
      'createdAt', v_new.created_at,
      'version', v_new.version
    )
  );
END;
$$;

-- 4.5 Record authorized invitation delivery / local test dispatch cleanly.
CREATE OR REPLACE FUNCTION public.record_invitation_delivery(
  p_wedding_id uuid,
  p_invitation_id uuid,
  p_delivery_mode text,
  p_succeeded boolean,
  p_summary text,
  p_actor_name text DEFAULT 'Team member'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_evt_id uuid;
  v_now timestamptz := now();
  v_event_type text;
  v_next_status text;
BEGIN
  IF NOT app_security.has_permission(p_wedding_id, 'communications.send') THEN
    RAISE EXCEPTION 'Missing permission communications.send for this wedding.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
    FROM public.invitations
   WHERE wedding_id = p_wedding_id
     AND id = p_invitation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation was not found in this wedding.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.revoked_at IS NOT NULL OR v_inv.expires_at <= v_now THEN
    RAISE EXCEPTION 'Cannot send an expired or revoked invitation.'
      USING ERRCODE = '23514';
  END IF;

  IF p_succeeded THEN
    v_event_type := CASE WHEN v_inv.sent_at IS NULL THEN 'invitation.sent' ELSE 'invitation.resent' END;
    v_next_status := CASE
      WHEN v_inv.status IN ('not_sent', 'delivery_failed') THEN 'sent'
      ELSE v_inv.status
    END;
    UPDATE public.invitations
       SET status = v_next_status,
           sent_at = COALESCE(sent_at, v_now),
           last_reminder_at = CASE WHEN sent_at IS NOT NULL THEN v_now ELSE last_reminder_at END,
           delivery_mode = p_delivery_mode
     WHERE wedding_id = p_wedding_id
       AND id = p_invitation_id
    RETURNING * INTO v_inv;
  ELSE
    v_event_type := 'invitation.delivery_failed';
    UPDATE public.invitations
       SET status = CASE WHEN status IN ('not_sent', 'sent') THEN 'delivery_failed' ELSE status END,
           delivery_mode = p_delivery_mode
     WHERE wedding_id = p_wedding_id
       AND id = p_invitation_id
    RETURNING * INTO v_inv;
  END IF;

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
    v_event_type,
    'user',
    auth.uid(),
    COALESCE(NULLIF(btrim(p_actor_name), ''), 'Team member'),
    v_inv.household_id,
    v_inv.id,
    COALESCE(NULLIF(btrim(p_summary), ''), 'Invitation delivery recorded'),
    jsonb_build_object('deliveryMode', p_delivery_mode, 'succeeded', p_succeeded)
  )
  RETURNING id INTO v_evt_id;

  RETURN jsonb_build_object(
    'eventId', v_evt_id,
    'eventType', v_event_type,
    'at', v_now,
    'householdId', v_inv.household_id,
    'invitationId', v_inv.id,
    'status', v_inv.status,
    'summary', COALESCE(NULLIF(btrim(p_summary), ''), 'Invitation delivery recorded')
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Narrow Guest Verification & Guest Session RPCs (`SECURITY DEFINER`)
--    Granted ONLY to `guest_access_manager` and `service_role`.
-- -----------------------------------------------------------------------------

-- Internal helper to construct strictly minimum guest-facing context + wedding projection.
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
  v_rsvp_deadline timestamptz;
  v_rsvp_editable_until timestamptz;
  v_hh public.households%ROWTYPE;
  v_content jsonb;
  v_members jsonb;
  v_events jsonb;
  v_meals jsonb;
BEGIN
  SELECT * INTO v_wedding
    FROM public.weddings
   WHERE id = p_wedding_id
     AND archived_at IS NULL;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT ws.rsvp_deadline, ws.rsvp_editable_until
    INTO v_rsvp_deadline, v_rsvp_editable_until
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

  -- If explicit `event_invitations` exist for this household, scope to those events;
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
    AND m.active = true;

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
      'rsvp', NULL,
      'rsvpOpen', (v_rsvp_deadline IS NOT NULL AND now() <= v_rsvp_deadline),
      'canEdit', (v_rsvp_editable_until IS NOT NULL AND now() <= v_rsvp_editable_until)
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
      'rsvpDeadline', v_rsvp_deadline,
      'rsvpEditableUntil', v_rsvp_editable_until,
      'content', COALESCE(v_content, '{}'::jsonb),
      'events', v_events,
      'meals', v_meals
    )
  );
END;
$$;

-- 5.1 Verify token hash & create an opaque guest session bounded by invitation expiration.
CREATE OR REPLACE FUNCTION public.guest_verify_invitation_and_create_session(
  p_token_hash_hex text,
  p_session_id_hash_hex text,
  p_csrf_token_hash_hex text,
  p_session_ttl_seconds integer DEFAULT 604800
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_payload jsonb;
  v_session_expires timestamptz;
  v_session_id uuid;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_inv
    FROM public.invitations
   WHERE token_hash = decode(p_token_hash_hex, 'hex')
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'status', CASE WHEN v_inv.status = 'replaced' OR v_inv.replaced_by_invitation_id IS NOT NULL THEN 'replaced' ELSE 'revoked' END
    );
  END IF;

  IF v_inv.expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  v_payload := app_security.build_guest_authorized_payload(v_inv.wedding_id, v_inv.household_id, v_inv);
  IF v_payload IS NULL THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  v_session_expires := LEAST(
    v_now + make_interval(secs => GREATEST(300, LEAST(p_session_ttl_seconds, 2592000))),
    v_inv.expires_at
  );

  INSERT INTO app_security.guest_sessions (
    session_id_hash,
    csrf_token_hash,
    wedding_id,
    household_id,
    invitation_id,
    expires_at
  )
  VALUES (
    decode(p_session_id_hash_hex, 'hex'),
    decode(p_csrf_token_hash_hex, 'hex'),
    v_inv.wedding_id,
    v_inv.household_id,
    v_inv.id,
    v_session_expires
  )
  RETURNING id INTO v_session_id;

  UPDATE public.invitations
     SET access_count = access_count + 1,
         last_accessed_at = v_now
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'sessionId', v_session_id,
    'sessionExpiresAt', v_session_expires,
    'invitationContext', v_payload -> 'invitationContext',
    'weddingRaw', v_payload -> 'weddingRaw'
  );
END;
$$;

-- 5.2 Validate opaque guest session & return LIVE household/wedding authorization.
CREATE OR REPLACE FUNCTION public.guest_session_validate(
  p_session_id_hash_hex text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess app_security.guest_sessions%ROWTYPE;
  v_inv public.invitations%ROWTYPE;
  v_payload jsonb;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_sess
    FROM app_security.guest_sessions
   WHERE session_id_hash = decode(p_session_id_hash_hex, 'hex');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  IF v_sess.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'revoked');
  END IF;

  IF v_sess.expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  SELECT * INTO v_inv
    FROM public.invitations
   WHERE wedding_id = v_sess.wedding_id
     AND id = v_sess.invitation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    UPDATE app_security.guest_sessions
       SET revoked_at = v_now,
           revoked_reason = COALESCE(v_inv.revoked_reason, 'invitation_revoked')
     WHERE id = v_sess.id
       AND revoked_at IS NULL;
    RETURN jsonb_build_object(
      'status', CASE WHEN v_inv.status = 'replaced' OR v_inv.replaced_by_invitation_id IS NOT NULL THEN 'replaced' ELSE 'revoked' END
    );
  END IF;

  IF v_inv.expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  v_payload := app_security.build_guest_authorized_payload(v_inv.wedding_id, v_inv.household_id, v_inv);
  IF v_payload IS NULL THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  UPDATE app_security.guest_sessions
     SET last_accessed_at = v_now
   WHERE id = v_sess.id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'sessionId', v_sess.id,
    'sessionExpiresAt', LEAST(v_sess.expires_at, v_inv.expires_at),
    'csrfTokenHashHex', encode(v_sess.csrf_token_hash, 'hex'),
    'invitationContext', v_payload -> 'invitationContext',
    'weddingRaw', v_payload -> 'weddingRaw'
  );
END;
$$;

-- 5.3 Idempotent authorized mark-opened bound to a verified guest session.
CREATE OR REPLACE FUNCTION public.guest_invitation_mark_opened(
  p_session_id_hash_hex text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess app_security.guest_sessions%ROWTYPE;
  v_inv public.invitations%ROWTYPE;
  v_now timestamptz := now();
  v_primary_name text;
  v_primary_id uuid;
BEGIN
  SELECT * INTO v_sess
    FROM app_security.guest_sessions
   WHERE session_id_hash = decode(p_session_id_hash_hex, 'hex');

  IF NOT FOUND OR v_sess.revoked_at IS NOT NULL OR v_sess.expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  SELECT * INTO v_inv
    FROM public.invitations
   WHERE wedding_id = v_sess.wedding_id
     AND id = v_sess.invitation_id
   FOR UPDATE;

  IF NOT FOUND OR v_inv.revoked_at IS NOT NULL OR v_inv.expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  IF v_inv.opened_at IS NULL THEN
    UPDATE public.invitations
       SET opened_at = v_now,
           status = CASE WHEN status IN ('not_sent', 'sent', 'delivery_failed') THEN 'opened' ELSE status END
     WHERE id = v_inv.id;

    SELECT g.id, (g.first_name || ' ' || g.last_name)
      INTO v_primary_id, v_primary_name
      FROM public.guests AS g
     WHERE g.wedding_id = v_inv.wedding_id
       AND g.household_id = v_inv.household_id
       AND g.archived_at IS NULL
       AND g.plus_one_of IS NULL
     ORDER BY g.is_primary DESC, g.created_at ASC
     LIMIT 1;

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
      v_inv.wedding_id,
      'invitation.opened',
      'guest',
      v_primary_id,
      COALESCE(v_primary_name, 'Guest'),
      v_inv.household_id,
      v_inv.id,
      'Invitation opened',
      jsonb_build_object('source', 'guest_session')
    );
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'openedAt', COALESCE(v_inv.opened_at, v_now));
END;
$$;

-- 5.4 Terminate a guest session explicitly.
CREATE OR REPLACE FUNCTION public.guest_session_revoke(
  p_session_id_hash_hex text,
  p_reason text DEFAULT 'guest_logout'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_revoked integer;
BEGIN
  UPDATE app_security.guest_sessions
     SET revoked_at = now(),
         revoked_reason = left(COALESCE(NULLIF(btrim(p_reason), ''), 'guest_logout'), 120)
   WHERE session_id_hash = decode(p_session_id_hash_hex, 'hex')
     AND revoked_at IS NULL;

  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  RETURN jsonb_build_object('revoked', v_revoked > 0);
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Strict Function Execution Grants (Least Privilege & Role Separation)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_security.enforce_invitation_lifecycle_rules() FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
REVOKE ALL ON FUNCTION app_security.cascade_invitation_revocation_to_guest_sessions() FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;
REVOKE ALL ON FUNCTION app_security.build_guest_authorized_payload(uuid, uuid, public.invitations) FROM PUBLIC, anon, authenticated, bff_session_manager, guest_access_manager;

-- Admin invitation RPCs: ONLY `authenticated` (checked via AAL2 + RBAC inside) and `service_role`.
REVOKE ALL ON FUNCTION public.create_household_invitation(uuid, uuid, text, text, text, smallint, timestamptz, text, uuid)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.create_household_invitation(uuid, uuid, text, text, text, smallint, timestamptz, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.retrieve_invitation_credential(uuid, uuid, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.retrieve_invitation_credential(uuid, uuid, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.revoke_household_invitation(uuid, uuid, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.revoke_household_invitation(uuid, uuid, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.rotate_household_invitation(uuid, uuid, text, text, text, smallint, timestamptz, text, text, uuid)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.rotate_household_invitation(uuid, uuid, text, text, text, smallint, timestamptz, text, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.record_invitation_delivery(uuid, uuid, text, boolean, text, text)
  FROM PUBLIC, anon, bff_session_manager, guest_access_manager;
GRANT EXECUTE ON FUNCTION public.record_invitation_delivery(uuid, uuid, text, boolean, text, text)
  TO authenticated, service_role;

-- Guest access RPCs: ONLY `guest_access_manager` and `service_role`.
-- NEVER executable by `PUBLIC`, `anon`, `authenticated`, or `bff_session_manager`.
REVOKE ALL ON FUNCTION public.guest_verify_invitation_and_create_session(text, text, text, integer)
  FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT EXECUTE ON FUNCTION public.guest_verify_invitation_and_create_session(text, text, text, integer)
  TO guest_access_manager, service_role;

REVOKE ALL ON FUNCTION public.guest_session_validate(text)
  FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT EXECUTE ON FUNCTION public.guest_session_validate(text)
  TO guest_access_manager, service_role;

REVOKE ALL ON FUNCTION public.guest_invitation_mark_opened(text)
  FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT EXECUTE ON FUNCTION public.guest_invitation_mark_opened(text)
  TO guest_access_manager, service_role;

REVOKE ALL ON FUNCTION public.guest_session_revoke(text, text)
  FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT EXECUTE ON FUNCTION public.guest_session_revoke(text, text)
  TO guest_access_manager, service_role;
