-- =============================================================================
-- Migration 004: Private BFF Server-Side Session Store (`app_security.bff_sessions`)
-- =============================================================================
-- Phase 3A Architecture Decision:
--   - ACID PostgreSQL session storage in private `app_security` schema (never
--     exposed through PostgREST `api.schemas = ["public"]`).
--   - Raw opaque browser session IDs and plaintext Supabase tokens are NEVER
--     stored. Only SHA-256 hashes and AES-256-GCM ciphertexts with unique 96-bit
--     nonces and key_version metadata are persisted.
--   - Narrowly scoped PostgreSQL role `bff_session_manager` has EXECUTE ONLY on
--     the dedicated `public.bff_session_*` RPCs and ZERO privileges on wedding
--     business tables (`guests`, `invitations`, `rsvps`, `audit_logs`, etc.).
--   - Refresh-token rotation uses transactional `SELECT ... FOR UPDATE` with
--     bounded leases (`refresh_lease_id`, `refresh_lease_expires_at`) and
--     monotonic `version` fencing so concurrent requests never double-rotate
--     or overwrite newer tokens with obsolete ones.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Dedicated narrowly scoped session-management role
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bff_session_manager') THEN
    CREATE ROLE bff_session_manager NOLOGIN NOINHERIT;
  END IF;
END
$$;

-- Allow PostgREST (`authenticator`) to assume `bff_session_manager` when the
-- Worker presents a server-signed JWT carrying `"role": "bff_session_manager"`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    GRANT bff_session_manager TO authenticator;
  END IF;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM bff_session_manager;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM bff_session_manager;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM bff_session_manager;
GRANT USAGE ON SCHEMA public TO bff_session_manager;

-- -----------------------------------------------------------------------------
-- 2. Private session table (`app_security.bff_sessions`)
-- -----------------------------------------------------------------------------
CREATE TABLE app_security.bff_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 32-byte SHA-256 hash of the 256-bit CSPRNG opaque cookie session identifier.
  session_id_hash bytea NOT NULL UNIQUE CHECK (octet_length(session_id_hash) = 32),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  supabase_session_id text CHECK (supabase_session_id IS NULL OR char_length(supabase_session_id) <= 128),
  aal text NOT NULL CHECK (aal IN ('aal1', 'aal2')),
  -- 32-byte SHA-256 hash of the session-bound CSRF token.
  csrf_token_hash bytea NOT NULL CHECK (octet_length(csrf_token_hash) = 32),
  -- AES-256-GCM ciphertexts (ciphertext + 16-byte auth tag) & unique 96-bit nonces.
  access_token_ciphertext bytea NOT NULL CHECK (octet_length(access_token_ciphertext) >= 24),
  access_token_nonce bytea NOT NULL UNIQUE CHECK (octet_length(access_token_nonce) = 12),
  refresh_token_ciphertext bytea NOT NULL CHECK (octet_length(refresh_token_ciphertext) >= 24),
  refresh_token_nonce bytea NOT NULL UNIQUE CHECK (octet_length(refresh_token_nonce) = 12),
  key_version smallint NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  access_token_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IS NULL OR char_length(revoked_reason) <= 120),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- Bounded refresh coordination lease for safe concurrent Supabase token rotation.
  refresh_lease_id uuid,
  refresh_lease_expires_at timestamptz,
  CHECK (absolute_expires_at > created_at),
  CHECK (idle_expires_at >= created_at),
  CHECK (idle_expires_at <= absolute_expires_at),
  CHECK (access_token_nonce <> refresh_token_nonce),
  CHECK ((refresh_lease_id IS NULL) = (refresh_lease_expires_at IS NULL))
);

