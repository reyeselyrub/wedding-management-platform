import { createClient } from '@supabase/supabase-js';
import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal, WeddingRole } from '../auth/types';
import type { AuthReadyWorkerConfig } from '../config/env';
import { generateOpaqueSessionId, sha256Hex } from '../crypto/sessionCrypto';
import { createPostgresBffSessionStore } from '../db/sessionStore';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import { loadActiveMemberships, type BffSessionStoreFactory } from './authService';
import { defaultLocalEmailAdapter, type LocalEmailDeliveryAdapter } from './localMailpitSmtp';

/**
 * Phase 3B Wedding-Scoped Team Management & RBAC Authorization Service.
 *
 * Security invariants:
 * - Every read and write executes through the user's request-scoped RLS Supabase
 *   client (`authenticated` + AAL2 JWT), so PostgreSQL RLS and `enforce_wedding_member_rules()`
 *   independently enforce tenant isolation, AAL2, role hierarchy, and last-owner protection.
 * - `service_role` is NEVER used for authorization decisions or reading business data; it is
 *   invoked strictly for the single Supabase Auth Admin email-invite call (`inviteUserByEmail`)
 *   when inviting a brand-new user who has no existing `auth.users` account.
 * - Ordinary users can NEVER invite, promote to, or transfer the `owner` role.
 * - Removing a member revokes ONLY that wedding's membership; other weddings remain intact.
 */

export interface TeamMemberView {
  readonly id: string;
  readonly membershipId: string;
  readonly name: string;
  readonly email: string;
  readonly role: WeddingRole;
  readonly status: 'active' | 'invited';
  readonly lastActiveAt?: string;
}

export interface PendingTeamInvitationView {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: WeddingRole;
  readonly status: 'pending' | 'accepted' | 'revoked' | 'expired';
  readonly expiresAt: string;
  readonly resendCount: number;
  readonly lastSentAt: string;
  readonly createdAt: string;
}

export interface TeamOverviewView {
  readonly weddingId: string;
  readonly members: readonly TeamMemberView[];
  readonly invitations: readonly PendingTeamInvitationView[];
}

export interface TeamServiceDeps {
  storeFactory?: BffSessionStoreFactory;
  localEmailAdapter?: LocalEmailDeliveryAdapter;
}

const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000; // 72 hours

function requireActiveWedding(principal: AuthenticatedPrincipal): string {
  if (principal.aal !== 'aal2') {
    throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
  }
  if (!principal.weddingId) {
    throw Errors.forbidden('You do not have an active wedding membership.');
  }
  return principal.weddingId;
}

function assertUsersManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWedding(principal);
  if (!roleHasPermission(principal.role, 'users.manage')) {
    throw Errors.forbidden('You do not have permission to manage team members for this wedding.');
  }
  return weddingId;
}

