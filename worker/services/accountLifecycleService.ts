import { createClient } from '@supabase/supabase-js';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { AuthReadyWorkerConfig } from '../config/env';
import { sha256Hex } from '../crypto/sessionCrypto';
import { createPostgresBffSessionStore } from '../db/sessionStore';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import {
  createBffSessionFromUpstream,
  defaultSupabaseAuthAdapter,
  loadActiveMemberships,
  type BffSessionStoreFactory,
  type LoginResult,
  type SupabaseAuthAdapter,
} from './authService';

/**
 * Phase 3B Account Activation, Invitation Inspection/Acceptance & Password Recovery.
 *
 * Security invariants:
 * - Invitation inspection is strictly read-only and non-consuming so email security
 *   scanners performing GET requests NEVER invalidate or consume one-time links.
 * - New-user activation verifies email identity server-side via Supabase Auth
 *   `verifyOtp({ token_hash, type: 'invite' })`, checks recipient email match, sets
 *   the user's self-chosen password, atomically consumes the one-time token, and
 *   mints an AAL1 BFF session so mandatory TOTP MFA enrollment runs next.
 * - Existing-user invitation acceptance requires an authenticated AAL2 session whose
 *   verified email matches the invitation recipient (blocking forwarded-link hijacks).
 * - Password recovery returns a generic non-enumerating response on request, verifies
 *   recovery tokens server-side, updates the password, revokes ALL BFF & upstream
 *   sessions, and NEVER bypasses existing MFA enrollment.
 */

export interface AccountLifecycleDeps {
  storeFactory?: BffSessionStoreFactory;
  authAdapter?: SupabaseAuthAdapter;
}

export function maskEmailAddress(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.length <= 2 ? local.slice(0, 1) : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}

export async function inspectTeamInvitation(
  config: AuthReadyWorkerConfig,
  inviteToken: string,
  deps: AccountLifecycleDeps = {},
) {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const tokenHashHex = await sha256Hex(inviteToken);
  const result = await store.inspectInvitation(tokenHashHex);

  if (result.status !== 'pending') {
    return {
      status: result.status,
      valid: false as const,
    };
  }

  return {
    status: 'pending' as const,
    valid: true as const,
    weddingTitle: result.weddingTitle,
    maskedEmail: maskEmailAddress(result.email),
    inviteeName: result.inviteeName,
    role: result.role,
    invitationKind: result.invitationKind,
    expiresAt: result.expiresAt,
    existingAccount: result.existingAccount,
  };
}

