import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { WorkerConfig } from '../config/env';
import { Errors } from '../errors/apiError';

/**
 * Narrowly scoped PostgreSQL BFF session & security store backed by private
 * `app_security.*` tables through dedicated `SECURITY DEFINER` RPCs executed
 * under the `bff_session_manager` role (ZERO direct table access and ZERO
 * privileges on wedding business tables).
 */

export interface StoredBffSession {
  readonly id: string;
  readonly userId: string;
  readonly activeWeddingId: string | null;
  readonly supabaseSessionId: string | null;
  readonly aal: 'aal1' | 'aal2';
  readonly csrfTokenHashHex: string;
  readonly accessTokenCiphertextB64: string;
  readonly accessTokenNonceB64: string;
  readonly refreshTokenCiphertextB64: string;
  readonly refreshTokenNonceB64: string;
  readonly keyVersion: number;
  readonly accessTokenExpiresAt: string;
  readonly createdAt: string;
  readonly lastActiveAt: string;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
  readonly version: number;
  readonly refreshLeaseId: string | null;
  readonly refreshLeaseExpiresAt: string | null;
}

export interface CreateBffSessionInput {
  readonly sessionIdHashHex: string;
  readonly userId: string;
  readonly supabaseSessionId: string | null;
  readonly aal: 'aal1' | 'aal2';
  readonly csrfTokenHashHex: string;
  readonly accessTokenCiphertextB64: string;
  readonly accessTokenNonceB64: string;
  readonly refreshTokenCiphertextB64: string;
  readonly refreshTokenNonceB64: string;
  readonly keyVersion: number;
  readonly accessTokenExpiresAt: string;
  readonly idleTimeoutSeconds: number;
  readonly absoluteLifetimeSeconds: number;
  readonly maxActiveSessions: number;
}

export interface CreatedBffSession {
  readonly id: string;
  readonly userId: string;
  readonly aal: 'aal1' | 'aal2';
  readonly version: number;
  readonly createdAt: string;
  readonly lastActiveAt: string;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
}

export type AcquireRefreshLeaseResult =
  | { readonly status: 'not_found' | 'expired' }
  | { readonly status: 'revoked'; readonly revokedReason: string | null }
  | { readonly status: 'locked'; readonly leaseExpiresAt: string; readonly version: number }
  | {
      readonly status: 'stale_version';
      readonly version: number;
      readonly aal: 'aal1' | 'aal2';
      readonly accessTokenCiphertextB64: string;
      readonly accessTokenNonceB64: string;
      readonly refreshTokenCiphertextB64: string;
      readonly refreshTokenNonceB64: string;
      readonly keyVersion: number;
      readonly accessTokenExpiresAt: string;
    }
  | {
      readonly status: 'acquired';
      readonly version: number;
      readonly userId: string;
      readonly aal: 'aal1' | 'aal2';
      readonly refreshTokenCiphertextB64: string;
      readonly refreshTokenNonceB64: string;
      readonly keyVersion: number;
      readonly leaseExpiresAt: string;
    };

export type CompleteRefreshResult =
  | { readonly status: 'not_found' | 'revoked' | 'expired' }
  | { readonly status: 'fenced'; readonly currentVersion: number }
  | {
      readonly status: 'completed';
      readonly version: number;
      readonly aal: 'aal1' | 'aal2';
      readonly idleExpiresAt: string;
      readonly absoluteExpiresAt: string;
    };

export type ElevateAal2Result =
  | { readonly status: 'not_found' | 'revoked' | 'expired' }
  | {
      readonly status: 'elevated';
      readonly id: string;
      readonly version: number;
      readonly aal: 'aal2';
      readonly createdAt: string;
      readonly idleExpiresAt: string;
      readonly absoluteExpiresAt: string;
    };

export type InspectInvitationResult =
  | { readonly status: 'not_found' | 'accepted' | 'revoked' | 'expired' }
  | {
      readonly status: 'pending';
      readonly invitationId: string;
      readonly weddingId: string;
      readonly weddingTitle: string;
      readonly email: string;
      readonly inviteeName: string;
      readonly role: 'owner' | 'partner' | 'planner' | 'coordinator' | 'viewer';
      readonly invitationKind: 'owner_provisioning' | 'team_member';
      readonly expiresAt: string;
      readonly existingAccount: boolean;
    };