CREATE INDEX bff_sessions_user_active_idx
  ON app_security.bff_sessions (user_id, created_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX bff_sessions_expiry_idx
  ON app_security.bff_sessions (absolute_expires_at, idle_expires_at);

-- Lock down direct table access completely (even for `bff_session_manager`).
ALTER TABLE app_security.bff_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.bff_sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_security.bff_sessions FROM PUBLIC, anon, authenticated, bff_session_manager;

-- -----------------------------------------------------------------------------
-- 3. Narrow transactional session RPCs (`SECURITY DEFINER`, `search_path = ''`)
--    Exposed ONLY to `bff_session_manager` and `service_role`.
-- -----------------------------------------------------------------------------

-- 3.1 Create a new opaque session (enforces max concurrent active sessions per user).
CREATE OR REPLACE FUNCTION public.bff_session_create(
  p_session_id_hash text,
  p_user_id uuid,
  p_supabase_session_id text,
  p_aal text,
  p_csrf_token_hash text,
  p_access_token_ciphertext text,
  p_access_token_nonce text,
  p_refresh_token_ciphertext text,
  p_refresh_token_nonce text,
  p_key_version smallint,
  p_access_token_expires_at timestamptz,
  p_idle_timeout_seconds integer DEFAULT 1800,
  p_absolute_lifetime_seconds integer DEFAULT 43200,
  p_max_active_sessions integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_abs timestamptz;
  v_idle timestamptz;
  v_row app_security.bff_sessions%ROWTYPE;
  v_max integer := GREATEST(1, LEAST(COALESCE(p_max_active_sessions, 10), 50));
BEGIN
  IF p_idle_timeout_seconds < 60 OR p_idle_timeout_seconds > 86400 THEN
    RAISE EXCEPTION 'idle_timeout_seconds out of bounds' USING ERRCODE = 'check_violation';
  END IF;
  IF p_absolute_lifetime_seconds < p_idle_timeout_seconds OR p_absolute_lifetime_seconds > 604800 THEN
    RAISE EXCEPTION 'absolute_lifetime_seconds out of bounds' USING ERRCODE = 'check_violation';
  END IF;

  v_abs := v_now + make_interval(secs => p_absolute_lifetime_seconds);
  v_idle := LEAST(v_abs, v_now + make_interval(secs => p_idle_timeout_seconds));

  -- Cap active sessions per user by revoking oldest excess active sessions.
  WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at DESC, id DESC) AS rn
      FROM app_security.bff_sessions
     WHERE user_id = p_user_id
       AND revoked_at IS NULL
       AND idle_expires_at > v_now
       AND absolute_expires_at > v_now
  )
  UPDATE app_security.bff_sessions AS s
     SET revoked_at = v_now,
         revoked_reason = 'max_sessions_exceeded',
         refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL
    FROM ranked
   WHERE s.id = ranked.id
     AND ranked.rn >= v_max;

  INSERT INTO app_security.bff_sessions (
    session_id_hash,
    user_id,
    supabase_session_id,
    aal,
    csrf_token_hash,
    access_token_ciphertext,
    access_token_nonce,
    refresh_token_ciphertext,
    refresh_token_nonce,
    key_version,
    access_token_expires_at,
    created_at,
    last_active_at,
    idle_expires_at,
    absolute_expires_at
  )
  VALUES (
    decode(p_session_id_hash, 'hex'),
    p_user_id,
    NULLIF(btrim(COALESCE(p_supabase_session_id, '')), ''),
    p_aal,
    decode(p_csrf_token_hash, 'hex'),
    decode(p_access_token_ciphertext, 'base64'),
    decode(p_access_token_nonce, 'base64'),
    decode(p_refresh_token_ciphertext, 'base64'),
    decode(p_refresh_token_nonce, 'base64'),
    p_key_version,
    p_access_token_expires_at,
    v_now,
    v_now,
    v_idle,
    v_abs
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'userId', v_row.user_id,
    'aal', v_row.aal,
    'version', v_row.version,
    'createdAt', v_row.created_at,
    'lastActiveAt', v_row.last_active_at,
    'idleExpiresAt', v_row.idle_expires_at,
    'absoluteExpiresAt', v_row.absolute_expires_at
  );
END;
$$;

-- 3.2 Look up a session by hashed opaque identifier (never accepts raw IDs).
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

-- 3.3 Slide idle expiration without ever extending `absolute_expires_at`.
CREATE OR REPLACE FUNCTION public.bff_session_touch(
  p_session_id_hash text,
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
  UPDATE app_security.bff_sessions
     SET last_active_at = v_now,
         idle_expires_at = LEAST(absolute_expires_at, v_now + make_interval(secs => p_idle_timeout_seconds))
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
    'lastActiveAt', v_row.last_active_at,
    'idleExpiresAt', v_row.idle_expires_at,
    'absoluteExpiresAt', v_row.absolute_expires_at,
    'version', v_row.version
  );
END;
$$;

