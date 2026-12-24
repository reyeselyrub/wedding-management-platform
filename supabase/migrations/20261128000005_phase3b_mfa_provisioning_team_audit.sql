-- =============================================================================
-- Migration 005: Phase 3B — Atomic AAL2 Session Elevation, Concurrency-Safe
--                Ownership Protection, Team Invitations, Provisioning State,
--                MFA Recovery Tickets, and Immutable Security Audit Logs
-- =============================================================================
-- Security invariants:
--   1. Never weakens Migrations 001–004 or existing RLS policies.
--   2. Atomic AAL1 -> AAL2 elevation (`bff_session_elevate_aal2`) rotates the
--      opaque session ID hash, replaces encrypted upstream tokens, increments
--      `version`, clears any in-flight refresh lease, and preserves original
--      idle/absolute expiration ceilings so obsolete concurrent refreshes can
--      never overwrite or downgrade an elevated session.
--   3. Ownership protection acquires a wedding-level `FOR UPDATE` row lock so
--      concurrent member updates/removals can NEVER leave a wedding without an
--      active owner, and blocks ownership transfer through ordinary role edits.
--   4. Private invitation token hashes, provisioning state, and MFA recovery
--      tickets reside in `app_security` with RLS forced and zero direct access
--      for `anon`, `authenticated`, or `bff_session_manager`.
--   5. Security audit logs are append-only, reject secret-bearing metadata keys,
--      and cannot be modified or deleted by ordinary users.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extend `app_security.bff_sessions` with `active_wedding_id` & atomic AAL2
--    elevation + session rotation RPCs
-- -----------------------------------------------------------------------------
ALTER TABLE app_security.bff_sessions
  ADD COLUMN IF NOT EXISTS active_wedding_id uuid REFERENCES public.weddings(id) ON DELETE SET NULL;

-- Update `bff_session_get` to include `activeWeddingId` while preserving all Phase 3A keys.
CREATE OR REPLACE FUNCTION public.bff_session_get(p_session_id_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row app_security.bff_sessions%ROWTYPE;
BEGIN
  SELECT *
    INTO v_row
    FROM app_security.bff_sessions
   WHERE session_id_hash = decode(p_session_id_hash, 'hex');

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'userId', v_row.user_id,
    'activeWeddingId', v_row.active_wedding_id,
    'supabaseSessionId', v_row.supabase_session_id,
    'aal', v_row.aal,
    'csrfTokenHashHex', encode(v_row.csrf_token_hash, 'hex'),
    'accessTokenCiphertextB64', encode(v_row.access_token_ciphertext, 'base64'),
    'accessTokenNonceB64', encode(v_row.access_token_nonce, 'base64'),
    'refreshTokenCiphertextB64', encode(v_row.refresh_token_ciphertext, 'base64'),
    'refreshTokenNonceB64', encode(v_row.refresh_token_nonce, 'base64'),
    'keyVersion', v_row.key_version,
    'accessTokenExpiresAt', v_row.access_token_expires_at,
    'createdAt', v_row.created_at,
    'lastActiveAt', v_row.last_active_at,
    'idleExpiresAt', v_row.idle_expires_at,
    'absoluteExpiresAt', v_row.absolute_expires_at,
    'revokedAt', v_row.revoked_at,
    'revokedReason', v_row.revoked_reason,
    'version', v_row.version,
    'refreshLeaseId', v_row.refresh_lease_id,
    'refreshLeaseExpiresAt', v_row.refresh_lease_expires_at
  );
END;
$$;

