import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { deriveSessionCsrfToken } from '../../auth/csrfTokens';
import { requireAuthConfig, resolveWorkerConfig, type AuthReadyWorkerConfig } from '../../config/env';
import { encryptSessionToken, generateOpaqueSessionId, sha256Hex } from '../../crypto/sessionCrypto';
import type { BffSessionStore, StoredBffSession } from '../../db/sessionStore';
import { Errors } from '../../errors/apiError';
import { createLogger } from '../../logging/logger';
import {
  refreshSessionWithCoordination,
  resolveAuthenticatedSession,
  type SupabaseAuthAdapter,
} from '../../services/authService';

const KEY_V1 = randomBytes(32).toString('base64');
const CSRF_SECRET = randomBytes(32).toString('base64url');
const USER_ID = 'aaaa0001-0000-4000-8000-000000000001';

const AUTH_CONFIG: AuthReadyWorkerConfig = requireAuthConfig(
  resolveWorkerConfig({
    APP_ENV: 'local',
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-test-anon-key-payload.sig',
    BFF_SESSION_DB_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-bff-session-manager.sig',
    SESSION_ENCRYPTION_KEYS: `1:${KEY_V1}`,
    CSRF_SIGNING_SECRET: CSRF_SECRET,
    TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
  }),
);

async function makeEncryptedRow(
  sessionIdHashHex: string,
  overrides: Partial<StoredBffSession> = {},
): Promise<StoredBffSession> {
  const [encAccess, encRefresh, csrf] = await Promise.all([
    encryptSessionToken('access-token-v1', AUTH_CONFIG.sessionKeyRing, { userId: USER_ID, purpose: 'access' }),
    encryptSessionToken('refresh-token-v1', AUTH_CONFIG.sessionKeyRing, { userId: USER_ID, purpose: 'refresh' }),
    deriveSessionCsrfToken(CSRF_SECRET, sessionIdHashHex, 1),
  ]);
  const csrfHash = await sha256Hex(csrf);
  const now = Date.now();
  return {
    id: '11111111-2222-4333-8444-555555555555',
    userId: USER_ID,
    activeWeddingId: null,
    supabaseSessionId: 'supa-1',
    aal: 'aal1',
    csrfTokenHashHex: csrfHash,
    accessTokenCiphertextB64: encAccess.ciphertextB64,
    accessTokenNonceB64: encAccess.nonceB64,
    refreshTokenCiphertextB64: encRefresh.ciphertextB64,
    refreshTokenNonceB64: encRefresh.nonceB64,
    keyVersion: 1,
    accessTokenExpiresAt: new Date(now - 5_000).toISOString(),
    createdAt: new Date(now - 60_000).toISOString(),
    lastActiveAt: new Date(now - 30_000).toISOString(),
    idleExpiresAt: new Date(now + 1_800_000).toISOString(),
    absoluteExpiresAt: new Date(now + 43_200_000).toISOString(),
    revokedAt: null,
    revokedReason: null,
    version: 1,
    refreshLeaseId: null,
    refreshLeaseExpiresAt: null,
    ...overrides,
  };
}