export type AcceptInvitationResult =
  | { readonly status: 'not_found' | 'already_accepted' | 'revoked' | 'expired' | 'recipient_mismatch' }
  | {
      readonly status: 'accepted';
      readonly invitationId: string;
      readonly membershipId: string;
      readonly weddingId: string;
      readonly role: 'owner' | 'partner' | 'planner' | 'coordinator' | 'viewer';
      readonly invitationKind: 'owner_provisioning' | 'team_member';
    };

export interface SecurityAuditInput {
  readonly action: string;
  readonly actorKind: 'user' | 'studio_operator' | 'system';
  readonly actorId?: string | null;
  readonly weddingId?: string | null;
  readonly targetUserId?: string | null;
  readonly targetResourceId?: string | null;
  readonly requestId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly summary?: string | null;
  readonly actorName?: string | null;
}

export interface BffSessionStore {
  create(input: CreateBffSessionInput): Promise<CreatedBffSession>;
  get(sessionIdHashHex: string): Promise<StoredBffSession | null>;
  touch(sessionIdHashHex: string, idleTimeoutSeconds: number): Promise<{ status: 'ok' | 'invalid_or_expired'; idleExpiresAt?: string; absoluteExpiresAt?: string; version?: number }>;
  acquireRefreshLease(sessionIdHashHex: string, expectedVersion: number, leaseId: string, leaseSeconds: number): Promise<AcquireRefreshLeaseResult>;
  completeRefresh(input: {
    sessionIdHashHex: string;
    expectedVersion: number;
    leaseId: string;
    accessTokenCiphertextB64: string;
    accessTokenNonceB64: string;
    refreshTokenCiphertextB64: string;
    refreshTokenNonceB64: string;
    keyVersion: number;
    accessTokenExpiresAt: string;
    aal: 'aal1' | 'aal2';
    csrfTokenHashHex: string;
    idleTimeoutSeconds: number;
  }): Promise<CompleteRefreshResult>;
  releaseRefreshLease(sessionIdHashHex: string, leaseId: string, revokeReason?: string): Promise<void>;
  rotateId(oldSessionIdHashHex: string, newSessionIdHashHex: string, newCsrfTokenHashHex: string, newAal: 'aal1' | 'aal2'): Promise<{ status: 'rotated' | 'invalid_or_expired'; version?: number }>;
  elevateToAal2(input: {
    oldSessionIdHashHex: string;
    newSessionIdHashHex: string;
    newCsrfTokenHashHex: string;
    supabaseSessionId: string | null;
    accessTokenCiphertextB64: string;
    accessTokenNonceB64: string;
    refreshTokenCiphertextB64: string;
    refreshTokenNonceB64: string;
    keyVersion: number;
    accessTokenExpiresAt: string;
    idleTimeoutSeconds: number;
  }): Promise<ElevateAal2Result>;
  setActiveWedding(sessionIdHashHex: string, weddingId: string | null): Promise<{ status: 'ok' | 'invalid_or_expired'; activeWeddingId?: string | null }>;
  revoke(sessionIdHashHex: string, reason?: string): Promise<boolean>;
  revokeUser(userId: string, reason?: string): Promise<number>;
  recordSecurityAudit(input: SecurityAuditInput): Promise<string | null>;
  issueInvitationToken(invitationId: string, tokenHashHex: string, expiresAt: string): Promise<{ status: string; invitationId?: string; expiresAt?: string }>;
  inspectInvitation(tokenHashHex: string): Promise<InspectInvitationResult>;
  acceptInvitation(input: {
    tokenHashHex: string;
    userId: string;
    userEmail: string;
    fullName?: string | null;
    requestId?: string | null;
  }): Promise<AcceptInvitationResult>;
  revokeInvitationTokens(invitationId: string): Promise<number>;
  createMfaRecoveryRequest(userId: string, reason: string, requestId?: string | null): Promise<{
    status: 'pending' | 'already_pending';
    ticketId: string;
    requestedAt: string;
    expiresAt: string;
  }>;
}