-- Atomically elevate an active session to AAL2 with fresh encrypted tokens,
-- rotated opaque session ID hash, rotated CSRF hash, cleared refresh lease,
-- incremented version, and preserved expiration ceilings.
CREATE OR REPLACE FUNCTION public.bff_session_elevate_aal2(
  p_old_session_id_hash text,
  p_new_session_id_hash text,
  p_new_csrf_token_hash text,
  p_supabase_session_id text,
  p_access_token_ciphertext text,
  p_access_token_nonce text,
  p_refresh_token_ciphertext text,
  p_refresh_token_nonce text,
  p_key_version smallint,
  p_access_token_expires_at timestamptz,
  p_idle_timeout_seconds integer DEFAULT 1800
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_row app_security.bff_sessions%ROWTYPE;
BEGIN
  IF p_old_session_id_hash = p_new_session_id_hash THEN
    RAISE EXCEPTION 'Session ID rotation requires a distinct session identifier'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT *
    INTO v_row
    FROM app_security.bff_sessions
   WHERE session_id_hash = decode(p_old_session_id_hash, 'hex')
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'revoked');
  END IF;

  IF v_row.idle_expires_at <= v_now OR v_row.absolute_expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  UPDATE app_security.bff_sessions
     SET session_id_hash = decode(p_new_session_id_hash, 'hex'),
         csrf_token_hash = decode(p_new_csrf_token_hash, 'hex'),
         supabase_session_id = COALESCE(NULLIF(btrim(COALESCE(p_supabase_session_id, '')), ''), supabase_session_id),
         aal = 'aal2',
         access_token_ciphertext = decode(p_access_token_ciphertext, 'base64'),
         access_token_nonce = decode(p_access_token_nonce, 'base64'),
         refresh_token_ciphertext = decode(p_refresh_token_ciphertext, 'base64'),
         refresh_token_nonce = decode(p_refresh_token_nonce, 'base64'),
         key_version = p_key_version,
         access_token_expires_at = p_access_token_expires_at,
         last_active_at = v_now,
         idle_expires_at = LEAST(absolute_expires_at, v_now + make_interval(secs => GREATEST(60, LEAST(COALESCE(p_idle_timeout_seconds, 1800), 86400)))),
         version = version + 1,
         refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL
   WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'status', 'elevated',
    'id', v_row.id,
    'version', v_row.version,
    'aal', v_row.aal,
    'createdAt', v_row.created_at,
    'idleExpiresAt', v_row.idle_expires_at,
    'absoluteExpiresAt', v_row.absolute_expires_at
  );
END;
$$;

