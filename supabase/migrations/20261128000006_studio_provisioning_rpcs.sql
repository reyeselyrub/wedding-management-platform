-- =============================================================================
-- Migration 006: Studio-Only Owner Provisioning Transactional & Compensating RPCs
-- =============================================================================
-- Security invariants:
--   - Granted EXCLUSIVELY to `service_role` (revoked from PUBLIC, anon,
--     authenticated, and `bff_session_manager`).
--   - Enforces private-by-default wedding settings (`is_public = false`).
--   - Provides idempotency via `app_security.provisioning_operations.idempotency_key`.
--   - Provides clean compensating rollback (`studio_provision_compensate`) when
--     external Supabase Auth invitation fails after database creation, ensuring
--     zero partially created weddings or orphaned identities.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.studio_provision_begin(
  p_idempotency_key text,
  p_slug text,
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
  p_owner_email text,
  p_owner_name text,
  p_token_hash text,
  p_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_clean_slug text := lower(btrim(COALESCE(p_slug, '')));
  v_clean_email text := lower(btrim(COALESCE(p_owner_email, '')));
  v_clean_owner_name text := btrim(COALESCE(p_owner_name, ''));
  v_existing app_security.provisioning_operations%ROWTYPE;
  v_wedding_id uuid;
  v_invitation_id uuid;
  v_op_id uuid;
BEGIN
  IF char_length(v_clean_key) < 8 THEN
    RAISE EXCEPTION 'idempotency_key must be at least 8 characters' USING ERRCODE = 'check_violation';
  END IF;

  -- Idempotency check: return existing completed/in-progress operation safely.
  SELECT *
    INTO v_existing
    FROM app_security.provisioning_operations
   WHERE idempotency_key = v_clean_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'idempotent_replay',
      'operationId', v_existing.id,
      'operationStatus', v_existing.status,
      'weddingId', v_existing.wedding_id,
      'invitationId', v_existing.invitation_id,
      'ownerUserId', v_existing.owner_user_id
    );
  END IF;

  -- Prevent duplicate wedding slugs before creating any rows.
  IF EXISTS (SELECT 1 FROM public.weddings WHERE slug = v_clean_slug) THEN
    RETURN jsonb_build_object('status', 'duplicate_slug');
  END IF;

  INSERT INTO public.weddings (
    slug,
    partner_one_first_name,
    partner_one_last_name,
    partner_two_first_name,
    partner_two_last_name,
    monogram_one,
    monogram_two,
    city,
    region,
    country,
    time_zone,
    time_zone_label
  )
  VALUES (
    v_clean_slug,
    btrim(p_partner_one_first_name),
    COALESCE(btrim(p_partner_one_last_name), ''),
    btrim(p_partner_two_first_name),
    COALESCE(btrim(p_partner_two_last_name), ''),
    upper(left(btrim(p_partner_one_first_name), 1)),
    upper(left(btrim(p_partner_two_first_name), 1)),
    btrim(p_city),
    COALESCE(btrim(p_region), ''),
    btrim(p_country),
    COALESCE(NULLIF(btrim(p_time_zone), ''), 'UTC'),
    COALESCE(NULLIF(btrim(p_time_zone_label), ''), 'UTC')
  )
  RETURNING id INTO v_wedding_id;

  -- Private by default (`is_public = false`).
  INSERT INTO public.wedding_settings (
    wedding_id,
    is_public,
    rsvp_deadline,
    rsvp_editable_until
  )
  VALUES (
    v_wedding_id,
    false,
    p_rsvp_deadline,
    GREATEST(p_rsvp_deadline, p_rsvp_editable_until)
  );

  INSERT INTO public.website_content (
    wedding_id,
    content
  )
  VALUES (
    v_wedding_id,
    jsonb_build_object(
      'couple', jsonb_build_object(
        'partnerOne', btrim(p_partner_one_first_name),
        'partnerTwo', btrim(p_partner_two_first_name)
      ),
      'initialized', true
    )
  );

  INSERT INTO public.team_invitations (
    wedding_id,
    email,
    invitee_name,
    role,
    invitation_kind,
    status,
    expires_at
  )
  VALUES (
    v_wedding_id,
    v_clean_email,
    v_clean_owner_name,
    'owner',
    'owner_provisioning',
    'pending',
    p_expires_at
  )
  RETURNING id INTO v_invitation_id;

  INSERT INTO app_security.team_invitation_tokens (
    invitation_id,
    token_hash,
    expires_at
  )
  VALUES (
    v_invitation_id,
    decode(p_token_hash, 'hex'),
    p_expires_at
  );

  INSERT INTO app_security.provisioning_operations (
    idempotency_key,
    wedding_slug,
    owner_email,
    wedding_id,
    invitation_id,
    status
  )
  VALUES (
    v_clean_key,
    v_clean_slug,
    v_clean_email,
    v_wedding_id,
    v_invitation_id,
    'started'
  )
  RETURNING id INTO v_op_id;

  RETURN jsonb_build_object(
    'status', 'started',
    'operationId', v_op_id,
    'weddingId', v_wedding_id,
    'invitationId', v_invitation_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.studio_provision_complete(
  p_operation_id uuid,
  p_owner_user_id uuid DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_op app_security.provisioning_operations%ROWTYPE;
BEGIN
  SELECT *
    INTO v_op
    FROM app_security.provisioning_operations
   WHERE id = p_operation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  UPDATE app_security.provisioning_operations
     SET status = 'completed',
         owner_user_id = COALESCE(p_owner_user_id, owner_user_id),
         completed_at = v_now
   WHERE id = p_operation_id;

  PERFORM public.bff_record_security_audit(
    'owner.provisioned',
    'studio_operator',
    NULL,
    v_op.wedding_id,
    p_owner_user_id,
    v_op.invitation_id,
    p_request_id,
    jsonb_build_object('weddingSlug', v_op.wedding_slug, 'operationId', v_op.id, 'isPublic', false),
    'Provisioned private wedding and owner activation invitation',
    'Eva Coding Studio'
  );

  RETURN jsonb_build_object(
    'status', 'completed',
    'operationId', v_op.id,
    'weddingId', v_op.wedding_id,
    'invitationId', v_op.invitation_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.studio_provision_compensate(
  p_operation_id uuid,
  p_error_summary text,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_op app_security.provisioning_operations%ROWTYPE;
BEGIN
  SELECT *
    INTO v_op
    FROM app_security.provisioning_operations
   WHERE id = p_operation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  -- Clean up any partially created wedding records before marking operation compensated.
  IF v_op.invitation_id IS NOT NULL THEN
    DELETE FROM public.team_invitations WHERE id = v_op.invitation_id;
  END IF;

  IF v_op.wedding_id IS NOT NULL THEN
    DELETE FROM public.website_content WHERE wedding_id = v_op.wedding_id;
    DELETE FROM public.wedding_settings WHERE wedding_id = v_op.wedding_id;
    DELETE FROM public.weddings WHERE id = v_op.wedding_id;
  END IF;

  UPDATE app_security.provisioning_operations
     SET status = 'compensated',
         wedding_id = NULL,
         invitation_id = NULL,
         error_summary = left(btrim(COALESCE(p_error_summary, 'Partial provisioning compensated')), 500),
         completed_at = v_now
   WHERE id = p_operation_id;

  PERFORM public.bff_record_security_audit(
    'owner.provisioning_failed',
    'studio_operator',
    NULL,
    NULL,
    NULL,
    v_op.id,
    p_request_id,
    jsonb_build_object('weddingSlug', v_op.wedding_slug, 'compensated', true)
  );

  RETURN jsonb_build_object('status', 'compensated', 'operationId', v_op.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.studio_mfa_recovery_get_ticket(p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket app_security.mfa_recovery_requests%ROWTYPE;
  v_email text;
BEGIN
  SELECT *
    INTO v_ticket
    FROM app_security.mfa_recovery_requests
   WHERE id = p_ticket_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_ticket.user_id;

  RETURN jsonb_build_object(
    'ticketId', v_ticket.id,
    'userId', v_ticket.user_id,
    'email', v_email,
    'status', v_ticket.status,
    'reason', v_ticket.reason,
    'requestedAt', v_ticket.requested_at,
    'expiresAt', v_ticket.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.studio_provision_begin(text, text, text, text, text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated, bff_session_manager;
REVOKE ALL ON FUNCTION public.studio_provision_complete(uuid, uuid, text) FROM PUBLIC, anon, authenticated, bff_session_manager;
REVOKE ALL ON FUNCTION public.studio_provision_compensate(uuid, text, text) FROM PUBLIC, anon, authenticated, bff_session_manager;
REVOKE ALL ON FUNCTION public.studio_mfa_recovery_get_ticket(uuid) FROM PUBLIC, anon, authenticated, bff_session_manager;

GRANT EXECUTE ON FUNCTION public.studio_provision_begin(text, text, text, text, text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.studio_provision_complete(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.studio_provision_compensate(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.studio_mfa_recovery_get_ticket(uuid) TO service_role;