export async function activateInvitedAccount(
  config: AuthReadyWorkerConfig,
  input: {
    inviteToken: string;
    tokenHash: string;
    fullName: string;
    password: string;
  },
  requestId: string,
  logger: Logger,
  deps: AccountLifecycleDeps = {},
): Promise<LoginResult> {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = deps.authAdapter ?? defaultSupabaseAuthAdapter;

  if (!authAdapter.verifyEmailTokenHash || !authAdapter.updatePasswordWithToken) {
    throw Errors.notConfigured('Account activation adapter is not configured.');
  }

  // 1. Pre-check the BFF one-time invitation token before consuming upstream email OTP.
  const inviteTokenHashHex = await sha256Hex(input.inviteToken);
  const inspected = await store.inspectInvitation(inviteTokenHashHex);
  if (inspected.status === 'accepted') {
    throw Errors.conflict('This invitation has already been accepted. Please sign in.');
  }
  if (inspected.status === 'revoked') {
    throw Errors.forbidden('This invitation has been revoked. Contact the wedding owner for a new invitation.');
  }
  if (inspected.status === 'expired') {
    throw Errors.validation('This invitation has expired. Ask the wedding owner to resend it.');
  }
  if (inspected.status !== 'pending') {
    throw Errors.notFound('This invitation link is invalid.');
  }

  // 2. Cryptographically verify the recipient's email address via Supabase Auth `verifyOtp`.
  const verifiedUpstream = await authAdapter.verifyEmailTokenHash(config, input.tokenHash, 'invite');

  // 3. Strictly verify the confirmed email identity matches the invited recipient.
  if (verifiedUpstream.email.toLowerCase() !== inspected.email.toLowerCase()) {
    await authAdapter.signOutUpstream(config, verifiedUpstream.accessToken, 'local');
    throw Errors.forbidden('This email verification token does not match the invited recipient.');
  }

  // 4. Set the user's self-chosen password & display name inside Supabase Auth.
  await authAdapter.updatePasswordWithToken(config, verifiedUpstream.accessToken, input.password, input.fullName);

  // 5. Atomically consume the one-time invitation token & activate wedding membership.
  const accepted = await store.acceptInvitation({
    tokenHashHex: inviteTokenHashHex,
    userId: verifiedUpstream.userId,
    userEmail: verifiedUpstream.email,
    fullName: input.fullName,
    requestId,
  });

  if (accepted.status !== 'accepted') {
    await authAdapter.signOutUpstream(config, verifiedUpstream.accessToken, 'local');
    if (accepted.status === 'already_accepted') {
      throw Errors.conflict('This invitation has already been accepted. Please sign in.');
    }
    if (accepted.status === 'revoked') {
      throw Errors.forbidden('This invitation has been revoked.');
    }
    if (accepted.status === 'expired') {
      throw Errors.validation('This invitation has expired.');
    }
    throw Errors.forbidden('This invitation cannot be accepted with this account.');
  }

  // 6. Re-authenticate with the newly created password so the BFF holds a clean, fresh upstream session.
  //    (Falls back to verifiedUpstream if a mocked adapter is used in unit tests.)
  let freshUpstream = verifiedUpstream;
  try {
    freshUpstream = await authAdapter.signInWithPassword(config, verifiedUpstream.email, input.password);
  } catch {
    freshUpstream = verifiedUpstream;
  }

  await store.recordSecurityAudit({
    action: 'account.activated',
    actorKind: 'user',
    actorId: freshUpstream.userId,
    weddingId: accepted.weddingId,
    targetUserId: freshUpstream.userId,
    targetResourceId: accepted.invitationId,
    requestId,
    metadata: { role: accepted.role, invitationKind: accepted.invitationKind },
    summary: 'Activated account and verified email address',
    actorName: input.fullName,
  });

  logger.info('auth.account_activated', {
    userId: freshUpstream.userId,
    weddingId: accepted.weddingId,
    role: accepted.role,
  });

  // 7. Create AAL1 BFF session so the frontend immediately guides the user through mandatory TOTP MFA enrollment.
  return createBffSessionFromUpstream(
    config,
    { ...freshUpstream, fullName: input.fullName },
    requestId,
    store,
    accepted.weddingId,
  );
}

export async function acceptInvitationForExistingUser(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  inviteToken: string,
  requestId: string,
  logger: Logger,
  deps: AccountLifecycleDeps = {},
) {
  if (principal.aal !== 'aal2') {
    throw Errors.forbidden('Complete authenticator verification (AAL2) before accepting a team invitation.');
  }

  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const inviteTokenHashHex = await sha256Hex(inviteToken);

  const accepted = await store.acceptInvitation({
    tokenHashHex: inviteTokenHashHex,
    userId: principal.userId,
    userEmail: principal.email,
    fullName: principal.fullName,
    requestId,
  });

  if (accepted.status === 'not_found') {
    throw Errors.notFound('This invitation link is invalid.');
  }
  if (accepted.status === 'already_accepted') {
    throw Errors.conflict('This invitation has already been accepted.');
  }
  if (accepted.status === 'revoked') {
    throw Errors.forbidden('This invitation has been revoked.');
  }
  if (accepted.status === 'expired') {
    throw Errors.validation('This invitation has expired. Ask the wedding owner to resend it.');
  }
  if (accepted.status === 'recipient_mismatch') {
    throw Errors.forbidden('This invitation belongs to a different email address. Sign in with the invited account.');
  }
  if (accepted.status !== 'accepted') {
    throw Errors.forbidden('Unable to accept this invitation.');
  }

  // Switch active wedding to the newly accepted wedding while preserving all other memberships.
  await store.setActiveWedding(principal.sessionIdHashHex, accepted.weddingId);
  const memberships = await loadActiveMemberships(config, principal.verifiedAccessToken, principal.userId, 'aal2');

  logger.info('team.invitation_accepted_existing_user', {
    userId: principal.userId,
    weddingId: accepted.weddingId,
    role: accepted.role,
  });

  return {
    status: 'accepted' as const,
    weddingId: accepted.weddingId,
    role: accepted.role,
    memberships,
    requestId,
  };
}