-- 3.4 Acquire a bounded transactional refresh lease (prevents concurrent double rotation).
CREATE OR REPLACE FUNCTION public.bff_session_acquire_refresh_lease(
  p_session_id_hash text,
  p_expected_version integer,
  p_lease_id uuid,
  p_lease_seconds integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_row app_security.bff_sessions%ROWTYPE;
  v_lease_secs integer := GREATEST(3, LEAST(COALESCE(p_lease_seconds, 15), 60));
BEGIN
  SELECT *
    INTO v_row
    FROM app_security.bff_sessions
   WHERE session_id_hash = decode(p_session_id_hash, 'hex')
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'revoked', 'revokedReason', v_row.revoked_reason);
  END IF;

  IF v_row.idle_expires_at <= v_now OR v_row.absolute_expires_at <= v_now THEN
    RETURN jsonb_build_object('status', 'expired');
  END IF;

  -- Another request already completed rotation: return fresh encrypted tokens.
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object(
      'status', 'stale_version',
      'version', v_row.version,
      'aal', v_row.aal,
      'accessTokenCiphertextB64', encode(v_row.access_token_ciphertext, 'base64'),
      'accessTokenNonceB64', encode(v_row.access_token_nonce, 'base64'),
      'refreshTokenCiphertextB64', encode(v_row.refresh_token_ciphertext, 'base64'),
      'refreshTokenNonceB64', encode(v_row.refresh_token_nonce, 'base64'),
      'keyVersion', v_row.key_version,
      'accessTokenExpiresAt', v_row.access_token_expires_at
    );
  END IF;

  -- Another Worker currently holds an unexpired refresh lease: caller should back off and re-read.
  IF v_row.refresh_lease_id IS NOT NULL AND v_row.refresh_lease_expires_at > v_now THEN
    RETURN jsonb_build_object(
      'status', 'locked',
      'leaseExpiresAt', v_row.refresh_lease_expires_at,
      'version', v_row.version
    );
  END IF;

  -- Acquire (or take over an expired crashed-Worker lease).
  UPDATE app_security.bff_sessions
     SET refresh_lease_id = p_lease_id,
         refresh_lease_expires_at = v_now + make_interval(secs => v_lease_secs)
   WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'status', 'acquired',
    'version', v_row.version,
    'userId', v_row.user_id,
    'aal', v_row.aal,
    'refreshTokenCiphertextB64', encode(v_row.refresh_token_ciphertext, 'base64'),
    'refreshTokenNonceB64', encode(v_row.refresh_token_nonce, 'base64'),
    'keyVersion', v_row.key_version,
    'leaseExpiresAt', v_row.refresh_lease_expires_at
  );
END;
$$;

-- 3.5 Atomically persist rotated encrypted token pair with version + lease fencing.
CREATE OR REPLACE FUNCTION public.bff_session_complete_refresh(
  p_session_id_hash text,
  p_expected_version integer,
  p_lease_id uuid,
  p_access_token_ciphertext text,
  p_access_token_nonce text,
  p_refresh_token_ciphertext text,
  p_refresh_token_nonce text,
  p_key_version smallint,
  p_access_token_expires_at timestamptz,
  p_aal text,
  p_csrf_token_hash text,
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
  SELECT *
    INTO v_row
    FROM app_security.bff_sessions
   WHERE session_id_hash = decode(p_session_id_hash, 'hex')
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

  -- Fencing check: reject stale version or stolen/expired lease so obsolete tokens never overwrite newer ones.
  IF v_row.version <> p_expected_version OR v_row.refresh_lease_id IS DISTINCT FROM p_lease_id THEN
    RETURN jsonb_build_object(
      'status', 'fenced',
      'currentVersion', v_row.version
    );
  END IF;

  UPDATE app_security.bff_sessions
     SET access_token_ciphertext = decode(p_access_token_ciphertext, 'base64'),
         access_token_nonce = decode(p_access_token_nonce, 'base64'),
         refresh_token_ciphertext = decode(p_refresh_token_ciphertext, 'base64'),
         refresh_token_nonce = decode(p_refresh_token_nonce, 'base64'),
         key_version = p_key_version,
         access_token_expires_at = p_access_token_expires_at,
         aal = p_aal,
         csrf_token_hash = decode(p_csrf_token_hash, 'hex'),
         last_active_at = v_now,
         idle_expires_at = LEAST(absolute_expires_at, v_now + make_interval(secs => p_idle_timeout_seconds)),
         version = version + 1,
         refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL
   WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'status', 'completed',
    'version', v_row.version,
    'aal', v_row.aal,
    'idleExpiresAt', v_row.idle_expires_at,
    'absoluteExpiresAt', v_row.absolute_expires_at
  );
END;
$$;

