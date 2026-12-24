import { createClient } from '@supabase/supabase-js';
import { ROLE_PERMISSIONS } from '../auth/authorization';
import { deriveSessionCsrfToken } from '../auth/csrfTokens';
import type { AuthAssuranceLevel, AuthContext, WeddingMembershipSummary, WeddingRole } from '../auth/types';
import type { AuthReadyWorkerConfig, WorkerConfig } from '../config/env';
import {
  decryptSessionToken,
  encryptSessionToken,
  generateOpaqueSessionId,
  isValidOpaqueSessionId,
  SessionCryptoError,
  sha256Hex,
} from '../crypto/sessionCrypto';
import { createPostgresBffSessionStore, type BffSessionStore, type StoredBffSession } from '../db/sessionStore';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type { AuthSessionResponseView, SafeAuthUserView } from '../schemas/auth';

/**
 * Real Supabase Auth + PostgreSQL ACID BFF session lifecycle service (Phase 3A + 3B).
 *
 * Security invariants:
 * - Passwords are sent only to Supabase Auth via request-scoped server clients.
 * - Every access token is verified server-side via Supabase Auth `getUser(jwt)`.
 * - AAL (`aal1` | `aal2`) is read exclusively from verified Supabase JWT claims.
 * - Opaque 256-bit session IDs are hashed with SHA-256; tokens are AES-256-GCM encrypted.
 * - Concurrent refresh rotation uses transactional bounded leases + version fencing.
 * - Wedding memberships are loaded live on every request via RLS (never permanently cached).
 */

export interface VerifiedUpstreamAuthResult {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  readonly aal: AuthAssuranceLevel;
  readonly supabaseSessionId: string | null;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessTokenExpiresAt: string;
}

export interface VerifiedUserClaims {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  readonly aal: AuthAssuranceLevel;
  readonly supabaseSessionId: string | null;
}

export interface SupabaseAuthAdapter {
  signInWithPassword(config: WorkerConfig, email: string, password: string): Promise<VerifiedUpstreamAuthResult>;
  verifyAccessToken(config: WorkerConfig, accessToken: string): Promise<VerifiedUserClaims | null>;
  refreshSession(config: WorkerConfig, refreshToken: string): Promise<VerifiedUpstreamAuthResult>;
  signOutUpstream(config: WorkerConfig, accessToken: string, scope?: 'local' | 'global'): Promise<void>;
  verifyEmailTokenHash?(
    config: WorkerConfig,
    tokenHash: string,
    type: 'invite' | 'recovery' | 'email',
  ): Promise<VerifiedUpstreamAuthResult>;
  updatePasswordWithToken?(
    config: WorkerConfig,
    accessToken: string,
    password: string,
    fullName?: string,
  ): Promise<void>;
  requestPasswordRecovery?(config: WorkerConfig, email: string, redirectTo: string): Promise<void>;
}

export type BffSessionStoreFactory = (config: WorkerConfig) => BffSessionStore;

/**
 * Decodes payload claims ONLY AFTER Supabase Auth `getUser(accessToken)` has
 * cryptographically verified the JWT signature, issuer, audience, and expiry.
 */
export function extractClaimsFromVerifiedJwt(verifiedJwt: string): {
  aal: AuthAssuranceLevel;
  sessionId: string | null;
  expIso: string;
} {
  const parts = verifiedJwt.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return { aal: 'aal1', sessionId: null, expIso: new Date(Date.now() + 300_000).toISOString() };
  }
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '=');
    const parsed = JSON.parse(atob(padded)) as { aal?: unknown; session_id?: unknown; exp?: unknown };
    const aal: AuthAssuranceLevel = parsed.aal === 'aal2' ? 'aal2' : 'aal1';
    const sessionId = typeof parsed.session_id === 'string' ? parsed.session_id : null;
    const expIso =
      typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)
        ? new Date(parsed.exp * 1000).toISOString()
        : new Date(Date.now() + 300_000).toISOString();
    return { aal, sessionId, expIso };
  } catch {
    return { aal: 'aal1', sessionId: null, expIso: new Date(Date.now() + 300_000).toISOString() };
  }
}

