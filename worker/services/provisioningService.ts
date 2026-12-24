import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { generateOpaqueSessionId, sha256Hex } from '../crypto/sessionCrypto';

/**
 * Restricted Studio Wedding & Owner Provisioning Service (Phase 3B, Section 8).
 *
 * Security invariants:
 * - Server-only (`SUPABASE_SERVICE_ROLE_KEY` required; never exposed to browser or ordinary users).
 * - Loopback-only guard when `allowRemote` is not explicitly enabled (protects against
 *   accidentally targeting hosted Supabase during development or tests).
 * - Creates private-by-default weddings (`wedding_settings.is_public = false`).
 * - Idempotent via `idempotencyKey` (`app_security.provisioning_operations`).
 * - Compensating rollback cleans up database records AND any newly created unconfirmed
 *   Auth user on partial failure so no orphaned accounts or half-created weddings remain.
 * - Never creates or stores plaintext passwords; the owner sets their own password via
 *   email verification and must enroll in mandatory TOTP MFA before dashboard access.
 */

export interface ProvisionWeddingOwnerInput {
  readonly idempotencyKey: string;
  readonly slug: string;
  readonly partnerOneFirstName: string;
  readonly partnerOneLastName?: string;
  readonly partnerTwoFirstName: string;
  readonly partnerTwoLastName?: string;
  readonly city: string;
  readonly region?: string;
  readonly country: string;
  readonly timeZone?: string;
  readonly timeZoneLabel?: string;
  readonly rsvpDeadlineIso: string;
  readonly rsvpEditableUntilIso?: string;
  readonly ownerEmail: string;
  readonly ownerName: string;
  readonly siteOrigin: string;
  readonly requestId?: string;
}

export interface ProvisionWeddingOwnerResult {
  readonly status: 'provisioned' | 'idempotent_replay';
  readonly operationId: string;
  readonly weddingId: string;
  readonly invitationId: string;
  readonly ownerUserId: string | null;
  readonly deliveryMode: 'supabase_invite' | 'existing_user_link' | 'replayed';
  /** Returned ONLY to server-side callers/tests — never logged publicly or sent to browsers. */
  readonly opaqueInviteToken?: string;
}

export interface ProvisioningAuthAdminAdapter {
  inviteOwnerByEmail(
    client: SupabaseClient,
    email: string,
    ownerName: string,
    redirectTo: string,
  ): Promise<{ userId: string | null; createdNewAuthUser: boolean; deliveryMode: 'supabase_invite' | 'existing_user_link' }>;
  deleteAuthUser(client: SupabaseClient, userId: string): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function assertLocalProvisioningUrl(supabaseUrl: string): void {
  const parsed = new URL(supabaseUrl);
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Refusing to run local studio provisioning against a non-loopback SUPABASE_URL.');
  }
}

export const defaultProvisioningAuthAdminAdapter: ProvisioningAuthAdminAdapter = {
  async inviteOwnerByEmail(client, email, ownerName, redirectTo) {
    const { data, error } = await client.auth.admin.inviteUserByEmail(email, {
      redirectTo,
      data: { full_name: ownerName },
    });

    if (!error) {
      return {
        userId: data.user?.id ?? null,
        createdNewAuthUser: true,
        deliveryMode: 'supabase_invite',
      };
    }

    const msg = (error.message ?? '').toLowerCase();
    const isExisting =
      msg.includes('already been registered') ||
      msg.includes('already registered') ||
      msg.includes('already exists') ||
      error.status === 422;

    if (isExisting) {
      // Look up existing owner identity without overwriting or duplicating it.
      const { data: listed } = await client.auth.admin.listUsers({ page: 1, perPage: 200 });
      const match = listed?.users?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
      return {
        userId: match?.id ?? null,
        createdNewAuthUser: false,
        deliveryMode: 'existing_user_link',
      };
    }

    throw new Error(`Supabase Auth owner invite failed: ${error.message}`);
  },

  async deleteAuthUser(client, userId) {
    await client.auth.admin.deleteUser(userId);
  },
};