-- 3.6 Release a refresh lease (and optionally revoke the session on unrecoverable failure).
CREATE OR REPLACE FUNCTION public.bff_session_release_refresh_lease(
  p_session_id_hash text,
  p_lease_id uuid,
  p_revoke_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_updated integer;
BEGIN
  UPDATE app_security.bff_sessions
     SET refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL,
         revoked_at = CASE WHEN p_revoke_reason IS NOT NULL AND revoked_at IS NULL THEN v_now ELSE revoked_at END,
         revoked_reason = CASE WHEN p_revoke_reason IS NOT NULL AND revoked_at IS NULL THEN p_revoke_reason ELSE revoked_reason END
   WHERE session_id_hash = decode(p_session_id_hash, 'hex')
     AND (refresh_lease_id = p_lease_id OR p_revoke_reason IS NOT NULL);

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN jsonb_build_object('updated', v_updated);
END;
$$;

-- 3.7 Rotate opaque session identifier & CSRF hash (for future AAL1 -> AAL2 elevation).
CREATE OR REPLACE FUNCTION public.bff_session_rotate_id(
  p_old_session_id_hash text,
  p_new_session_id_hash text,
  p_new_csrf_token_hash text,
  p_new_aal text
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
     SET session_id_hash = decode(p_new_session_id_hash, 'hex'),
         csrf_token_hash = decode(p_new_csrf_token_hash, 'hex'),
         aal = p_new_aal,
         last_active_at = v_now,
         version = version + 1,
         refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL
   WHERE session_id_hash = decode(p_old_session_id_hash, 'hex')
     AND revoked_at IS NULL
     AND idle_expires_at > v_now
     AND absolute_expires_at > v_now
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid_or_expired');
  END IF;

  RETURN jsonb_build_object(
    'status', 'rotated',
    'version', v_row.version,
    'aal', v_row.aal
  );
END;
$$;

-- 3.8 Immediate single-session revocation (logout / invalidation).
CREATE OR REPLACE FUNCTION public.bff_session_revoke(
  p_session_id_hash text,
  p_reason text DEFAULT 'logout'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_updated integer;
BEGIN
  UPDATE app_security.bff_sessions
     SET revoked_at = v_now,
         revoked_reason = COALESCE(NULLIF(btrim(p_reason), ''), 'logout'),
         refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL
   WHERE session_id_hash = decode(p_session_id_hash, 'hex')
     AND revoked_at IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN jsonb_build_object('revoked', v_updated > 0);
END;
$$;

-- 3.9 Immediate user-wide revocation & expired session cleanup.
CREATE OR REPLACE FUNCTION public.bff_session_revoke_user(
  p_user_id uuid,
  p_reason text DEFAULT 'membership_revoked'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_count integer;
BEGIN
  UPDATE app_security.bff_sessions
     SET revoked_at = v_now,
         revoked_reason = COALESCE(NULLIF(btrim(p_reason), ''), 'membership_revoked'),
         refresh_lease_id = NULL,
         refresh_lease_expires_at = NULL
   WHERE user_id = p_user_id
     AND revoked_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.bff_session_purge_expired(
  p_retention_hours integer DEFAULT 24
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cutoff timestamptz := now() - make_interval(hours => GREATEST(1, p_retention_hours));
  v_count integer;
BEGIN
  DELETE FROM app_security.bff_sessions
   WHERE absolute_expires_at < v_cutoff
      OR idle_expires_at < v_cutoff
      OR (revoked_at IS NOT NULL AND revoked_at < v_cutoff);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Lock down function execution strictly to `bff_session_manager` & `service_role`
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.bff_session_create(text, uuid, text, text, text, text, text, text, text, smallint, timestamptz, integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_get(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_touch(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_acquire_refresh_lease(text, integer, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_complete_refresh(text, integer, uuid, text, text, text, text, smallint, timestamptz, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_release_refresh_lease(text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_rotate_id(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_revoke(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_revoke_user(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bff_session_purge_expired(integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.bff_session_create(text, uuid, text, text, text, text, text, text, text, smallint, timestamptz, integer, integer, integer) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_get(text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_touch(text, integer) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_acquire_refresh_lease(text, integer, uuid, integer) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_complete_refresh(text, integer, uuid, text, text, text, text, smallint, timestamptz, text, text, integer) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_release_refresh_lease(text, uuid, text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_rotate_id(text, text, text, text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_revoke(text, text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_revoke_user(uuid, text) TO bff_session_manager, service_role;
GRANT EXECUTE ON FUNCTION public.bff_session_purge_expired(integer) TO bff_session_manager, service_role;