async function deliverInvitationEmail(
  config: AuthReadyWorkerConfig,
  input: {
    email: string;
    inviteeName: string;
    weddingTitle: string;
    role: WeddingRole;
    opaqueInviteToken: string;
    trustedOrigin: string;
  },
  localEmailAdapter: LocalEmailDeliveryAdapter,
): Promise<'supabase_invite' | 'local_mailpit' | 'pending_provider'> {
  const activationBase = `${input.trustedOrigin}/dashboard/activate?invite=${encodeURIComponent(input.opaqueInviteToken)}`;

  // 1. If `SUPABASE_SERVICE_ROLE_KEY` is configured on the server, try GoTrue's `inviteUserByEmail`
  //    for brand-new accounts (this sends a real confirmation+activation email via GoTrue -> Mailpit
  //    using our scanner-safe `supabase/templates/invite.html` template).
  if (config.supabaseServiceRoleKey) {
    const adminClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const { error } = await adminClient.auth.admin.inviteUserByEmail(input.email, {
      redirectTo: activationBase,
      data: { full_name: input.inviteeName },
    });

    if (!error) {
      return 'supabase_invite';
    }

    // Existing account: do NOT overwrite or duplicate auth.users; deliver wedding invitation link instead!
    const msg = (error.message ?? '').toLowerCase();
    const isExistingUser =
      msg.includes('already been registered') ||
      msg.includes('already registered') ||
      msg.includes('already exists') ||
      error.status === 422;

    if (!isExistingUser && (error.status ?? 0) >= 500) {
      throw Errors.dependencyUnavailable('Unable to send invitation email right now.');
    }
  }

  // 2. Existing user (or local test fallback): send local Mailpit email with scanner-safe link.
  const sent = await localEmailAdapter.sendLocalEmail(config, {
    to: input.email,
    subject: `You have been invited to ${input.weddingTitle}`,
    textBody: `You have been invited as ${input.role} for ${input.weddingTitle}. Open ${activationBase} and sign in with your account to accept.`,
    htmlBody: `<!doctype html><html><body style="font-family:Georgia,serif;color:#2b2420;background:#faf6f1;padding:32px;"><div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e7dfd5;padding:32px;"><h1 style="font-size:22px;font-weight:500;">Wedding Dashboard Invitation</h1><p>You have been invited to join <strong>${input.weddingTitle}</strong> as <strong>${input.role}</strong>.</p><p><a href="${activationBase}" style="display:inline-block;background:#3b2f2a;color:#fff;text-decoration:none;padding:12px 20px;">Review &amp; Accept Invitation</a></p><p style="font-size:13px;color:#6e625a;">Opening this link shows your invitation details without consuming it automatically. Sign in with your existing account (${input.email}) to accept.</p></div></body></html>`,
  });

  return sent.delivered ? 'local_mailpit' : 'pending_provider';
}

export async function listWeddingTeam(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<TeamOverviewView> {
  const weddingId = requireActiveWedding(principal);
  const userClient = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [membersRes, invitationsRes] = await Promise.all([
    userClient
      .from('wedding_members')
      .select('id, user_id, role, status, revoked_at, profiles!wedding_members_user_id_fkey(id, full_name, email, last_active_at)')
      .eq('wedding_id', weddingId)
      .in('status', ['active', 'invited'])
      .is('revoked_at', null)
      .order('created_at', { ascending: true }),
    userClient
      .from('team_invitations')
      .select('id, email, invitee_name, role, status, expires_at, resend_count, last_sent_at, created_at')
      .eq('wedding_id', weddingId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false }),
  ]);

  if (membersRes.error) {
    throw Errors.forbidden('Unable to load team members for this wedding.');
  }

  const members: TeamMemberView[] = (membersRes.data ?? []).map((row) => {
    const profileRaw = row.profiles as unknown as
      | { id: string; full_name: string; email: string; last_active_at: string | null }
      | Array<{ id: string; full_name: string; email: string; last_active_at: string | null }>
      | null;
    const profile = Array.isArray(profileRaw) ? profileRaw[0] : profileRaw;

    return {
      id: row.user_id,
      membershipId: row.id,
      name: profile?.full_name?.trim() || profile?.email || 'Team member',
      email: profile?.email || '',
      role: row.role as WeddingRole,
      status: row.status === 'invited' ? 'invited' : 'active',
      lastActiveAt: profile?.last_active_at ?? undefined,
    };
  });

  const invitations: PendingTeamInvitationView[] = (invitationsRes.data ?? []).map((inv) => ({
    id: inv.id,
    email: inv.email,
    name: inv.invitee_name || inv.email,
    role: inv.role as WeddingRole,
    status: inv.status as PendingTeamInvitationView['status'],
    expiresAt: inv.expires_at,
    resendCount: inv.resend_count,
    lastSentAt: inv.last_sent_at,
    createdAt: inv.created_at,
  }));

  return { weddingId, members, invitations };
}