export async function provisionWeddingOwner(
  env: {
    supabaseUrl: string;
    serviceRoleKey: string;
    allowRemote?: boolean;
  },
  input: ProvisionWeddingOwnerInput,
  deps: {
    authAdminAdapter?: ProvisioningAuthAdminAdapter;
  } = {},
): Promise<ProvisionWeddingOwnerResult> {
  if (!env.allowRemote) {
    assertLocalProvisioningUrl(env.supabaseUrl);
  }
  if (!env.serviceRoleKey || env.serviceRoleKey.length < 20) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for restricted studio provisioning.');
  }

  const adminClient = createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const authAdmin = deps.authAdminAdapter ?? defaultProvisioningAuthAdminAdapter;

  const opaqueInviteToken = generateOpaqueSessionId();
  const tokenHashHex = await sha256Hex(opaqueInviteToken);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

  // 1. Atomically create private wedding, settings, website_content, owner invitation & idempotency record.
  const { data: beginData, error: beginError } = await adminClient.rpc('studio_provision_begin', {
    p_idempotency_key: input.idempotencyKey,
    p_slug: input.slug,
    p_partner_one_first_name: input.partnerOneFirstName,
    p_partner_one_last_name: input.partnerOneLastName ?? '',
    p_partner_two_first_name: input.partnerTwoFirstName,
    p_partner_two_last_name: input.partnerTwoLastName ?? '',
    p_city: input.city,
    p_region: input.region ?? '',
    p_country: input.country,
    p_time_zone: input.timeZone ?? 'UTC',
    p_time_zone_label: input.timeZoneLabel ?? 'UTC',
    p_rsvp_deadline: input.rsvpDeadlineIso,
    p_rsvp_editable_until: input.rsvpEditableUntilIso ?? input.rsvpDeadlineIso,
    p_owner_email: input.ownerEmail.trim().toLowerCase(),
    p_owner_name: input.ownerName.trim(),
    p_token_hash: tokenHashHex,
    p_expires_at: expiresAt,
  });

  if (beginError || !beginData) {
    throw new Error(`Database provisioning failed: ${beginError?.message ?? 'empty response'}`);
  }

  const begin = beginData as {
    status: 'started' | 'idempotent_replay' | 'duplicate_slug';
    operationId?: string;
    operationStatus?: string;
    weddingId?: string;
    invitationId?: string;
    ownerUserId?: string | null;
  };

  if (begin.status === 'duplicate_slug') {
    throw new Error(`Wedding slug "${input.slug}" already exists.`);
  }

  if (begin.status === 'idempotent_replay') {
    if (begin.operationStatus !== 'completed' || !begin.weddingId || !begin.invitationId || !begin.operationId) {
      throw new Error(`Previous provisioning attempt with this idempotency key did not complete (status: ${begin.operationStatus ?? 'unknown'}).`);
    }
    return {
      status: 'idempotent_replay',
      operationId: begin.operationId,
      weddingId: begin.weddingId,
      invitationId: begin.invitationId,
      ownerUserId: begin.ownerUserId ?? null,
      deliveryMode: 'replayed',
    };
  }

  const operationId = begin.operationId!;
  const weddingId = begin.weddingId!;
  const invitationId = begin.invitationId!;
  const redirectTo = `${input.siteOrigin.replace(/\/+$/, '')}/dashboard/activate?invite=${encodeURIComponent(opaqueInviteToken)}`;

  // 2. Invite / associate owner identity in Supabase Auth.
  //    On ANY failure, execute compensating rollback so zero partial weddings or orphaned auth users remain.
  let createdAuthUserId: string | null = null;
  try {
    const authRes = await authAdmin.inviteOwnerByEmail(
      adminClient,
      input.ownerEmail.trim().toLowerCase(),
      input.ownerName.trim(),
      redirectTo,
    );
    if (authRes.createdNewAuthUser && authRes.userId) {
      createdAuthUserId = authRes.userId;
    }

    const { error: completeError } = await adminClient.rpc('studio_provision_complete', {
      p_operation_id: operationId,
      p_owner_user_id: authRes.userId,
      p_request_id: input.requestId ?? null,
    });

    if (completeError) {
      throw new Error(`Unable to finalize provisioning state: ${completeError.message}`);
    }

    return {
      status: 'provisioned',
      operationId,
      weddingId,
      invitationId,
      ownerUserId: authRes.userId,
      deliveryMode: authRes.deliveryMode,
      opaqueInviteToken,
    };
  } catch (err) {
    // Compensating rollback: clean up DB rows and any newly created auth user.
    const reason = err instanceof Error ? err.message : 'Provisioning step failed';
    try {
      await adminClient.rpc('studio_provision_compensate', {
        p_operation_id: operationId,
        p_error_summary: reason,
        p_request_id: input.requestId ?? null,
      });
    } catch {
      // Best-effort compensation already attempted
    }

    if (createdAuthUserId) {
      await authAdmin.deleteAuthUser(adminClient, createdAuthUserId).catch(() => {});
    }

    throw err;
  }
}