-- Persist active wedding preference on the BFF session (still validated via RLS on every request).
CREATE OR REPLACE FUNCTION public.bff_session_set_active_wedding(
  p_session_id_hash text,
  p_wedding_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_row app_security.bff_sessions%ROWTYPE;
BEGIN
  UPDATE app_security.bff_sessions
     SET active_wedding_id = p_wedding_id,
         last_active_at = v_now
   WHERE session_id_hash = decode(p_session_id_hash, 'hex')
     AND revoked_at IS NULL
     AND idle_expires_at > v_now
     AND absolute_expires_at > v_now
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid_or_expired');
  END IF;

  RETURN jsonb_build_object(
    'status', 'ok',
    'activeWeddingId', v_row.active_wedding_id
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Concurrency-safe ownership protection & ownership-transfer prevention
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

  -- Serialize membership mutations per wedding so concurrent transactions can
  -- NEVER leave a wedding without an active owner.
  PERFORM 1
    FROM public.weddings
   WHERE id = v_target_wedding_id
   FOR UPDATE;

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot reassign membership to a different user_id'
      USING ERRCODE = '42501';
  END IF;

  -- Protect the last active owner on every wedding (applies to ALL callers, including service_role).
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
      -- Ownership provisioning is restricted to studio provisioning; ordinary users cannot grant `owner`.
      IF NEW.role = 'owner' THEN
        RAISE EXCEPTION 'Owner memberships can only be provisioned through the restricted studio workflow'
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
      -- Ownership transfer is disabled via ordinary role edits.
      IF NEW.role = 'owner' AND OLD.role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Ownership transfer is not permitted through standard role updates'
          USING ERRCODE = '42501';
      END IF;
      IF OLD.role = 'owner' AND v_actor_role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Only an active wedding owner may modify owner memberships'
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

-- -----------------------------------------------------------------------------
-- 3. Administrative Team Invitations (`public.team_invitations`)
--    + Private One-Time Token Store (`app_security.team_invitation_tokens`)
-- -----------------------------------------------------------------------------
CREATE TABLE public.team_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  invitee_name text NOT NULL DEFAULT '' CHECK (char_length(invitee_name) <= 160),
  role public.wedding_role NOT NULL,
  invitation_kind text NOT NULL DEFAULT 'team_member' CHECK (invitation_kind IN ('owner_provisioning', 'team_member')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  accepted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  accepted_at timestamptz,
  revoked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  resend_count integer NOT NULL DEFAULT 0 CHECK (resend_count >= 0 AND resend_count <= 50),
  last_sent_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((invitation_kind = 'owner_provisioning' AND role = 'owner') OR (invitation_kind = 'team_member' AND role IN ('partner', 'planner', 'coordinator', 'viewer'))),
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX team_invitations_one_pending_per_email_uidx
  ON public.team_invitations (wedding_id, lower(email))
  WHERE status = 'pending';

CREATE INDEX team_invitations_wedding_status_idx
  ON public.team_invitations (wedding_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_team_invitations_set_updated_at ON public.team_invitations;
CREATE TRIGGER trg_team_invitations_set_updated_at
  BEFORE UPDATE ON public.team_invitations
  FOR EACH ROW
  EXECUTE FUNCTION app_security.set_updated_at();

DROP TRIGGER IF EXISTS trg_team_invitations_immutable_wedding_id ON public.team_invitations;
CREATE TRIGGER trg_team_invitations_immutable_wedding_id
  BEFORE UPDATE ON public.team_invitations
  FOR EACH ROW
  EXECUTE FUNCTION app_security.prevent_wedding_id_change();

REVOKE ALL ON TABLE public.team_invitations FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT SELECT, INSERT, UPDATE ON TABLE public.team_invitations TO authenticated;
GRANT ALL ON TABLE public.team_invitations TO service_role;

ALTER TABLE public.team_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_invitations FORCE ROW LEVEL SECURITY;

CREATE POLICY team_invitations_select ON public.team_invitations
  FOR SELECT TO authenticated
  USING (app_security.has_mfa_access(wedding_id));

CREATE POLICY team_invitations_insert ON public.team_invitations
  FOR INSERT TO authenticated
  WITH CHECK (
    app_security.has_permission(wedding_id, 'users.manage')
    AND invitation_kind = 'team_member'
    AND role <> 'owner'
  );

CREATE POLICY team_invitations_update ON public.team_invitations
  FOR UPDATE TO authenticated
  USING (
    app_security.has_permission(wedding_id, 'users.manage')
    AND invitation_kind = 'team_member'
  )
  WITH CHECK (
    app_security.has_permission(wedding_id, 'users.manage')
    AND invitation_kind = 'team_member'
    AND role <> 'owner'
  );

CREATE POLICY team_invitations_delete_deny ON public.team_invitations
  FOR DELETE TO authenticated
  USING (false);

-- Private invitation credential hashes (NEVER accessible to anon, authenticated, or bff_session_manager directly).
CREATE TABLE app_security.team_invitation_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id uuid NOT NULL REFERENCES public.team_invitations(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK (NOT (consumed_at IS NOT NULL AND revoked_at IS NOT NULL))
);

CREATE INDEX team_invitation_tokens_invitation_idx
  ON app_security.team_invitation_tokens (invitation_id, created_at DESC);

ALTER TABLE app_security.team_invitation_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.team_invitation_tokens FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.team_invitation_tokens FROM PUBLIC, anon, authenticated, bff_session_manager;

-- -----------------------------------------------------------------------------
-- 4. Private Studio Provisioning Operations & MFA Recovery Tickets
-- -----------------------------------------------------------------------------
CREATE TABLE app_security.provisioning_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  wedding_slug text NOT NULL CHECK (wedding_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  owner_email text NOT NULL CHECK (owner_email = lower(btrim(owner_email)) AND owner_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  wedding_id uuid REFERENCES public.weddings(id) ON DELETE SET NULL,
  owner_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  invitation_id uuid REFERENCES public.team_invitations(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'completed', 'failed', 'compensated')),
  error_summary text CHECK (error_summary IS NULL OR char_length(error_summary) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

ALTER TABLE app_security.provisioning_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.provisioning_operations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.provisioning_operations FROM PUBLIC, anon, authenticated, bff_session_manager;

CREATE TABLE app_security.mfa_recovery_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'completed')),
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 400),
  request_id text CHECK (request_id IS NULL OR char_length(request_id) <= 120),
  reviewed_by text CHECK (reviewed_by IS NULL OR char_length(reviewed_by) <= 160),
  resolution_notes text CHECK (resolution_notes IS NULL OR char_length(resolution_notes) <= 500),
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '72 hours'),
  resolved_at timestamptz,
  CHECK (expires_at > requested_at)
);

CREATE INDEX mfa_recovery_requests_user_status_idx
  ON app_security.mfa_recovery_requests (user_id, status, requested_at DESC);

ALTER TABLE app_security.mfa_recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.mfa_recovery_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.mfa_recovery_requests FROM PUBLIC, anon, authenticated, bff_session_manager;

-- -----------------------------------------------------------------------------
-- 5. Immutable Security Audit Log (`public.security_audit_logs`)
-- -----------------------------------------------------------------------------
CREATE TABLE public.security_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid REFERENCES public.weddings(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN (
    'owner.provisioned',
    'owner.provisioning_failed',
    'account.activated',
    'mfa.enrolled',
    'mfa.verified',
    'mfa.factor_removed',
    'mfa.recovery_requested',
    'mfa.recovery_completed',
    'password.recovery_requested',
    'password.recovery_completed',
    'team.invitation_created',
    'team.invitation_resent',
    'team.invitation_accepted',
    'team.invitation_revoked',
    'team.role_changed',
    'team.member_removed'
  )),
  actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'studio_operator', 'system')),
  actor_id uuid,
  target_user_id uuid,
  target_resource_id uuid,
  request_id text CHECK (request_id IS NULL OR char_length(request_id) <= 120),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX security_audit_logs_wedding_idx
  ON public.security_audit_logs (wedding_id, occurred_at DESC)
  WHERE wedding_id IS NOT NULL;