function createInMemoryStore(initialRow: StoredBffSession): { store: BffSessionStore; getRow: () => StoredBffSession } {
  let row = { ...initialRow };

  const store: BffSessionStore = {
    create: vi.fn(),
    async get() {
      return { ...row };
    },
    async touch() {
      return { status: 'ok', idleExpiresAt: row.idleExpiresAt, absoluteExpiresAt: row.absoluteExpiresAt, version: row.version };
    },
    async acquireRefreshLease(_hash, expectedVersion, leaseId, leaseSeconds) {
      if (row.revokedAt) return { status: 'revoked', revokedReason: row.revokedReason };
      if (new Date(row.idleExpiresAt).getTime() <= Date.now() || new Date(row.absoluteExpiresAt).getTime() <= Date.now()) {
        return { status: 'expired' };
      }
      if (row.version !== expectedVersion) {
        return {
          status: 'stale_version',
          version: row.version,
          aal: row.aal,
          accessTokenCiphertextB64: row.accessTokenCiphertextB64,
          accessTokenNonceB64: row.accessTokenNonceB64,
          refreshTokenCiphertextB64: row.refreshTokenCiphertextB64,
          refreshTokenNonceB64: row.refreshTokenNonceB64,
          keyVersion: row.keyVersion,
          accessTokenExpiresAt: row.accessTokenExpiresAt,
        };
      }
      if (row.refreshLeaseId && row.refreshLeaseExpiresAt && new Date(row.refreshLeaseExpiresAt).getTime() > Date.now()) {
        return { status: 'locked', leaseExpiresAt: row.refreshLeaseExpiresAt, version: row.version };
      }
      const leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString();
      row = { ...row, refreshLeaseId: leaseId, refreshLeaseExpiresAt: leaseExpiresAt };
      return {
        status: 'acquired',
        version: row.version,
        userId: row.userId,
        aal: row.aal,
        refreshTokenCiphertextB64: row.refreshTokenCiphertextB64,
        refreshTokenNonceB64: row.refreshTokenNonceB64,
        keyVersion: row.keyVersion,
        leaseExpiresAt,
      };
    },
    async completeRefresh(input) {
      if (row.revokedAt) return { status: 'revoked' };
      if (row.version !== input.expectedVersion || row.refreshLeaseId !== input.leaseId) {
        return { status: 'fenced', currentVersion: row.version };
      }
      row = {
        ...row,
        accessTokenCiphertextB64: input.accessTokenCiphertextB64,
        accessTokenNonceB64: input.accessTokenNonceB64,
        refreshTokenCiphertextB64: input.refreshTokenCiphertextB64,
        refreshTokenNonceB64: input.refreshTokenNonceB64,
        keyVersion: input.keyVersion,
        accessTokenExpiresAt: input.accessTokenExpiresAt,
        aal: input.aal,
        csrfTokenHashHex: input.csrfTokenHashHex,
        version: row.version + 1,
        refreshLeaseId: null,
        refreshLeaseExpiresAt: null,
      };
      return {
        status: 'completed',
        version: row.version,
        aal: row.aal,
        idleExpiresAt: row.idleExpiresAt,
        absoluteExpiresAt: row.absoluteExpiresAt,
      };
    },
    async releaseRefreshLease(_hash, leaseId, revokeReason) {
      if (row.refreshLeaseId === leaseId || revokeReason) {
        row = {
          ...row,
          refreshLeaseId: null,
          refreshLeaseExpiresAt: null,
          revokedAt: revokeReason ? new Date().toISOString() : row.revokedAt,
          revokedReason: revokeReason ?? row.revokedReason,
        };
      }
    },
    rotateId: vi.fn(),
    elevateToAal2: vi.fn(),
    setActiveWedding: vi.fn(),
    async revoke(_hash, reason) {
      row = { ...row, revokedAt: new Date().toISOString(), revokedReason: reason ?? 'logout' };
      return true;
    },
    revokeUser: vi.fn(),
    recordSecurityAudit: vi.fn(),
    issueInvitationToken: vi.fn(),
    inspectInvitation: vi.fn(),
    acceptInvitation: vi.fn(),
    revokeInvitationTokens: vi.fn(),
    createMfaRecoveryRequest: vi.fn(),
  };

  return { store, getRow: () => row };
}