function createSessionManagerClient(config: WorkerConfig): SupabaseClient {
  if (!config.bffSessionDbKey) {
    throw Errors.notConfigured('Session database credentials are not configured.');
  }

  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${config.bffSessionDbKey}`,
      },
    },
  });
}

export function createPostgresBffSessionStore(config: WorkerConfig): BffSessionStore {
  const client = createSessionManagerClient(config);

  return {
    async create(input) {
      const { data, error } = await client.rpc('bff_session_create', {
        p_session_id_hash: input.sessionIdHashHex,
        p_user_id: input.userId,
        p_supabase_session_id: input.supabaseSessionId,
        p_aal: input.aal,
        p_csrf_token_hash: input.csrfTokenHashHex,
        p_access_token_ciphertext: input.accessTokenCiphertextB64,
        p_access_token_nonce: input.accessTokenNonceB64,
        p_refresh_token_ciphertext: input.refreshTokenCiphertextB64,
        p_refresh_token_nonce: input.refreshTokenNonceB64,
        p_key_version: input.keyVersion,
        p_access_token_expires_at: input.accessTokenExpiresAt,
        p_idle_timeout_seconds: input.idleTimeoutSeconds,
        p_absolute_lifetime_seconds: input.absoluteLifetimeSeconds,
        p_max_active_sessions: input.maxActiveSessions,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to persist authentication session.');
      }
      return data as CreatedBffSession;
    },

    async get(sessionIdHashHex) {
      const { data, error } = await client.rpc('bff_session_get', {
        p_session_id_hash: sessionIdHashHex,
      });
      if (error) {
        throw Errors.dependencyUnavailable('Unable to validate authentication session.');
      }
      if (!data) return null;
      const row = data as Partial<StoredBffSession>;
      return {
        ...(row as StoredBffSession),
        activeWeddingId: row.activeWeddingId ?? null,
      };
    },

    async touch(sessionIdHashHex, idleTimeoutSeconds) {
      const { data, error } = await client.rpc('bff_session_touch', {
        p_session_id_hash: sessionIdHashHex,
        p_idle_timeout_seconds: idleTimeoutSeconds,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to update session activity.');
      }
      return data as { status: 'ok' | 'invalid_or_expired'; idleExpiresAt?: string; absoluteExpiresAt?: string; version?: number };
    },

    async acquireRefreshLease(sessionIdHashHex, expectedVersion, leaseId, leaseSeconds) {
      const { data, error } = await client.rpc('bff_session_acquire_refresh_lease', {
        p_session_id_hash: sessionIdHashHex,
        p_expected_version: expectedVersion,
        p_lease_id: leaseId,
        p_lease_seconds: leaseSeconds,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to coordinate token refresh.');
      }
      return data as AcquireRefreshLeaseResult;
    },

    async completeRefresh(input) {
      const { data, error } = await client.rpc('bff_session_complete_refresh', {
        p_session_id_hash: input.sessionIdHashHex,
        p_expected_version: input.expectedVersion,
        p_lease_id: input.leaseId,
        p_access_token_ciphertext: input.accessTokenCiphertextB64,
        p_access_token_nonce: input.accessTokenNonceB64,
        p_refresh_token_ciphertext: input.refreshTokenCiphertextB64,
        p_refresh_token_nonce: input.refreshTokenNonceB64,
        p_key_version: input.keyVersion,
        p_access_token_expires_at: input.accessTokenExpiresAt,
        p_aal: input.aal,
        p_csrf_token_hash: input.csrfTokenHashHex,
        p_idle_timeout_seconds: input.idleTimeoutSeconds,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to complete token refresh.');
      }
      return data as CompleteRefreshResult;
    },

    async releaseRefreshLease(sessionIdHashHex, leaseId, revokeReason) {
      const { error } = await client.rpc('bff_session_release_refresh_lease', {
        p_session_id_hash: sessionIdHashHex,
        p_lease_id: leaseId,
        p_revoke_reason: revokeReason ?? null,
      });
      if (error) {
        throw Errors.dependencyUnavailable('Unable to release refresh lease.');
      }
    },

    async rotateId(oldSessionIdHashHex, newSessionIdHashHex, newCsrfTokenHashHex, newAal) {
      const { data, error } = await client.rpc('bff_session_rotate_id', {
        p_old_session_id_hash: oldSessionIdHashHex,
        p_new_session_id_hash: newSessionIdHashHex,
        p_new_csrf_token_hash: newCsrfTokenHashHex,
        p_new_aal: newAal,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to rotate session identifier.');
      }
      return data as { status: 'rotated' | 'invalid_or_expired'; version?: number };
    },

    async elevateToAal2(input) {
      const { data, error } = await client.rpc('bff_session_elevate_aal2', {
        p_old_session_id_hash: input.oldSessionIdHashHex,
        p_new_session_id_hash: input.newSessionIdHashHex,
        p_new_csrf_token_hash: input.newCsrfTokenHashHex,
        p_supabase_session_id: input.supabaseSessionId,
        p_access_token_ciphertext: input.accessTokenCiphertextB64,
        p_access_token_nonce: input.accessTokenNonceB64,
        p_refresh_token_ciphertext: input.refreshTokenCiphertextB64,
        p_refresh_token_nonce: input.refreshTokenNonceB64,
        p_key_version: input.keyVersion,
        p_access_token_expires_at: input.accessTokenExpiresAt,
        p_idle_timeout_seconds: input.idleTimeoutSeconds,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to complete multi-factor session elevation.');
      }
      return data as ElevateAal2Result;
    },

    async setActiveWedding(sessionIdHashHex, weddingId) {
      const { data, error } = await client.rpc('bff_session_set_active_wedding', {
        p_session_id_hash: sessionIdHashHex,
        p_wedding_id: weddingId,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to switch active wedding.');
      }
      return data as { status: 'ok' | 'invalid_or_expired'; activeWeddingId?: string | null };
    },

    async revoke(sessionIdHashHex, reason = 'logout') {
      const { data, error } = await client.rpc('bff_session_revoke', {
        p_session_id_hash: sessionIdHashHex,
        p_reason: reason,
      });
      if (error) {
        throw Errors.dependencyUnavailable('Unable to revoke authentication session.');
      }
      return Boolean((data as { revoked?: boolean } | null)?.revoked);
    },

    async revokeUser(userId, reason = 'membership_revoked') {
      const { data, error } = await client.rpc('bff_session_revoke_user', {
        p_user_id: userId,
        p_reason: reason,
      });
      if (error) {
        throw Errors.dependencyUnavailable('Unable to revoke user sessions.');
      }
      return typeof data === 'number' ? data : 0;
    },

    async recordSecurityAudit(input) {
      const { data, error } = await client.rpc('bff_record_security_audit', {
        p_action: input.action,
        p_actor_kind: input.actorKind,
        p_actor_id: input.actorId ?? null,
        p_wedding_id: input.weddingId ?? null,
        p_target_user_id: input.targetUserId ?? null,
        p_target_resource_id: input.targetResourceId ?? null,
        p_request_id: input.requestId ?? null,
        p_metadata: input.metadata ?? {},
        p_summary: input.summary ?? null,
        p_actor_name: input.actorName ?? null,
      });
      if (error) {
        return null;
      }
      return typeof data === 'string' ? data : null;
    },

    async issueInvitationToken(invitationId, tokenHashHex, expiresAt) {
      const { data, error } = await client.rpc('bff_invitation_issue_token', {
        p_invitation_id: invitationId,
        p_token_hash: tokenHashHex,
        p_expires_at: expiresAt,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to issue invitation credential.');
      }
      return data as { status: string; invitationId?: string; expiresAt?: string };
    },

    async inspectInvitation(tokenHashHex) {
      const { data, error } = await client.rpc('bff_invitation_inspect', {
        p_token_hash: tokenHashHex,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to inspect invitation.');
      }
      return data as InspectInvitationResult;
    },

    async acceptInvitation(input) {
      const { data, error } = await client.rpc('bff_invitation_accept', {
        p_token_hash: input.tokenHashHex,
        p_user_id: input.userId,
        p_user_email: input.userEmail,
        p_full_name: input.fullName ?? null,
        p_request_id: input.requestId ?? null,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to accept invitation.');
      }
      return data as AcceptInvitationResult;
    },

    async revokeInvitationTokens(invitationId) {
      const { data, error } = await client.rpc('bff_invitation_revoke_tokens', {
        p_invitation_id: invitationId,
      });
      if (error) {
        throw Errors.dependencyUnavailable('Unable to revoke invitation tokens.');
      }
      return typeof data === 'number' ? data : 0;
    },

    async createMfaRecoveryRequest(userId, reason, requestId) {
      const { data, error } = await client.rpc('bff_mfa_recovery_request_create', {
        p_user_id: userId,
        p_reason: reason,
        p_request_id: requestId ?? null,
      });
      if (error || !data) {
        throw Errors.dependencyUnavailable('Unable to submit MFA recovery request.');
      }
      return data as { status: 'pending' | 'already_pending'; ticketId: string; requestedAt: string; expiresAt: string };
    },
  };
}
