import { deriveSessionCsrfToken } from '../auth/csrfTokens';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { AuthReadyWorkerConfig, WorkerConfig } from '../config/env';
import { encryptSessionToken, generateOpaqueSessionId, sha256Hex } from '../crypto/sessionCrypto';
import { createPostgresBffSessionStore, type BffSessionStore } from '../db/sessionStore';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type { AuthSessionResponseView } from '../schemas/auth';
import {
  defaultSupabaseAuthAdapter,
  extractClaimsFromVerifiedJwt,
  loadActiveMemberships,
  type BffSessionStoreFactory,
  type SupabaseAuthAdapter,
} from './authService';

/**
 * Real Supabase Auth TOTP MFA service (Phase 3B).
 *
 * Security invariants:
 * - Uses native Supabase Auth GoTrue MFA endpoints (`/auth/v1/factors`, `/challenge`, `/verify`).
 * - NEVER fabricates AAL2 claims; every verified MFA response is cryptographically re-verified
 *   via Supabase Auth `getUser(accessToken)` and must carry an authentic `aal === 'aal2'` claim.
 * - NEVER logs TOTP secrets, QR code SVG/URIs, or 6-digit verification codes.
 * - Atomically rotates the opaque BFF session identifier, updates encrypted tokens, rotates CSRF,
 *   clears any in-flight refresh lease, and preserves original absolute session expiration.
 * - AAL1 sessions may cancel ONLY `unverified` incomplete enrollments and can NEVER remove a
 *   `verified` factor. Even at AAL2, the user's last verified factor cannot be removed.
 */

export interface SafeMfaFactorView {
  readonly id: string;
  readonly friendlyName: string;
  readonly factorType: 'totp';
  readonly status: 'verified' | 'unverified';
  readonly createdAt: string;
}

export interface MfaEnrollmentResult {
  readonly factorId: string;
  readonly friendlyName: string;
  readonly qrCodeSvg: string;
  readonly secret: string;
  readonly uri: string;
}

export interface MfaChallengeResult {
  readonly factorId: string;
  readonly challengeId: string;
  readonly expiresAt: string;
}

export interface MfaVerifyElevationResult {
  readonly newOpaqueSessionId: string;
  readonly view: AuthSessionResponseView;
}

export interface SupabaseMfaAdapter {
  listFactors(config: WorkerConfig, accessToken: string): Promise<SafeMfaFactorView[]>;
  enrollTotp(config: WorkerConfig, accessToken: string, friendlyName: string): Promise<MfaEnrollmentResult>;
  createChallenge(config: WorkerConfig, accessToken: string, factorId: string): Promise<MfaChallengeResult>;
  verifyChallenge(
    config: WorkerConfig,
    accessToken: string,
    factorId: string,
    challengeId: string,
    code: string,
  ): Promise<{ accessToken: string; refreshToken: string; expiresAtIso: string }>;
  deleteFactor(config: WorkerConfig, accessToken: string, factorId: string): Promise<void>;
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { msg?: string; message?: string; error_description?: string };
    return body.msg ?? body.message ?? body.error_description ?? fallback;
  } catch {
    return fallback;
  }
}