CREATE INDEX security_audit_logs_target_user_idx
  ON public.security_audit_logs (target_user_id, occurred_at DESC)
  WHERE target_user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app_security.guard_security_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_forbidden text[] := ARRAY[
    'password',
    'secret',
    'totp_secret',
    'totp_code',
    'verification_code',
    'code',
    'qr_code',
    'token',
    'access_token',
    'refresh_token',
    'session_id',
    'recovery_link',
    'invite_link',
    'cookie'
  ];
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'security_audit_logs is append-only and immutable'
      USING ERRCODE = '42501';
  END IF;

  FOR v_key IN SELECT lower(k) FROM jsonb_object_keys(NEW.metadata) AS k LOOP
    IF v_key = ANY(v_forbidden) THEN
      RAISE EXCEPTION 'security_audit_logs metadata must not contain sensitive credential field: %', v_key
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_security_audit_logs_guard ON public.security_audit_logs;
CREATE TRIGGER trg_security_audit_logs_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.security_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION app_security.guard_security_audit_log();

REVOKE ALL ON TABLE public.security_audit_logs FROM PUBLIC, anon, authenticated, bff_session_manager;
GRANT SELECT ON TABLE public.security_audit_logs TO authenticated;
GRANT ALL ON TABLE public.security_audit_logs TO service_role;

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY security_audit_logs_select ON public.security_audit_logs
  FOR SELECT TO authenticated
  USING (
    (wedding_id IS NOT NULL AND app_security.has_permission(wedding_id, 'users.manage'))
    OR (app_security.is_aal2() AND target_user_id = auth.uid())
  );