export function createAuthOnlySupabaseClient(config: WorkerConfig) {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

function isNetworkOrUpstreamOutage(error: { status?: number; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (typeof error.status === 'number' && error.status >= 500) return true;
  const msg = (error.message ?? '').toLowerCase();
  return msg.includes('fetch') || msg.includes('network') || msg.includes('timeout') || msg.includes('econnrefused');
}

export const defaultSupabaseAuthAdapter: SupabaseAuthAdapter = {
  async signInWithPassword(config, email, password) {
    const client = createAuthOnlySupabaseClient(config);
    let data;
    let error;
    try {
      ({ data, error } = await client.auth.signInWithPassword({ email, password }));
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (error || !data?.session?.access_token || !data.session.refresh_token) {
      if (isNetworkOrUpstreamOutage(error)) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      throw Errors.unauthenticated('Invalid email or password.');
    }

    const verified = await this.verifyAccessToken(config, data.session.access_token);
    if (!verified) {
      throw Errors.unauthenticated('Invalid email or password.');
    }

    const claims = extractClaimsFromVerifiedJwt(data.session.access_token);
    const expiresAtIso = data.session.expires_at
      ? new Date(data.session.expires_at * 1000).toISOString()
      : claims.expIso;

    return {
      userId: verified.userId,
      email: verified.email,
      fullName: verified.fullName,
      aal: verified.aal,
      supabaseSessionId: verified.supabaseSessionId,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      accessTokenExpiresAt: expiresAtIso,
    };
  },

  async verifyAccessToken(config, accessToken) {
    const client = createAuthOnlySupabaseClient(config);
    try {
      const { data, error } = await client.auth.getUser(accessToken);
      if (error || !data?.user?.id || !data.user.email) {
        if (isNetworkOrUpstreamOutage(error)) {
          throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
        }
        return null;
      }

      const claims = extractClaimsFromVerifiedJwt(accessToken);
      const rawMeta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
      const fullName =
        typeof rawMeta.full_name === 'string' && rawMeta.full_name.trim() ? rawMeta.full_name.trim() : data.user.email;

      return {
        userId: data.user.id,
        email: data.user.email,
        fullName,
        aal: claims.aal,
        supabaseSessionId: claims.sessionId,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'ApiError') throw err;
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }
  },

  async refreshSession(config, refreshToken) {
    const client = createAuthOnlySupabaseClient(config);
    let data;
    let error;
    try {
      ({ data, error } = await client.auth.refreshSession({ refresh_token: refreshToken }));
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (error || !data?.session?.access_token || !data.session.refresh_token) {
      if (isNetworkOrUpstreamOutage(error)) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      throw Errors.unauthenticated('Your session has expired. Please sign in again.');
    }

    const verified = await this.verifyAccessToken(config, data.session.access_token);
    if (!verified) {
      throw Errors.unauthenticated('Your session has expired. Please sign in again.');
    }

    const claims = extractClaimsFromVerifiedJwt(data.session.access_token);
    const expiresAtIso = data.session.expires_at
      ? new Date(data.session.expires_at * 1000).toISOString()
      : claims.expIso;

    return {
      userId: verified.userId,
      email: verified.email,
      fullName: verified.fullName,
      aal: verified.aal,
      supabaseSessionId: verified.supabaseSessionId,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      accessTokenExpiresAt: expiresAtIso,
    };
  },

  async signOutUpstream(config, accessToken, scope = 'local') {
    try {
      const res = await fetch(`${config.supabaseUrl}/auth/v1/logout?scope=${encodeURIComponent(scope)}`, {
        method: 'POST',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok && res.status !== 401 && res.status !== 403) {
        throw new Error(`Upstream logout status ${res.status}`);
      }
    } catch {
      // Upstream logout is best-effort AFTER immediate BFF revocation.
    }
  },

  async verifyEmailTokenHash(config, tokenHash, type) {
    const client = createAuthOnlySupabaseClient(config);
    let data;
    let error;
    try {
      ({ data, error } = await client.auth.verifyOtp({
        token_hash: tokenHash,
        type,
      }));
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (error || !data?.session?.access_token || !data.session.refresh_token) {
      if (isNetworkOrUpstreamOutage(error)) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      throw Errors.unauthenticated('This verification link is invalid or has expired.');
    }

    const verified = await this.verifyAccessToken(config, data.session.access_token);
    if (!verified) {
      throw Errors.unauthenticated('This verification link could not be verified.');
    }

    const claims = extractClaimsFromVerifiedJwt(data.session.access_token);
    const expiresAtIso = data.session.expires_at
      ? new Date(data.session.expires_at * 1000).toISOString()
      : claims.expIso;

    return {
      userId: verified.userId,
      email: verified.email,
      fullName: verified.fullName,
      aal: verified.aal,
      supabaseSessionId: verified.supabaseSessionId,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      accessTokenExpiresAt: expiresAtIso,
    };
  },

  async updatePasswordWithToken(config, accessToken, password, fullName) {
    const body: Record<string, unknown> = { password };
    if (fullName && fullName.trim()) {
      body.data = { full_name: fullName.trim() };
    }

    let res: Response;
    try {
      res = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }

    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as { msg?: string; message?: string; error_description?: string } | null;
      if (res.status >= 500) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      if (res.status === 422 || res.status === 400) {
        throw Errors.validation(
          payload?.msg ?? payload?.message ?? 'Password does not meet security requirements.',
        );
      }
      throw Errors.unauthenticated('Unable to update password. Please request a fresh link.');
    }
  },

  async requestPasswordRecovery(config, email, redirectTo) {
    const client = createAuthOnlySupabaseClient(config);
    try {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      if (error && isNetworkOrUpstreamOutage(error)) {
        throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
      }
      // Deliberately ignore "user not found" or similar 4xx errors to prevent account enumeration.
    } catch (err) {
      if (err instanceof Error && err.name === 'ApiError') throw err;
      throw Errors.dependencyUnavailable('Authentication service is currently unavailable.');
    }
  },
};

export interface LoginResult {
  readonly opaqueSessionId: string;
  readonly sessionIdHashHex: string;
  readonly view: AuthSessionResponseView;
}

/**
 * Hydrates the user's live active wedding memberships via their request-scoped
 * RLS client. Never trusts cached role claims or browser-supplied wedding IDs.
 */
export async function loadActiveMemberships(
  config: WorkerConfig,
  accessToken: string,
  userId: string,
  aal: AuthAssuranceLevel,
): Promise<WeddingMembershipSummary[]> {
  try {
    const userClient = createRequestScopedSupabaseClient(config, accessToken);
    const { data: rows, error } = await userClient
      .from('wedding_members')
      .select('wedding_id, role')
      .eq('user_id', userId)
      .eq('status', 'active')
      .is('revoked_at', null);

    if (error || !rows || rows.length === 0) {
      return [];
    }

    const weddingMap = new Map<string, { slug: string; title: string }>();
    if (aal === 'aal2') {
      const { data: weddings } = await userClient
        .from('weddings')
        .select('id, slug, partner_one_first_name, partner_two_first_name');
      if (weddings) {
        for (const w of weddings) {
          const title = `${w.partner_one_first_name} & ${w.partner_two_first_name}`;
          weddingMap.set(w.id, { slug: w.slug, title });
        }
      }
    }

    return rows.map((row) => {
      const role = row.role as WeddingRole;
      const meta = weddingMap.get(row.wedding_id);
      return {
        weddingId: row.wedding_id,
        weddingSlug: meta?.slug ?? '',
        weddingTitle: meta?.title ?? 'Wedding Dashboard',
        role,
        permissions: aal === 'aal2' ? ROLE_PERMISSIONS[role] : [],
      };
    });
  } catch {
    return [];
  }
}

export async function createBffSessionFromUpstream(
  config: AuthReadyWorkerConfig,
  upstream: VerifiedUpstreamAuthResult,
  requestId: string,
  store: BffSessionStore,
  preferredWeddingId?: string | null,
): Promise<LoginResult> {
  const opaqueSessionId = generateOpaqueSessionId();
  const sessionIdHashHex = await sha256Hex(opaqueSessionId);

  const csrfToken = await deriveSessionCsrfToken(config.csrfSigningSecret, sessionIdHashHex, 1);
  const csrfTokenHashHex = await sha256Hex(csrfToken);

  const [encryptedAccess, encryptedRefresh] = await Promise.all([
    encryptSessionToken(upstream.accessToken, config.sessionKeyRing, { userId: upstream.userId, purpose: 'access' }),
    encryptSessionToken(upstream.refreshToken, config.sessionKeyRing, { userId: upstream.userId, purpose: 'refresh' }),
  ]);

  const created = await store.create({
    sessionIdHashHex,
    userId: upstream.userId,
    supabaseSessionId: upstream.supabaseSessionId,
    aal: upstream.aal,
    csrfTokenHashHex,
    accessTokenCiphertextB64: encryptedAccess.ciphertextB64,
    accessTokenNonceB64: encryptedAccess.nonceB64,
    refreshTokenCiphertextB64: encryptedRefresh.ciphertextB64,
    refreshTokenNonceB64: encryptedRefresh.nonceB64,
    keyVersion: encryptedAccess.keyVersion,
    accessTokenExpiresAt: upstream.accessTokenExpiresAt,
    idleTimeoutSeconds: config.sessionIdleTimeoutSeconds,
    absoluteLifetimeSeconds: config.sessionAbsoluteLifetimeSeconds,
    maxActiveSessions: config.sessionMaxActivePerUser,
  });

  if (preferredWeddingId) {
    await store.setActiveWedding(sessionIdHashHex, preferredWeddingId).catch(() => {});
  }

  const mfaRequired = upstream.aal !== 'aal2';
  const memberships = await loadActiveMemberships(config, upstream.accessToken, upstream.userId, upstream.aal);
  const activeMembership =
    (preferredWeddingId ? memberships.find((m) => m.weddingId === preferredWeddingId) : undefined) ??
    memberships[0] ??
    null;

  const view: AuthSessionResponseView = {
    authenticated: true,
    status: mfaRequired ? 'mfa_required' : 'authenticated',
    mfaRequired,
    aal: upstream.aal,
    user: activeMembership
      ? {
          id: upstream.userId,
          name: upstream.fullName,
          email: upstream.email,
          role: activeMembership.role,
          status: 'active',
        }
      : {
          id: upstream.userId,
          name: upstream.fullName,
          email: upstream.email,
        },
    activeWeddingId: activeMembership?.weddingId ?? null,
    memberships: mfaRequired ? [] : memberships,
    permissions: !mfaRequired && activeMembership ? activeMembership.permissions : [],
    issuedAt: created.createdAt,
    expiresAt: created.absoluteExpiresAt,
    idleExpiresAt: created.idleExpiresAt,
    csrfToken,
    requestId,
  };

  return { opaqueSessionId, sessionIdHashHex, view };
}

export async function loginWithPassword(
  config: AuthReadyWorkerConfig,
  email: string,
  password: string,
  requestId: string,
  logger: Logger,
  deps: {
    storeFactory?: BffSessionStoreFactory;
    authAdapter?: SupabaseAuthAdapter;
  } = {},
): Promise<LoginResult> {
  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = deps.authAdapter ?? defaultSupabaseAuthAdapter;

  const upstream = await authAdapter.signInWithPassword(config, email, password);
  const result = await createBffSessionFromUpstream(config, upstream, requestId, store);

  logger.info('auth.login_succeeded', {
    userId: upstream.userId,
    aal: upstream.aal,
    mfaRequired: upstream.aal !== 'aal2',
  });

  return result;
}

export interface CoordinatedRefreshOutcome {
  readonly accessToken: string;
  readonly version: number;
  readonly aal: AuthAssuranceLevel;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly refreshed: boolean;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function refreshSessionWithCoordination(
  config: AuthReadyWorkerConfig,
  store: BffSessionStore,
  authAdapter: SupabaseAuthAdapter,
  sessionIdHashHex: string,
  initialSession: StoredBffSession,
  logger: Logger,
): Promise<CoordinatedRefreshOutcome> {
  let current = initialSession;
  const maxAttempts = 8;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const leaseId = crypto.randomUUID();
    const leaseResult = await store.acquireRefreshLease(
      sessionIdHashHex,
      current.version,
      leaseId,
      config.sessionRefreshLeaseSeconds,
    );

    if (leaseResult.status === 'not_found' || leaseResult.status === 'revoked' || leaseResult.status === 'expired') {
      throw Errors.unauthenticated('Your session is no longer valid. Please sign in again.');
    }

    if (leaseResult.status === 'stale_version') {
      const freshAccessToken = await decryptSessionToken(
        {
          ciphertextB64: leaseResult.accessTokenCiphertextB64,
          nonceB64: leaseResult.accessTokenNonceB64,
          keyVersion: leaseResult.keyVersion,
        },
        config.sessionKeyRing,
        { userId: current.userId, purpose: 'access' },
      );
      return {
        accessToken: freshAccessToken,
        version: leaseResult.version,
        aal: leaseResult.aal,
        idleExpiresAt: current.idleExpiresAt,
        absoluteExpiresAt: current.absoluteExpiresAt,
        refreshed: false,
      };
    }

    if (leaseResult.status === 'locked') {
      await delay(Math.min(100 * (attempt + 1), 350));
      const reloaded = await store.get(sessionIdHashHex);
      if (!reloaded || reloaded.revokedAt) {
        throw Errors.unauthenticated('Your session is no longer valid. Please sign in again.');
      }
      if (reloaded.version > current.version) {
        const freshAccessToken = await decryptSessionToken(
          {
            ciphertextB64: reloaded.accessTokenCiphertextB64,
            nonceB64: reloaded.accessTokenNonceB64,
            keyVersion: reloaded.keyVersion,
          },
          config.sessionKeyRing,
          { userId: reloaded.userId, purpose: 'access' },
        );
        return {
          accessToken: freshAccessToken,
          version: reloaded.version,
          aal: reloaded.aal,
          idleExpiresAt: reloaded.idleExpiresAt,
          absoluteExpiresAt: reloaded.absoluteExpiresAt,
          refreshed: false,
        };
      }
      current = reloaded;
      continue;
    }

    if (leaseResult.status !== 'acquired') {
      throw Errors.unauthenticated('Your session is no longer valid. Please sign in again.');
    }

    let decryptedRefreshToken: string;
    try {
      decryptedRefreshToken = await decryptSessionToken(
        {
          ciphertextB64: leaseResult.refreshTokenCiphertextB64,
          nonceB64: leaseResult.refreshTokenNonceB64,
          keyVersion: leaseResult.keyVersion,
        },
        config.sessionKeyRing,
        { userId: leaseResult.userId, purpose: 'refresh' },
      );
    } catch {
      logger.error('auth.refresh_decrypt_failed', { userId: leaseResult.userId });
      await store.releaseRefreshLease(sessionIdHashHex, leaseId, 'refresh_token_decrypt_failed');
      throw Errors.unauthenticated('Your session could not be verified. Please sign in again.');
    }

    let rotated: VerifiedUpstreamAuthResult;
    try {
      rotated = await authAdapter.refreshSession(config, decryptedRefreshToken);
    } catch (err) {
      if (err instanceof Error && err.name === 'ApiError' && (err as { code?: string }).code === 'DEPENDENCY_UNAVAILABLE') {
        await store.releaseRefreshLease(sessionIdHashHex, leaseId);
        throw err;
      }
      logger.warn('auth.refresh_rejected_upstream', { userId: leaseResult.userId });
      await store.releaseRefreshLease(sessionIdHashHex, leaseId, 'upstream_refresh_rejected');
      throw Errors.unauthenticated('Your session has expired. Please sign in again.');
    }

    const nextVersion = leaseResult.version + 1;
    try {
      const [encAccess, encRefresh, nextCsrf] = await Promise.all([
        encryptSessionToken(rotated.accessToken, config.sessionKeyRing, { userId: rotated.userId, purpose: 'access' }),
        encryptSessionToken(rotated.refreshToken, config.sessionKeyRing, { userId: rotated.userId, purpose: 'refresh' }),
        deriveSessionCsrfToken(config.csrfSigningSecret, sessionIdHashHex, nextVersion),
      ]);
      const nextCsrfHashHex = await sha256Hex(nextCsrf);

      const completion = await store.completeRefresh({
        sessionIdHashHex,
        expectedVersion: leaseResult.version,
        leaseId,
        accessTokenCiphertextB64: encAccess.ciphertextB64,
        accessTokenNonceB64: encAccess.nonceB64,
        refreshTokenCiphertextB64: encRefresh.ciphertextB64,
        refreshTokenNonceB64: encRefresh.nonceB64,
        keyVersion: encAccess.keyVersion,
        accessTokenExpiresAt: rotated.accessTokenExpiresAt,
        aal: rotated.aal,
        csrfTokenHashHex: nextCsrfHashHex,
        idleTimeoutSeconds: config.sessionIdleTimeoutSeconds,
      });

      if (completion.status === 'completed') {
        logger.info('auth.refresh_completed', { userId: rotated.userId, version: completion.version });
        return {
          accessToken: rotated.accessToken,
          version: completion.version,
          aal: completion.aal,
          idleExpiresAt: completion.idleExpiresAt,
          absoluteExpiresAt: completion.absoluteExpiresAt,
          refreshed: true,
        };
      }

      if (completion.status !== 'fenced') {
        await authAdapter.signOutUpstream(config, rotated.accessToken);
        throw Errors.unauthenticated('Your session is no longer valid. Please sign in again.');
      }

      logger.warn('auth.refresh_fenced', { userId: rotated.userId, currentVersion: completion.currentVersion });
      const latest = await store.get(sessionIdHashHex);
      if (latest && !latest.revokedAt && latest.version > leaseResult.version) {
        const adoptedToken = await decryptSessionToken(
          {
            ciphertextB64: latest.accessTokenCiphertextB64,
            nonceB64: latest.accessTokenNonceB64,
            keyVersion: latest.keyVersion,
          },
          config.sessionKeyRing,
          { userId: latest.userId, purpose: 'access' },
        );
        return {
          accessToken: adoptedToken,
          version: latest.version,
          aal: latest.aal,
          idleExpiresAt: latest.idleExpiresAt,
          absoluteExpiresAt: latest.absoluteExpiresAt,
          refreshed: false,
        };
      }

      await store.releaseRefreshLease(sessionIdHashHex, leaseId, 'refresh_fencing_desync');
      throw Errors.unauthenticated('Your session could not be synchronized. Please sign in again.');
    } catch (err) {
      if (err instanceof Error && err.name === 'ApiError') throw err;
      logger.error('auth.refresh_persist_failed', { userId: rotated.userId });
      await store.releaseRefreshLease(sessionIdHashHex, leaseId, 'refresh_persist_failed').catch(() => {});
      throw Errors.unauthenticated('Your session could not be refreshed. Please sign in again.');
    }
  }

  throw Errors.dependencyUnavailable('Session refresh is currently busy. Please retry.');
}

export interface ResolvedSessionState {
  readonly authContext: AuthContext;
  readonly sessionIdHashHex: string | null;
  readonly csrfTokenHashHex: string | null;
  readonly csrfToken: string | null;
  readonly version: number | null;
  readonly view: AuthSessionResponseView | null;
  readonly shouldClearCookie: boolean;
}

const ACCESS_TOKEN_REFRESH_BUFFER_MS = 60_000;

export async function resolveAuthenticatedSession(
  config: AuthReadyWorkerConfig,
  rawOpaqueSessionId: string | null,
  requestId: string,
  logger: Logger,
  options: {
    forceRefresh?: boolean;
    touch?: boolean;
    storeFactory?: BffSessionStoreFactory;
    authAdapter?: SupabaseAuthAdapter;
  } = {},
): Promise<ResolvedSessionState> {
  if (!rawOpaqueSessionId) {
    return {
      authContext: { kind: 'anonymous' },
      sessionIdHashHex: null,
      csrfTokenHashHex: null,
      csrfToken: null,
      version: null,
      view: null,
      shouldClearCookie: false,
    };
  }

  if (!isValidOpaqueSessionId(rawOpaqueSessionId)) {
    return {
      authContext: { kind: 'anonymous' },
      sessionIdHashHex: null,
      csrfTokenHashHex: null,
      csrfToken: null,
      version: null,
      view: null,
      shouldClearCookie: true,
    };
  }

  const store = (options.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = options.authAdapter ?? defaultSupabaseAuthAdapter;
  const sessionIdHashHex = await sha256Hex(rawOpaqueSessionId);
  const stored = await store.get(sessionIdHashHex);

  if (!stored) {
    return {
      authContext: { kind: 'anonymous' },
      sessionIdHashHex: null,
      csrfTokenHashHex: null,
      csrfToken: null,
      version: null,
      view: null,
      shouldClearCookie: true,
    };
  }

  const nowMs = Date.now();
  const idleExpired = new Date(stored.idleExpiresAt).getTime() <= nowMs;
  const absoluteExpired = new Date(stored.absoluteExpiresAt).getTime() <= nowMs;

  if (stored.revokedAt !== null || idleExpired || absoluteExpired) {
    return {
      authContext: { kind: 'anonymous' },
      sessionIdHashHex: null,
      csrfTokenHashHex: null,
      csrfToken: null,
      version: null,
      view: null,
      shouldClearCookie: true,
    };
  }

  let accessToken: string;
  let version = stored.version;
  let aal: AuthAssuranceLevel = stored.aal;
  let idleExpiresAt = stored.idleExpiresAt;
  let absoluteExpiresAt = stored.absoluteExpiresAt;

  const needsRefresh =
    Boolean(options.forceRefresh) ||
    new Date(stored.accessTokenExpiresAt).getTime() <= nowMs + ACCESS_TOKEN_REFRESH_BUFFER_MS;

  if (needsRefresh) {
    try {
      const outcome = await refreshSessionWithCoordination(config, store, authAdapter, sessionIdHashHex, stored, logger);
      accessToken = outcome.accessToken;
      version = outcome.version;
      aal = outcome.aal;
      idleExpiresAt = outcome.idleExpiresAt;
      absoluteExpiresAt = outcome.absoluteExpiresAt;
    } catch (err) {
      if (err instanceof Error && err.name === 'ApiError' && (err as { code?: string }).code === 'UNAUTHENTICATED') {
        return {
          authContext: { kind: 'anonymous' },
          sessionIdHashHex: null,
          csrfTokenHashHex: null,
          csrfToken: null,
          version: null,
          view: null,
          shouldClearCookie: true,
        };
      }
      throw err;
    }
  } else {
    try {
      accessToken = await decryptSessionToken(
        {
          ciphertextB64: stored.accessTokenCiphertextB64,
          nonceB64: stored.accessTokenNonceB64,
          keyVersion: stored.keyVersion,
        },
        config.sessionKeyRing,
        { userId: stored.userId, purpose: 'access' },
      );
    } catch (err) {
      if (err instanceof SessionCryptoError) {
        logger.error('auth.access_token_decrypt_failed', { code: err.code, userId: stored.userId });
      }
      await store.revoke(sessionIdHashHex, 'token_decrypt_failed').catch(() => {});
      return {
        authContext: { kind: 'anonymous' },
        sessionIdHashHex: null,
        csrfTokenHashHex: null,
        csrfToken: null,
        version: null,
        view: null,
        shouldClearCookie: true,
      };
    }
  }

  let verifiedUser = await authAdapter.verifyAccessToken(config, accessToken);
  if (!verifiedUser && !needsRefresh) {
    try {
      const outcome = await refreshSessionWithCoordination(config, store, authAdapter, sessionIdHashHex, stored, logger);
      accessToken = outcome.accessToken;
      version = outcome.version;
      aal = outcome.aal;
      idleExpiresAt = outcome.idleExpiresAt;
      absoluteExpiresAt = outcome.absoluteExpiresAt;
      verifiedUser = await authAdapter.verifyAccessToken(config, accessToken);
    } catch {
      verifiedUser = null;
    }
  }

  if (!verifiedUser || verifiedUser.userId !== stored.userId) {
    await store.revoke(sessionIdHashHex, 'upstream_verification_failed').catch(() => {});
    return {
      authContext: { kind: 'anonymous' },
      sessionIdHashHex: null,
      csrfTokenHashHex: null,
      csrfToken: null,
      version: null,
      view: null,
      shouldClearCookie: true,
    };
  }

  // Assurance level MUST originate strictly from verified Supabase JWT claims.
  aal = verifiedUser.aal;

  if (options.touch !== false) {
    const touched = await store.touch(sessionIdHashHex, config.sessionIdleTimeoutSeconds);
    if (touched.status !== 'ok') {
      return {
        authContext: { kind: 'anonymous' },
        sessionIdHashHex: null,
        csrfTokenHashHex: null,
        csrfToken: null,
        version: null,
        view: null,
        shouldClearCookie: true,
      };
    }
    if (touched.idleExpiresAt) idleExpiresAt = touched.idleExpiresAt;
    if (touched.absoluteExpiresAt) absoluteExpiresAt = touched.absoluteExpiresAt;
  }

  // Hydrate ALL active wedding memberships live via RLS (immediately reflects revocation!).
  const memberships = await loadActiveMemberships(config, accessToken, verifiedUser.userId, aal);
  const activeMembership =
    (stored.activeWeddingId ? memberships.find((m) => m.weddingId === stored.activeWeddingId) : undefined) ??
    memberships[0] ??
    null;

  const csrfToken = await deriveSessionCsrfToken(config.csrfSigningSecret, sessionIdHashHex, version);
  const csrfTokenHashHex = await sha256Hex(csrfToken);

  const mfaRequired = aal !== 'aal2';
  const permissions = !mfaRequired && activeMembership ? activeMembership.permissions : [];
  const userView: SafeAuthUserView = activeMembership
    ? {
        id: verifiedUser.userId,
        name: verifiedUser.fullName,
        email: verifiedUser.email,
        role: activeMembership.role,
        status: 'active',
      }
    : {
        id: verifiedUser.userId,
        name: verifiedUser.fullName,
        email: verifiedUser.email,
      };

  const authContext: AuthContext = {
    kind: 'authenticated',
    principal: {
      userId: verifiedUser.userId,
      email: verifiedUser.email,
      fullName: verifiedUser.fullName,
      weddingId: activeMembership?.weddingId ?? '',
      role: activeMembership?.role ?? 'viewer',
      permissions,
      memberships: mfaRequired ? [] : memberships,
      aal,
      sessionId: stored.id,
      sessionIdHashHex,
      sessionVersion: version,
      csrfTokenHashHex,
      verifiedAccessToken: accessToken,
    },
  };

  const view: AuthSessionResponseView = {
    authenticated: true,
    status: mfaRequired ? 'mfa_required' : 'authenticated',
    mfaRequired,
    aal,
    user: userView,
    activeWeddingId: activeMembership?.weddingId ?? null,
    memberships: mfaRequired ? [] : memberships,
    permissions,
    issuedAt: stored.createdAt,
    expiresAt: absoluteExpiresAt,
    idleExpiresAt,
    csrfToken,
    requestId,
  };

  return {
    authContext,
    sessionIdHashHex,
    csrfTokenHashHex,
    csrfToken,
    version,
    view,
    shouldClearCookie: false,
  };
}

export async function logoutBffSession(
  config: AuthReadyWorkerConfig,
  rawOpaqueSessionId: string | null,
  logger: Logger,
  deps: {
    storeFactory?: BffSessionStoreFactory;
    authAdapter?: SupabaseAuthAdapter;
  } = {},
): Promise<void> {
  if (!isValidOpaqueSessionId(rawOpaqueSessionId)) return;

  const store = (deps.storeFactory ?? createPostgresBffSessionStore)(config);
  const authAdapter = deps.authAdapter ?? defaultSupabaseAuthAdapter;
  const sessionIdHashHex = await sha256Hex(rawOpaqueSessionId);

  let decryptedAccessToken: string | null = null;
  try {
    const existing = await store.get(sessionIdHashHex);
    if (existing && !existing.revokedAt) {
      decryptedAccessToken = await decryptSessionToken(
        {
          ciphertextB64: existing.accessTokenCiphertextB64,
          nonceB64: existing.accessTokenNonceB64,
          keyVersion: existing.keyVersion,
        },
        config.sessionKeyRing,
        { userId: existing.userId, purpose: 'access' },
      );
    }
  } catch {
    decryptedAccessToken = null;
  }

  await store.revoke(sessionIdHashHex, 'logout');

  if (decryptedAccessToken) {
    try {
      await authAdapter.signOutUpstream(config, decryptedAccessToken, 'local');
    } catch {
      logger.warn('auth.upstream_logout_failed');
    }
  }

  logger.info('auth.logout_succeeded');
}