describe('Phase 3A session expiration, refresh coordination & failure recovery (unit)', () => {
  it('rejects idle-expired and absolute-expired sessions server-side and signals cookie clearing', async () => {
    const sid = generateOpaqueSessionId();
    const hash = await sha256Hex(sid);
    const logger = createLogger('error', 'req-exp', () => {});

    const idleExpiredRow = await makeEncryptedRow(hash, {
      idleExpiresAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const idleRes = await resolveAuthenticatedSession(AUTH_CONFIG, sid, 'req-1', logger, {
      storeFactory: () => createInMemoryStore(idleExpiredRow).store,
    });
    expect(idleRes.authContext.kind).toBe('anonymous');
    expect(idleRes.shouldClearCookie).toBe(true);

    const absExpiredRow = await makeEncryptedRow(hash, {
      absoluteExpiresAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const absRes = await resolveAuthenticatedSession(AUTH_CONFIG, sid, 'req-2', logger, {
      storeFactory: () => createInMemoryStore(absExpiredRow).store,
    });
    expect(absRes.authContext.kind).toBe('anonymous');
    expect(absRes.shouldClearCookie).toBe(true);
  });

  it('serializes 5 concurrent refresh calls so Supabase Auth refreshSession runs exactly once', async () => {
    const sid = generateOpaqueSessionId();
    const hash = await sha256Hex(sid);
    const initialRow = await makeEncryptedRow(hash);
    const { store, getRow } = createInMemoryStore(initialRow);
    const logger = createLogger('error', 'req-conc', () => {});

    const refreshMock = vi.fn().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 120));
      return {
        userId: USER_ID,
        email: 'alexander@example.com',
        fullName: 'Alexander Vance',
        aal: 'aal1' as const,
        supabaseSessionId: 'supa-1',
        accessToken: 'access-token-v2',
        refreshToken: 'refresh-token-v2',
        accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      };
    });

    const adapter: SupabaseAuthAdapter = {
      signInWithPassword: vi.fn(),
      verifyAccessToken: vi.fn(),
      refreshSession: refreshMock,
      signOutUpstream: vi.fn(),
    };

    const outcomes = await Promise.all([
      refreshSessionWithCoordination(AUTH_CONFIG, store, adapter, hash, initialRow, logger),
      refreshSessionWithCoordination(AUTH_CONFIG, store, adapter, hash, initialRow, logger),
      refreshSessionWithCoordination(AUTH_CONFIG, store, adapter, hash, initialRow, logger),
      refreshSessionWithCoordination(AUTH_CONFIG, store, adapter, hash, initialRow, logger),
      refreshSessionWithCoordination(AUTH_CONFIG, store, adapter, hash, initialRow, logger),
    ]);

    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(outcomes.filter((o) => o.refreshed)).toHaveLength(1);
    expect(outcomes.every((o) => o.accessToken === 'access-token-v2' && o.version === 2)).toBe(true);
    expect(getRow().version).toBe(2);
    expect(getRow().refreshLeaseId).toBeNull();
  });

  it('handles revocation during refresh and revokes session safely on upstream refresh rejection or partial failure', async () => {
    const sid = generateOpaqueSessionId();
    const hash = await sha256Hex(sid);
    const initialRow = await makeEncryptedRow(hash);
    const { store, getRow } = createInMemoryStore(initialRow);
    const logger = createLogger('error', 'req-rev', () => {});
    const signOutUpstream = vi.fn().mockResolvedValue(undefined);

    // Case 1: Session gets revoked while external Supabase refresh HTTP call is in flight
    const revokingAdapter: SupabaseAuthAdapter = {
      signInWithPassword: vi.fn(),
      verifyAccessToken: vi.fn(),
      refreshSession: vi.fn().mockImplementation(async () => {
        await store.revoke(hash, 'logout_during_refresh');
        return {
          userId: USER_ID,
          email: 'alexander@example.com',
          fullName: 'Alexander Vance',
          aal: 'aal1' as const,
          supabaseSessionId: 'supa-1',
          accessToken: 'newly-issued-but-revoked',
          refreshToken: 'new-refresh',
          accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        };
      }),
      signOutUpstream,
    };

    await expect(
      refreshSessionWithCoordination(AUTH_CONFIG, store, revokingAdapter, hash, initialRow, logger),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(signOutUpstream).toHaveBeenCalledWith(AUTH_CONFIG, 'newly-issued-but-revoked');
    expect(getRow().revokedAt).not.toBeNull();

    // Case 2: Upstream rejects refresh token -> BFF session immediately revoked
    const row2 = await makeEncryptedRow(hash);
    const mem2 = createInMemoryStore(row2);
    const rejectingAdapter: SupabaseAuthAdapter = {
      signInWithPassword: vi.fn(),
      verifyAccessToken: vi.fn(),
      refreshSession: vi.fn().mockRejectedValue(Errors.unauthenticated('Invalid Refresh Token')),
      signOutUpstream: vi.fn(),
    };
    await expect(
      refreshSessionWithCoordination(AUTH_CONFIG, mem2.store, rejectingAdapter, hash, row2, logger),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(mem2.getRow().revokedAt).not.toBeNull();
    expect(mem2.getRow().revokedReason).toBe('upstream_refresh_rejected');
  });

  it('recovers from an expired crashed-Worker lease and prevents slow fenced worker from overwriting newer tokens', async () => {
    const sid = generateOpaqueSessionId();
    const hash = await sha256Hex(sid);
    // Simulate a crashed Worker whose lease already expired 5 seconds ago
    const crashedLeaseRow = await makeEncryptedRow(hash, {
      refreshLeaseId: 'deadbeef-0000-4000-8000-000000000001',
      refreshLeaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const { store, getRow } = createInMemoryStore(crashedLeaseRow);
    const logger = createLogger('error', 'req-rec', () => {});

    const adapter: SupabaseAuthAdapter = {
      signInWithPassword: vi.fn(),
      verifyAccessToken: vi.fn(),
      refreshSession: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'alexander@example.com',
        fullName: 'Alexander Vance',
        aal: 'aal1' as const,
        supabaseSessionId: 'supa-1',
        accessToken: 'recovered-access-v2',
        refreshToken: 'recovered-refresh-v2',
        accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      signOutUpstream: vi.fn(),
    };

    const recovered = await refreshSessionWithCoordination(AUTH_CONFIG, store, adapter, hash, crashedLeaseRow, logger);
    expect(recovered.refreshed).toBe(true);
    expect(recovered.version).toBe(2);
    expect(recovered.accessToken).toBe('recovered-access-v2');
    expect(getRow().version).toBe(2);

    // Now the slow crashed Worker tries to write back its obsolete token with old lease ID & version 1 -> FENCED!
    const fenced = await store.completeRefresh({
      sessionIdHashHex: hash,
      expectedVersion: 1,
      leaseId: 'deadbeef-0000-4000-8000-000000000001',
      accessTokenCiphertextB64: crashedLeaseRow.accessTokenCiphertextB64,
      accessTokenNonceB64: crashedLeaseRow.accessTokenNonceB64,
      refreshTokenCiphertextB64: crashedLeaseRow.refreshTokenCiphertextB64,
      refreshTokenNonceB64: crashedLeaseRow.refreshTokenNonceB64,
      keyVersion: 1,
      accessTokenExpiresAt: new Date(Date.now() + 1_000).toISOString(),
      aal: 'aal1',
      csrfTokenHashHex: crashedLeaseRow.csrfTokenHashHex,
      idleTimeoutSeconds: 1800,
    });
    expect(fenced).toEqual({ status: 'fenced', currentVersion: 2 });
    expect(getRow().version).toBe(2);
  });
});