export async function requestPasswordRecovery(
  config: AuthReadyWorkerConfig,
  email: string,
  trustedOrigin: string,
  requestId: string,
  logger: Logger,
  deps: AccountLifecycleDeps = {},
) {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = deps.authAdapter ?? defaultSupabaseAuthAdapter;

  if (!authAdapter.requestPasswordRecovery) {
    throw Errors.notConfigured('Password recovery adapter is not configured.');
  }

  // Fixed trusted destination (zero open redirect risk).
  const safeRedirectTo = `${trustedOrigin}/dashboard/reset-password`;
  await authAdapter.requestPasswordRecovery(config, email.toLowerCase(), safeRedirectTo);

  // Record audit without leaking whether email exists in response.
  await store.recordSecurityAudit({
    action: 'password.recovery_requested',
    actorKind: 'system',
    requestId,
    metadata: { emailDomain: email.split('@')[1]?.toLowerCase() ?? 'unknown' },
  });

  logger.info('auth.password_recovery_requested');

  return {
    status: 'submitted' as const,
    message: 'If an account exists for that email address, a password recovery link has been sent.',
    requestId,
  };
}

export async function confirmPasswordRecovery(
  config: AuthReadyWorkerConfig,
  input: { tokenHash: string; newPassword: string },
  requestId: string,
  logger: Logger,
  deps: AccountLifecycleDeps = {},
) {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = deps.authAdapter ?? defaultSupabaseAuthAdapter;

  if (!authAdapter.verifyEmailTokenHash || !authAdapter.updatePasswordWithToken) {
    throw Errors.notConfigured('Password recovery adapter is not configured.');
  }

  // 1. Verify one-time recovery token server-side via Supabase Auth.
  const verified = await authAdapter.verifyEmailTokenHash(config, input.tokenHash, 'recovery');

  // 2. Update password via Supabase Auth using the verified recovery session.
  //    Note: GoTrue v2.198.0 rejects `PUT /auth/v1/user` at AAL1 when a user already has
  //    a verified TOTP MFA factor enrolled (`insufficient_aal`). Strictly AFTER GoTrue
  //    cryptographically verifies the one-time `recovery` token above, fall back to
  //    server-side `admin.updateUserById` so MFA-enrolled users can recover their password
  //    WITHOUT weakening or bypassing their enrolled MFA factor!
  try {
    await authAdapter.updatePasswordWithToken(config, verified.accessToken, input.newPassword);
  } catch (err) {
    const isAuthOrAalReject =
      err instanceof Error &&
      err.name === 'ApiError' &&
      ((err as { code?: string }).code === 'UNAUTHENTICATED' || (err as { code?: string }).code === 'FORBIDDEN');

    if (!isAuthOrAalReject || !config.supabaseServiceRoleKey) {
      throw err;
    }

    const adminClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { error: adminErr } = await adminClient.auth.admin.updateUserById(verified.userId, {
      password: input.newPassword,
    });
    if (adminErr) {
      throw Errors.validation(adminErr.message || 'Password does not meet security requirements.');
    }
  }

  // 3. Immediately revoke ALL active BFF sessions for this user AND revoke upstream sessions globally.
  const revokedBffCount = await store.revokeUser(verified.userId, 'password_recovered');
  await authAdapter.signOutUpstream(config, verified.accessToken, 'global');

  // 4. Record security audit event (zero passwords or recovery links stored).
  await store.recordSecurityAudit({
    action: 'password.recovery_completed',
    actorKind: 'user',
    actorId: verified.userId,
    targetUserId: verified.userId,
    requestId,
    metadata: { revokedSessions: revokedBffCount },
  });

  logger.info('auth.password_recovery_completed', {
    userId: verified.userId,
    revokedSessions: revokedBffCount,
  });

  // 5. Do NOT mint an AAL2 session — user must sign in with new password AND complete existing MFA!
  return {
    status: 'password_updated' as const,
    mfaRequiredOnNextSignIn: true as const,
    message: 'Your password has been updated and previous sessions have been signed out. Sign in with your new password and authenticator app.',
    requestId,
  };
}