CREATE POLICY security_audit_logs_insert_deny ON public.security_audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY security_audit_logs_update_deny ON public.security_audit_logs
  FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY security_audit_logs_delete_deny ON public.security_audit_logs
  FOR DELETE TO authenticated
  USING (false);

-- -----------------------------------------------------------------------------
-- 6. Narrow `SECURITY DEFINER` RPCs for Invitation Lifecycle, Recovery Tickets
--    & Sanitized Security Audit Logging (ONLY `bff_session_manager` & `service_role`)
-- -----------------------------------------------------------------------------

-- 6.1 Record sanitized security audit event (optionally mirrors to `public.audit_logs` when wedding-scoped)
CREATE OR REPLACE FUNCTION public.bff_record_security_audit(
  p_action text,
  p_actor_kind text,
  p_actor_id uuid DEFAULT NULL,
  p_wedding_id uuid DEFAULT NULL,
  p_target_user_id uuid DEFAULT NULL,
  p_target_resource_id uuid DEFAULT NULL,
  p_request_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_summary text DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_actor_name text;
BEGIN
  INSERT INTO public.security_audit_logs (
    wedding_id,
    action,
    actor_kind,
    actor_id,
    target_user_id,
    target_resource_id,
    request_id,
    metadata
  )
  VALUES (
    p_wedding_id,
    p_action,
    p_actor_kind,
    p_actor_id,
    p_target_user_id,
    p_target_resource_id,
    NULLIF(btrim(COALESCE(p_request_id, '')), ''),
    COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_id;

  IF p_wedding_id IS NOT NULL AND p_summary IS NOT NULL AND btrim(p_summary) <> '' THEN
    v_actor_name := COALESCE(NULLIF(btrim(COALESCE(p_actor_name, '')), ''), 'System');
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
      p_action,
      CASE WHEN p_actor_kind = 'user' THEN 'user' ELSE 'system' END,
      p_actor_id,
      v_actor_name,
      left(btrim(p_summary), 500),
      COALESCE(p_metadata, '{}'::jsonb)
    );
  END IF;

  RETURN v_id;
END;
$$;

-- 6.2 Issue (or rotate on resend) a one-time hashed token for a pending team invitation.
CREATE OR REPLACE FUNCTION public.bff_invitation_issue_token(
  p_invitation_id uuid,
  p_token_hash text,
  p_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_inv public.team_invitations%ROWTYPE;
BEGIN
  SELECT *
    INTO v_inv
    FROM public.team_invitations
   WHERE id = p_invitation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_inv.status <> 'pending' THEN
    RETURN jsonb_build_object('status', 'not_pending', 'invitationStatus', v_inv.status);
  END IF;

  -- Revoke any prior unconsumed tokens for this invitation so resending invalidates older links.
  UPDATE app_security.team_invitation_tokens
     SET revoked_at = v_now
   WHERE invitation_id = p_invitation_id
     AND consumed_at IS NULL
     AND revoked_at IS NULL;

  INSERT INTO app_security.team_invitation_tokens (
    invitation_id,
    token_hash,
    expires_at
  )
  VALUES (
    p_invitation_id,
    decode(p_token_hash, 'hex'),
    p_expires_at
  );

  UPDATE public.team_invitations
     SET expires_at = p_expires_at,
         last_sent_at = v_now
   WHERE id = p_invitation_id;

  RETURN jsonb_build_object(
    'status', 'issued',
    'invitationId', p_invitation_id,
    'expiresAt', p_expires_at
  );
END;
$$;

-- 6.3 Non-consuming read-only inspection of an invitation token (safe for email scanner GET requests).
CREATE OR REPLACE FUNCTION public.bff_invitation_inspect(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_tok app_security.team_invitation_tokens%ROWTYPE;
  v_inv public.team_invitations%ROWTYPE;
  v_wedding public.weddings%ROWTYPE;
  v_has_account boolean := false;
BEGIN
  SELECT *
    INTO v_tok
    FROM app_security.team_invitation_tokens
   WHERE token_hash = decode(p_token_hash, 'hex');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT *
    INTO v_inv
    FROM public.team_invitations
   WHERE id = v_tok.invitation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT *
    INTO v_wedding
    FROM public.weddings
   WHERE id = v_inv.wedding_id;

  IF v_tok.consumed_at IS NOT NULL OR v_inv.status = 'accepted' THEN
    RETURN jsonb_build_object('status', 'accepted');
  END IF;

  IF v_tok.revoked_at IS NOT NULL OR v_inv.status = 'revoked' THEN
    RETURN jsonb_build_object('status', 'revoked');
  END IF;

  IF v_tok.expires_at <= v_now OR v_inv.expires_at <= v_now OR v_inv.status = 'expired' THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM auth.users AS u
     WHERE lower(u.email) = lower(v_inv.email)
       AND u.email_confirmed_at IS NOT NULL
  ) INTO v_has_account;

  RETURN jsonb_build_object(
    'status', 'pending',
    'invitationId', v_inv.id,
    'weddingId', v_inv.wedding_id,
    'weddingTitle', COALESCE(v_wedding.partner_one_first_name || ' & ' || v_wedding.partner_two_first_name, 'Wedding Portal'),
    'email', v_inv.email,
    'inviteeName', v_inv.invitee_name,
    'role', v_inv.role,
    'invitationKind', v_inv.invitation_kind,
    'expiresAt', LEAST(v_tok.expires_at, v_inv.expires_at),
    'existingAccount', v_has_account
  );
END;
$$;

-- 6.4 Atomically accept & consume a one-time invitation token for a verified recipient.
CREATE OR REPLACE FUNCTION public.bff_invitation_accept(
  p_token_hash text,
  p_user_id uuid,
  p_user_email text,
  p_full_name text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_tok app_security.team_invitation_tokens%ROWTYPE;
  v_inv public.team_invitations%ROWTYPE;
  v_clean_email text := lower(btrim(COALESCE(p_user_email, '')));
  v_clean_name text := btrim(COALESCE(p_full_name, ''));
  v_membership_id uuid;
BEGIN
  SELECT *
    INTO v_tok
    FROM app_security.team_invitation_tokens
   WHERE token_hash = decode(p_token_hash, 'hex')
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT *
    INTO v_inv
    FROM public.team_invitations
   WHERE id = v_tok.invitation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_tok.consumed_at IS NOT NULL OR v_inv.status = 'accepted' THEN
    RETURN jsonb_build_object('status', 'already_accepted');
  END IF;

  IF v_tok.revoked_at IS NOT NULL OR v_inv.status = 'revoked' THEN
    RETURN jsonb_build_object('status', 'revoked');
  END IF;

  IF v_tok.expires_at <= v_now OR v_inv.expires_at <= v_now OR v_inv.status = 'expired' THEN
    UPDATE public.team_invitations
       SET status = 'expired'
     WHERE id = v_inv.id AND status = 'pending';
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  -- Strictly verify the accepting identity matches the invited email recipient.
  IF v_clean_email = '' OR v_clean_email <> lower(v_inv.email) THEN
    RETURN jsonb_build_object('status', 'recipient_mismatch');
  END IF;

  -- Ensure profile exists and update name if supplied.
  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    p_user_id,
    CASE WHEN v_clean_name <> '' THEN v_clean_name ELSE COALESCE(NULLIF(v_inv.invitee_name, ''), v_clean_email) END,
    v_clean_email
  )
  ON CONFLICT (id) DO UPDATE
    SET full_name = CASE WHEN v_clean_name <> '' THEN v_clean_name ELSE public.profiles.full_name END,
        email = EXCLUDED.email,
        updated_at = v_now;

  -- Mark token consumed (replay protection) and revoke any sibling tokens for the same invitation.
  UPDATE app_security.team_invitation_tokens
     SET consumed_at = v_now
   WHERE id = v_tok.id;

  UPDATE app_security.team_invitation_tokens
     SET revoked_at = v_now
   WHERE invitation_id = v_inv.id
     AND id <> v_tok.id
     AND consumed_at IS NULL
     AND revoked_at IS NULL;

  UPDATE public.team_invitations
     SET status = 'accepted',
         accepted_by = p_user_id,
         accepted_at = v_now
   WHERE id = v_inv.id;

  -- Create or reactivate wedding-scoped membership WITHOUT disturbing other weddings.
  INSERT INTO public.wedding_members (
    wedding_id,
    user_id,
    role,
    status,
    invited_by,
    revoked_at
  )
  VALUES (
    v_inv.wedding_id,
    p_user_id,
    v_inv.role,
    'active',
    v_inv.invited_by,
    NULL
  )
  ON CONFLICT (wedding_id, user_id) DO UPDATE
    SET role = CASE
          -- Never allow a team invitation to downgrade an active owner.
          WHEN public.wedding_members.role = 'owner' AND public.wedding_members.status = 'active' AND public.wedding_members.revoked_at IS NULL
            THEN public.wedding_members.role
          ELSE EXCLUDED.role
        END,
        status = 'active',
        revoked_at = NULL,
        updated_at = v_now
  RETURNING id INTO v_membership_id;

  PERFORM public.bff_record_security_audit(
    'team.invitation_accepted',
    'user',
    p_user_id,
    v_inv.wedding_id,
    p_user_id,
    v_inv.id,
    p_request_id,
    jsonb_build_object('role', v_inv.role, 'invitationKind', v_inv.invitation_kind),
    'Accepted ' || v_inv.role::text || ' invitation',
    CASE WHEN v_clean_name <> '' THEN v_clean_name ELSE v_clean_email END
  );

  RETURN jsonb_build_object(
    'status', 'accepted',
    'invitationId', v_inv.id,
    'membershipId', v_membership_id,
    'weddingId', v_inv.wedding_id,
    'role', v_inv.role,
    'invitationKind', v_inv.invitation_kind
  );
END;
$$;

-- 6.5 Revoke active tokens when an invitation is revoked via the Team page.
CREATE OR REPLACE FUNCTION public.bff_invitation_revoke_tokens(p_invitation_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_count integer;
BEGIN
  UPDATE app_security.team_invitation_tokens
     SET revoked_at = v_now
   WHERE invitation_id = p_invitation_id
     AND consumed_at IS NULL
     AND revoked_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- 6.6 Create an auditable MFA recovery request (NEVER removes factors or grants AAL2).
CREATE OR REPLACE FUNCTION public.bff_mfa_recovery_request_create(
  p_user_id uuid,
  p_reason text DEFAULT '',
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_existing app_security.mfa_recovery_requests%ROWTYPE;
  v_created app_security.mfa_recovery_requests%ROWTYPE;
BEGIN
  SELECT *
    INTO v_existing
    FROM app_security.mfa_recovery_requests
   WHERE user_id = p_user_id
     AND status = 'pending'
     AND expires_at > v_now
   ORDER BY requested_at DESC
   LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'already_pending',
      'ticketId', v_existing.id,
      'requestedAt', v_existing.requested_at,
      'expiresAt', v_existing.expires_at
    );
  END IF;

  INSERT INTO app_security.mfa_recovery_requests (
    user_id,
    status,
    reason,
    request_id
  )
  VALUES (
    p_user_id,
    'pending',
    left(btrim(COALESCE(p_reason, '')), 400),
    NULLIF(btrim(COALESCE(p_request_id, '')), '')
  )
  RETURNING * INTO v_created;

  PERFORM public.bff_record_security_audit(
    'mfa.recovery_requested',
    'user',
    p_user_id,
    NULL,
    p_user_id,
    v_created.id,
    p_request_id,
    jsonb_build_object('ticketId', v_created.id)
  );

  RETURN jsonb_build_object(
    'status', 'pending',
    'ticketId', v_created.id,
    'requestedAt', v_created.requested_at,
    'expiresAt', v_created.expires_at
  );
END;
$$;

-- 6.7 Restricted studio-only resolution of an MFA recovery ticket (`service_role` ONLY).
CREATE OR REPLACE FUNCTION public.studio_mfa_recovery_complete(
  p_ticket_id uuid,
  p_reviewed_by text,
  p_resolution_notes text,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_ticket app_security.mfa_recovery_requests%ROWTYPE;
  v_revoked_sessions integer;
BEGIN
  SELECT *
    INTO v_ticket
    FROM app_security.mfa_recovery_requests
   WHERE id = p_ticket_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_ticket.status <> 'pending' THEN
    RETURN jsonb_build_object('status', 'not_pending', 'currentStatus', v_ticket.status);
  END IF;

  IF v_ticket.expires_at <= v_now THEN
    UPDATE app_security.mfa_recovery_requests
       SET status = 'expired', resolved_at = v_now
     WHERE id = v_ticket.id;
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  UPDATE app_security.mfa_recovery_requests
     SET status = 'completed',
         reviewed_by = left(btrim(COALESCE(p_reviewed_by, 'studio_operator')), 160),
         resolution_notes = left(btrim(COALESCE(p_resolution_notes, '')), 500),
         resolved_at = v_now
   WHERE id = v_ticket.id;

  -- Immediately revoke ALL active BFF sessions for the recovered account.
  v_revoked_sessions := public.bff_session_revoke_user(v_ticket.user_id, 'mfa_recovery_reset');

  PERFORM public.bff_record_security_audit(
    'mfa.recovery_completed',
    'studio_operator',
    NULL,
    NULL,
    v_ticket.user_id,
    v_ticket.id,
    p_request_id,
    jsonb_build_object('ticketId', v_ticket.id, 'revokedSessions', v_revoked_sessions)
  );

  RETURN jsonb_build_object(
    'status', 'completed',
    'ticketId', v_ticket.id,
    'userId', v_ticket.user_id,
    'revokedSessions', v_revoked_sessions
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Lock down EXECUTE grants on all new RPCs (default-deny)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.bff_session_elevate_aal2(text, text, text, text, text, text, text, text, smallint, timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_set_active_wedding(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_record_security_audit(text, text, uuid, uuid, uuid, uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_invitation_issue_token(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_invitation_inspect(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_invitation_accept(text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_invitation_revoke_tokens(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_mfa_recovery_request_create(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.studio_mfa_recovery_complete(uuid, text, text, text) FROM PUBLIC, anon, authenticated, bff_session_manager;

GRANT EXECUTE ON FUNCTION public.bff_session_elevate_aal2(text, text, text, text, text, text, text, text, smallint, timestamptz, integer) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_set_active_wedding(text, uuid) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_record_security_audit(text, text, uuid, uuid, uuid, uuid, text, jsonb, text, text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_invitation_issue_token(uuid, text, timestamptz) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_invitation_inspect(text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_invitation_accept(text, uuid, text, text, text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_invitation_revoke_tokens(uuid) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_mfa_recovery_request_create(uuid, text, text) TO bff_session_manager, service_role;
-- Strictly studio/service_role ONLY:
GRANT EXECUTE ON FUNCTION public.studio_mfa_recovery_complete(uuid, text, text, text) TO service_role;