export async function createTeamInvitation(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  input: { email: string; name: string; role: Exclude<WeddingRole, 'owner'> },
  trustedOrigin: string,
  requestId: string,
  logger: Logger,
  deps: TeamServiceDeps = {},
) {
  const weddingId = assertUsersManage(principal);
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const localEmailAdapter = deps.localEmailAdapter ?? defaultLocalEmailAdapter;
  const userClient = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const normalizedEmail = input.email.trim().toLowerCase();

  if (normalizedEmail === principal.email.toLowerCase()) {
    throw Errors.conflict('You are already an active member of this wedding.');
  }

  // Prevent duplicate active membership for the same email on this wedding.
  const existingTeam = await listWeddingTeam(config, principal);
  if (existingTeam.members.some((m) => m.email.toLowerCase() === normalizedEmail)) {
    throw Errors.conflict('This person is already an active member of this wedding.');
  }

  const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_MS).toISOString();

  // Insert via user's RLS client (enforces AAL2 + users.manage + non-owner role + tenant isolation).
  const { data: created, error } = await userClient
    .from('team_invitations')
    .insert({
      wedding_id: weddingId,
      email: normalizedEmail,
      invitee_name: input.name.trim(),
      role: input.role,
      invitation_kind: 'team_member',
      status: 'pending',
      invited_by: principal.userId,
      expires_at: expiresAt,
    })
    .select('id, email, invitee_name, role, status, expires_at, resend_count, last_sent_at, created_at')
    .single();

  if (error || !created) {
    if (error?.code === '23505') {
      throw Errors.conflict('A pending invitation already exists for this email address.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to invite this role.');
    }
    throw Errors.dependencyUnavailable('Unable to create team invitation.');
  }

  // Issue 256-bit one-time token (stored ONLY as SHA-256 hash in `app_security.team_invitation_tokens`).
  const opaqueToken = generateOpaqueSessionId();
  const tokenHashHex = await sha256Hex(opaqueToken);
  await store.issueInvitationToken(created.id, tokenHashHex, expiresAt);

  const activeWedding = principal.memberships.find((m) => m.weddingId === weddingId);
  const deliveryMode = await deliverInvitationEmail(
    config,
    {
      email: normalizedEmail,
      inviteeName: input.name.trim(),
      weddingTitle: activeWedding?.weddingTitle ?? 'Wedding Dashboard',
      role: input.role,
      opaqueInviteToken: opaqueToken,
      trustedOrigin,
    },
    localEmailAdapter,
  );

  await store.recordSecurityAudit({
    action: 'team.invitation_created',
    actorKind: 'user',
    actorId: principal.userId,
    weddingId,
    targetResourceId: created.id,
    requestId,
    metadata: { role: input.role, deliveryMode },
    summary: `Invited ${input.name.trim()} as ${input.role}`,
    actorName: principal.fullName,
  });

  logger.info('team.invitation_created', { weddingId, invitationId: created.id, role: input.role, deliveryMode });

  return {
    invitation: {
      id: created.id,
      email: created.email,
      name: created.invitee_name || created.email,
      role: created.role as WeddingRole,
      status: created.status as PendingTeamInvitationView['status'],
      expiresAt: created.expires_at,
      resendCount: created.resend_count,
      lastSentAt: created.last_sent_at,
      createdAt: created.created_at,
    },
    deliveryMode,
  };
}