export const defaultSupabaseMfaAdapter: SupabaseMfaAdapter = {
  async listFactors(config, accessToken) {
    let res: Response;
    try {
      res = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (!res.ok) {
      if (res.status >= 500) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      throw Errors.unauthenticated('Your session could not be verified. Please sign in again.');
    }

    const user = (await res.json()) as {
      factors?: Array<{
        id?: string;
        friendly_name?: string;
        factor_type?: string;
        status?: string;
        created_at?: string;
      }>;
    };

    const raw = Array.isArray(user.factors) ? user.factors : [];
    return raw
      .filter((f) => f.id && f.factor_type === 'totp' && (f.status === 'verified' || f.status === 'unverified'))
      .map((f) => ({
        id: f.id!,
        friendlyName: f.friendly_name?.trim() || 'Authenticator app',
        factorType: 'totp' as const,
        status: f.status as 'verified' | 'unverified',
        createdAt: f.created_at ?? new Date().toISOString(),
      }));
  },

  async enrollTotp(config, accessToken, friendlyName) {
    let res: Response;
    try {
      res = await fetch(`${config.supabaseUrl}/auth/v1/factors`, {
        method: 'POST',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          factor_type: 'totp',
          friendly_name: friendlyName,
          issuer: 'Wedding Dashboard',
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (!res.ok) {
      const msg = await parseErrorMessage(res, 'Unable to start authenticator enrollment.');
      if (res.status >= 500) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      if (res.status === 422 || res.status === 409) {
        throw Errors.conflict(msg);
      }
      if (res.status === 429) {
        throw Errors.rateLimited('Too many enrollment attempts. Please wait before trying again.');
      }
      throw Errors.forbidden(msg);
    }

    const data = (await res.json()) as {
      id?: string;
      friendly_name?: string;
      totp?: { qr_code?: string; secret?: string; uri?: string };
    };

    if (!data.id || !data.totp?.secret || !data.totp?.qr_code || !data.totp?.uri) {
      throw Errors.dependencyUnavailable('Authenticator enrollment response was incomplete.');
    }

    return {
      factorId: data.id,
      friendlyName: data.friendly_name?.trim() || friendlyName,
      qrCodeSvg: data.totp.qr_code,
      secret: data.totp.secret,
      uri: data.totp.uri,
    };
  },

  async createChallenge(config, accessToken, factorId) {
    let res: Response;
    try {
      res = await fetch(`${config.supabaseUrl}/auth/v1/factors/${encodeURIComponent(factorId)}/challenge`, {
        method: 'POST',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (!res.ok) {
      const msg = await parseErrorMessage(res, 'Unable to start verification challenge.');
      if (res.status >= 500) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      if (res.status === 404) {
        throw Errors.notFound('Authenticator factor was not found.');
      }
      if (res.status === 429) {
        throw Errors.rateLimited('Too many verification attempts. Please wait before trying again.');
      }
      throw Errors.validation(msg);
    }

    const data = (await res.json()) as { id?: string; expires_at?: number | string };
    if (!data.id) {
      throw Errors.dependencyUnavailable('Verification challenge response was incomplete.');
    }

    const expiresAt =
      typeof data.expires_at === 'number'
        ? new Date(data.expires_at * 1000).toISOString()
        : typeof data.expires_at === 'string'
          ? data.expires_at
          : new Date(Date.now() + 300_000).toISOString();

    return { factorId, challengeId: data.id, expiresAt };
  },

  async verifyChallenge(config, accessToken, factorId, challengeId, code) {
    let res: Response;
    try {
      res = await fetch(`${config.supabaseUrl}/auth/v1/factors/${encodeURIComponent(factorId)}/verify`, {
        method: 'POST',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          challenge_id: challengeId,
          code,
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (!res.ok) {
      const msg = await parseErrorMessage(res, 'Invalid or expired verification code.');
      if (res.status >= 500) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      if (res.status === 429) {
        throw Errors.rateLimited('Too many verification attempts. Please wait before trying again.');
      }
      const lower = msg.toLowerCase();
      if (lower.includes('expired')) {
        throw Errors.validation('This verification challenge has expired. Request a new code and try again.');
      }
      throw Errors.validation('Invalid verification code. Check your authenticator app and try again.');
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      expires_at?: number;
    };

    if (!data.access_token || !data.refresh_token) {
      throw Errors.dependencyUnavailable('Multi-factor verification did not issue a valid session.');
    }

    const claims = extractClaimsFromVerifiedJwt(data.access_token);
    const expiresAtIso = data.expires_at
      ? new Date(data.expires_at * 1000).toISOString()
      : data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : claims.expIso;

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAtIso,
    };
  },

  async deleteFactor(config, accessToken, factorId) {
    let res: Response;
    try {
      res = await fetch(`${config.supabaseUrl}/auth/v1/factors/${encodeURIComponent(factorId)}`, {
        method: 'DELETE',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (!res.ok) {
      const msg = await parseErrorMessage(res, 'Unable to remove authenticator factor.');
      if (res.status >= 500) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      if (res.status === 404) {
        throw Errors.notFound('Authenticator factor was not found.');
      }
      throw Errors.forbidden(msg);
    }
  },
};

export interface MfaServiceDeps {
  storeFactory?: BffSessionStoreFactory;
  authAdapter?: SupabaseAuthAdapter;
  mfaAdapter?: SupabaseMfaAdapter;
}

export async function getMfaStatus(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  deps: MfaServiceDeps = {},
) {
  const mfaAdapter = deps.mfaAdapter ?? defaultSupabaseMfaAdapter;
  const factors = await mfaAdapter.listFactors(config, principal.verifiedAccessToken);
  const verifiedFactors = factors.filter((f) => f.status === 'verified');
  const unverifiedFactors = factors.filter((f) => f.status === 'unverified');

  return {
    aal: principal.aal,
    mfaRequired: principal.aal !== 'aal2',
    hasVerifiedFactor: verifiedFactors.length > 0,
    verifiedFactors,
    unverifiedFactors,
  };
}

export async function startTotpEnrollment(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  friendlyName: string | undefined,
  logger: Logger,
  deps: MfaServiceDeps = {},
): Promise<MfaEnrollmentResult> {
  const mfaAdapter = deps.mfaAdapter ?? defaultSupabaseMfaAdapter;
  const existing = await mfaAdapter.listFactors(config, principal.verifiedAccessToken);
  const verifiedCount = existing.filter((f) => f.status === 'verified').length;

  // Adding a second authenticator requires an already-elevated AAL2 session.
  // An AAL1 user who already has a verified factor must verify that factor (not enroll a bypass).
  if (verifiedCount > 0 && principal.aal !== 'aal2') {
    throw Errors.forbidden('Verify your existing authenticator app before enrolling an additional factor.');
  }

  // Safely clean up abandoned incomplete enrollments so retries never collide on friendlyName.
  const staleUnverified = existing.filter((f) => f.status === 'unverified');
  for (const stale of staleUnverified) {
    await mfaAdapter.deleteFactor(config, principal.verifiedAccessToken, stale.id).catch(() => {});
  }

  const label = friendlyName?.trim() || (verifiedCount === 0 ? 'Primary Authenticator' : `Backup Authenticator ${verifiedCount + 1}`);
  const enrolled = await mfaAdapter.enrollTotp(config, principal.verifiedAccessToken, label);

  // NEVER log secret, qrCodeSvg, or uri.
  logger.info('auth.mfa_enrollment_started', { userId: principal.userId, factorId: enrolled.factorId });
  return enrolled;
}

export async function createMfaChallenge(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  factorId: string,
  deps: MfaServiceDeps = {},
): Promise<MfaChallengeResult> {
  const mfaAdapter = deps.mfaAdapter ?? defaultSupabaseMfaAdapter;
  return mfaAdapter.createChallenge(config, principal.verifiedAccessToken, factorId);
}

export async function verifyMfaAndElevateSession(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  input: { factorId: string; challengeId: string; code: string },
  requestId: string,
  logger: Logger,
  deps: MfaServiceDeps = {},
): Promise<MfaVerifyElevationResult> {
  const store: BffSessionStore = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = deps.authAdapter ?? defaultSupabaseAuthAdapter;
  const mfaAdapter = deps.mfaAdapter ?? defaultSupabaseMfaAdapter;

  // Check whether factor was unverified before verification (so we distinguish initial enrollment vs login challenge).
  const preFactors = await mfaAdapter.listFactors(config, principal.verifiedAccessToken);
  const targetFactor = preFactors.find((f) => f.id === input.factorId);
  const wasEnrollment = targetFactor?.status === 'unverified';

  // 1. Verify TOTP challenge with real Supabase Auth.
  const verifiedTokens = await mfaAdapter.verifyChallenge(
    config,
    principal.verifiedAccessToken,
    input.factorId,
    input.challengeId,
    input.code,
  );

  // 2. Cryptographically re-verify the newly issued access token and confirm authentic `aal === 'aal2'`.
  const verifiedClaims = await authAdapter.verifyAccessToken(config, verifiedTokens.accessToken);
  if (!verifiedClaims || verifiedClaims.userId !== principal.userId || verifiedClaims.aal !== 'aal2') {
    logger.warn('auth.mfa_aal2_claim_missing', { userId: principal.userId });
    throw Errors.forbidden('Multi-factor verification did not produce a verified AAL2 session.');
  }

  // 3. Mint brand-new 256-bit opaque session ID, new encrypted token pair, and rotated CSRF token.
  const newOpaqueSessionId = generateOpaqueSessionId();
  const newSessionIdHashHex = await sha256Hex(newOpaqueSessionId);
  const nextVersion = principal.sessionVersion + 1;
  const newCsrfToken = await deriveSessionCsrfToken(config.csrfSigningSecret, newSessionIdHashHex, nextVersion);
  const newCsrfTokenHashHex = await sha256Hex(newCsrfToken);

  const [encAccess, encRefresh] = await Promise.all([
    encryptSessionToken(verifiedTokens.accessToken, config.sessionKeyRing, {
      userId: verifiedClaims.userId,
      purpose: 'access',
    }),
    encryptSessionToken(verifiedTokens.refreshToken, config.sessionKeyRing, {
      userId: verifiedClaims.userId,
      purpose: 'refresh',
    }),
  ]);

  // 4. Atomically elevate & rotate in PostgreSQL (invalidates old session ID & fences stale refreshes).
  const elevated = await store.elevateToAal2({
    oldSessionIdHashHex: principal.sessionIdHashHex,
    newSessionIdHashHex,
    newCsrfTokenHashHex,
    supabaseSessionId: verifiedClaims.supabaseSessionId,
    accessTokenCiphertextB64: encAccess.ciphertextB64,
    accessTokenNonceB64: encAccess.nonceB64,
    refreshTokenCiphertextB64: encRefresh.ciphertextB64,
    refreshTokenNonceB64: encRefresh.nonceB64,
    keyVersion: encAccess.keyVersion,
    accessTokenExpiresAt: verifiedTokens.expiresAtIso,
    idleTimeoutSeconds: config.sessionIdleTimeoutSeconds,
  });

  if (elevated.status !== 'elevated') {
    throw Errors.unauthenticated('Your session expired during verification. Please sign in again.');
  }

  // Re-derive CSRF token with the exact DB-returned version so it always stays in lockstep even if a refresh raced.
  const finalCsrfToken =
    elevated.version === nextVersion
      ? newCsrfToken
      : await deriveSessionCsrfToken(config.csrfSigningSecret, newSessionIdHashHex, elevated.version);

  // 5. Hydrate live AAL2 wedding memberships via RLS.
  const memberships = await loadActiveMemberships(config, verifiedTokens.accessToken, verifiedClaims.userId, 'aal2');
  const stored = await store.get(newSessionIdHashHex);
  const activeMembership =
    (stored?.activeWeddingId ? memberships.find((m) => m.weddingId === stored.activeWeddingId) : undefined) ??
    memberships[0] ??
    null;

  // 6. Record sanitized security audit events (zero secrets or TOTP codes).
  if (wasEnrollment) {
    await store.recordSecurityAudit({
      action: 'mfa.enrolled',
      actorKind: 'user',
      actorId: verifiedClaims.userId,
      weddingId: activeMembership?.weddingId ?? null,
      targetUserId: verifiedClaims.userId,
      targetResourceId: input.factorId,
      requestId,
      metadata: { factorType: 'totp' },
      summary: activeMembership ? 'Completed authenticator MFA enrollment' : null,
      actorName: verifiedClaims.fullName,
    });
  }
  await store.recordSecurityAudit({
    action: 'mfa.verified',
    actorKind: 'user',
    actorId: verifiedClaims.userId,
    weddingId: activeMembership?.weddingId ?? null,
    targetUserId: verifiedClaims.userId,
    targetResourceId: input.factorId,
    requestId,
    metadata: { aal: 'aal2', sessionRotated: true },
  });

  logger.info('auth.mfa_verified_aal2', { userId: verifiedClaims.userId, wasEnrollment });

  const view: AuthSessionResponseView = {
    authenticated: true,
    status: 'authenticated',
    mfaRequired: false,
    aal: 'aal2',
    user: activeMembership
      ? {
          id: verifiedClaims.userId,
          name: verifiedClaims.fullName,
          email: verifiedClaims.email,
          role: activeMembership.role,
          status: 'active',
        }
      : {
          id: verifiedClaims.userId,
          name: verifiedClaims.fullName,
          email: verifiedClaims.email,
        },
    activeWeddingId: activeMembership?.weddingId ?? null,
    memberships,
    permissions: activeMembership ? activeMembership.permissions : [],
    issuedAt: elevated.createdAt,
    expiresAt: elevated.absoluteExpiresAt,
    idleExpiresAt: elevated.idleExpiresAt,
    csrfToken: finalCsrfToken,
    requestId,
  };

  return { newOpaqueSessionId, view };
}

export async function cancelOrRemoveMfaFactor(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  factorId: string,
  requestId: string,
  logger: Logger,
  deps: MfaServiceDeps = {},
): Promise<void> {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const mfaAdapter = deps.mfaAdapter ?? defaultSupabaseMfaAdapter;

  const factors = await mfaAdapter.listFactors(config, principal.verifiedAccessToken);
  const target = factors.find((f) => f.id === factorId);
  if (!target) {
    throw Errors.notFound('Authenticator factor was not found.');
  }

  if (target.status === 'verified') {
    // Section 7: NEVER allow removing a verified MFA factor from an AAL1 session.
    if (principal.aal !== 'aal2') {
      throw Errors.forbidden('Removing a verified authenticator factor requires AAL2 verification.');
    }
    const verifiedCount = factors.filter((f) => f.status === 'verified').length;
    if (verifiedCount <= 1) {
      throw Errors.forbidden(
        'Mandatory MFA requires at least one verified authenticator app. Enroll a replacement authenticator first or initiate MFA recovery.',
      );
    }
  }

  await mfaAdapter.deleteFactor(config, principal.verifiedAccessToken, factorId);

  if (target.status === 'verified') {
    await store.recordSecurityAudit({
      action: 'mfa.factor_removed',
      actorKind: 'user',
      actorId: principal.userId,
      weddingId: principal.weddingId || null,
      targetUserId: principal.userId,
      targetResourceId: factorId,
      requestId,
      metadata: { factorType: 'totp' },
    });
  }

  logger.info('auth.mfa_factor_deleted', { userId: principal.userId, status: target.status });
}

export async function requestMfaRecovery(
  config: AuthReadyWorkerConfig,
  principal: AuthenticatedPrincipal,
  reason: string,
  requestId: string,
  logger: Logger,
  deps: MfaServiceDeps = {},
) {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const ticket = await store.createMfaRecoveryRequest(principal.userId, reason, requestId);

  logger.info('auth.mfa_recovery_requested', { userId: principal.userId, ticketId: ticket.ticketId });

  return {
    status: ticket.status,
    ticketId: ticket.ticketId,
    requestedAt: ticket.requestedAt,
    expiresAt: ticket.expiresAt,
    mfaBypassed: false as const,
    instructions:
      'Your recovery request has been logged for out-of-band identity verification by Eva Coding Studio. Email-only MFA bypasses are disabled to protect wedding records. Once verified, all existing sessions will be revoked and you will enroll a new authenticator app.',
  };
}