export async function resendTeamInvitation(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
  trustedOrigin: string,
  requestId: string,
  logger: Logger,
  deps: TeamServiceDeps = {},
) {
  const weddingId = assertUsersManage(principal);
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const localEmailAdapter = deps.localEmailAdapter ?? defaultLocalEmailAdapter;
  const userClient = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data: existing, error: fetchError } = await userClient
    .from('team_invitations')
    .select('id, email, invitee_name, role, status, resend_count')
    .eq('id', invitationId)
    .eq('wedding_id', weddingId)
    .single();

  if (fetchError || !existing) {
    throw Errors.notFound('Team invitation was not found.');
  }
  if (existing.status !== 'pending') {
    throw Errors.conflict('Only pending invitations can be resent.');
  }

  const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_MS).toISOString();
  const nextResendCount = (existing.resend_count ?? 0) + 1;

  const { data: updated, error: updateError } = await userClient
    .from('team_invitations')
    .update({
      expires_at: expiresAt,
      resend_count: nextResendCount,
      last_sent_at: new Date().toISOString(),
    })
    .eq('id', invitationId)
    .eq('wedding_id', weddingId)
    .eq('status', 'pending')
    .select('id, email, invitee_name, role, status, expires_at, resend_count, last_sent_at, created_at')
    .single();

  if (updateError || !updated) {
    throw Errors.forbidden('Unable to resend this invitation.');
  }

  // Rotate token hash (automatically revokes previous unconsumed link!).
  const opaqueToken = generateOpaqueSessionId();
  const tokenHashHex = await sha256Hex(opaqueToken);
  await store.issueInvitationToken(updated.id, tokenHashHex, expiresAt);

  const activeWedding = principal.memberships.find((m) => m.weddingId === weddingId);
  const deliveryMode = await deliverInvitationEmail(
    config,
    {
      email: updated.email,
      inviteeName: updated.invitee_name || updated.email,
      weddingTitle: activeWedding?.weddingTitle ?? 'Wedding Dashboard',
      role: updated.role as WeddingRole,
      opaqueInviteToken: opaqueToken,
      trustedOrigin,
    },
    localEmailAdapter,
  );

  await store.recordSecurityAudit({
    action: 'team.invitation_resent',
    actorKind: 'user',
    actorId: principal.userId,
    weddingId,
    targetResourceId: updated.id,
    requestId,
    metadata: { role: updated.role, resendCount: updated.resend_count, deliveryMode },
    summary: `Resent invitation for ${updated.invitee_name || updated.email}`,
    actorName: principal.fullName,
  });

  logger.info('team.invitation_resent', { weddingId, invitationId: updated.id, resendCount: updated.resend_count });

  return {
    invitation: {
      id: updated.id,
      email: updated.email,
      name: updated.invitee_name || updated.email,
      role: updated.role as WeddingRole,
      status: updated.status as PendingTeamInvitationView['status'],
      expiresAt: updated.expires_at,
      resendCount: updated.resend_count,
      lastSentAt: updated.last_sent_at,
      createdAt: updated.created_at,
    },
    deliveryMode,
  };
}

export async function revokeTeamInvitation(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
  requestId: string,
  logger: Logger,
  deps: TeamServiceDeps = {},
) {
  const weddingId = assertUsersManage(principal);
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const userClient = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data: updated, error } = await userClient
    .from('team_invitations')
    .update({
      status: 'revoked',
      revoked_at: new Date().toISOString(),
      revoked_by: principal.userId,
    })
    .eq('id', invitationId)
    .eq('wedding_id', weddingId)
    .eq('status', 'pending')
    .select('id, email, role')
    .single();

  if (error || !updated) {
    throw Errors.notFound('Pending invitation was not found.');
  }

  await store.revokeInvitationTokens(updated.id);

  await store.recordSecurityAudit({
    action: 'team.invitation_revoked',
    actorKind: 'user',
    actorId: principal.userId,
    weddingId,
    targetResourceId: updated.id,
    requestId,
    metadata: { role: updated.role },
    summary: `Revoked pending ${updated.role} invitation`,
    actorName: principal.fullName,
  });

  logger.info('team.invitation_revoked', { weddingId, invitationId: updated.id });
  return { id: updated.id, status: 'revoked' as const };
}

export async function updateTeamMemberRole(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  targetUserId: string,
  nextRole: Exclude<WeddingRole, 'owner'>,
  requestId: string,
  logger: Logger,
  deps: TeamServiceDeps = {},
): Promise<TeamMemberView> {
  const weddingId = assertUsersManage(principal);
  if (targetUserId === principal.userId) {
    throw Errors.forbidden('You cannot change your own role.');
  }

  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const userClient = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  // Inspect target membership within THIS wedding only via RLS.
  const { data: target, error: targetErr } = await userClient
    .from('wedding_members')
    .select('id, user_id, role, status, profiles!wedding_members_user_id_fkey(id, full_name, email, last_active_at)')
    .eq('wedding_id', weddingId)
    .eq('user_id', targetUserId)
    .eq('status', 'active')
    .is('revoked_at', null)
    .single();

  if (targetErr || !target) {
    throw Errors.notFound('Active team member was not found in this wedding.');
  }

  if (target.role === 'owner' && principal.role !== 'owner') {
    throw Errors.forbidden('Only an active wedding owner may modify an owner membership.');
  }

  const { error: updateError } = await userClient
    .from('wedding_members')
    .update({ role: nextRole })
    .eq('id', target.id)
    .eq('wedding_id', weddingId);

  if (updateError) {
    if (updateError.code === '23514') {
      throw Errors.conflict('Cannot demote the last active owner of this wedding.');
    }
    throw Errors.forbidden(updateError.message || 'Unable to update team member role.');
  }

  const profileRaw = target.profiles as unknown as
    | { id: string; full_name: string; email: string; last_active_at: string | null }
    | Array<{ id: string; full_name: string; email: string; last_active_at: string | null }>
    | null;
  const profile = Array.isArray(profileRaw) ? profileRaw[0] : profileRaw;

  await store.recordSecurityAudit({
    action: 'team.role_changed',
    actorKind: 'user',
    actorId: principal.userId,
    weddingId,
    targetUserId,
    targetResourceId: target.id,
    requestId,
    metadata: { previousRole: target.role, nextRole },
    summary: `Changed ${profile?.full_name || 'team member'} role from ${target.role} to ${nextRole}`,
    actorName: principal.fullName,
  });

  logger.info('team.role_changed', { weddingId, targetUserId, previousRole: target.role, nextRole });

  return {
    id: targetUserId,
    membershipId: target.id,
    name: profile?.full_name?.trim() || profile?.email || 'Team member',
    email: profile?.email || '',
    role: nextRole,
    status: 'active',
    lastActiveAt: profile?.last_active_at ?? undefined,
  };
}

export async function removeTeamMember(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  targetUserId: string,
  requestId: string,
  logger: Logger,
  deps: TeamServiceDeps = {},
) {
  const weddingId = assertUsersManage(principal);
  if (targetUserId === principal.userId) {
    throw Errors.forbidden('You cannot remove your own wedding membership.');
  }

  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const userClient = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data: target, error: targetErr } = await userClient
    .from('wedding_members')
    .select('id, user_id, role, status')
    .eq('wedding_id', weddingId)
    .eq('user_id', targetUserId)
    .eq('status', 'active')
    .is('revoked_at', null)
    .single();

  if (targetErr || !target) {
    throw Errors.notFound('Active team member was not found in this wedding.');
  }

  if (target.role === 'owner' && principal.role !== 'owner') {
    throw Errors.forbidden('Only an active wedding owner may remove an owner membership.');
  }

  // Soft-revoke membership on THIS wedding only.
  // Section 15: do NOT globally revoke sessions so the user's memberships on OTHER weddings remain intact;
  // live RLS checks deny this wedding immediately on their very next request!
  const { error: revokeError } = await userClient
    .from('wedding_members')
    .update({
      status: 'revoked',
      revoked_at: new Date().toISOString(),
    })
    .eq('id', target.id)
    .eq('wedding_id', weddingId);

  if (revokeError) {
    if (revokeError.code === '23514') {
      throw Errors.conflict('Cannot remove the last active owner of this wedding.');
    }
    throw Errors.forbidden(revokeError.message || 'Unable to remove this team member.');
  }

  await store.recordSecurityAudit({
    action: 'team.member_removed',
    actorKind: 'user',
    actorId: principal.userId,
    weddingId,
    targetUserId,
    targetResourceId: target.id,
    requestId,
    metadata: { removedRole: target.role },
    summary: `Removed ${target.role} access from wedding`,
    actorName: principal.fullName,
  });

  logger.info('team.member_removed', { weddingId, targetUserId, removedRole: target.role });
  return { userId: targetUserId, weddingId, status: 'revoked' as const };
}

export async function switchActiveWedding(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  weddingId: string,
  deps: TeamServiceDeps = {},
) {
  if (principal.aal !== 'aal2') {
    throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
  }

  // Re-query live memberships via RLS — never trust stale membership arrays or client claims.
  const liveMemberships = await loadActiveMemberships(config, principal.verifiedAccessToken, principal.userId, 'aal2');
  const match = liveMemberships.find((m) => m.weddingId === weddingId);
  if (!match) {
    throw Errors.forbidden('You do not have active access to the requested wedding.');
  }

  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const updated = await store.setActiveWedding(principal.sessionIdHashHex, weddingId);
  if (updated.status !== 'ok') {
    throw Errors.unauthenticated('Your session is no longer valid.');
  }

  return {
    activeWeddingId: match.weddingId,
    role: match.role,
    permissions: match.permissions,
    memberships: liveMemberships,
  };
}
