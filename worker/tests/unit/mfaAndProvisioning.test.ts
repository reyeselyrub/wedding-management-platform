import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPrincipal } from '../../auth/types';
import { requireAuthConfig, resolveWorkerConfig, type AuthReadyWorkerConfig } from '../../config/env';
import type { BffSessionStore } from '../../db/sessionStore';
import { createLogger } from '../../logging/logger';
import { strongPasswordSchema } from '../../schemas/auth';
import { assignableTeamRoleSchema } from '../../schemas/team';
import type { SupabaseAuthAdapter } from '../../services/authService';
import {
  cancelOrRemoveMfaFactor,
  requestMfaRecovery,
  verifyMfaAndElevateSession,
  type SupabaseMfaAdapter,
} from '../../services/mfaService';
import { assertLocalProvisioningUrl } from '../../services/provisioningService';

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

function makePrincipal(aal: 'aal1' | 'aal2'): AuthenticatedPrincipal {
  return {
    userId: USER_ID,
    email: 'owner@example.test',
    fullName: 'Test Owner',
    weddingId: '11111111-1111-4111-8111-111111111111',
    role: 'owner',
    permissions: aal === 'aal2' ? ['users.manage'] : [],
    memberships: [],
    aal,
    sessionId: '22222222-0000-4000-8000-000000000001',
    sessionIdHashHex: '11'.repeat(32),
    sessionVersion: 1,
    csrfTokenHashHex: '33'.repeat(32),
    verifiedAccessToken: 'upstream-access-jwt',
  };
}

function makeStubStore(overrides: Partial<BffSessionStore> = {}): BffSessionStore {
  return {
    create: vi.fn(),
    get: vi.fn().mockResolvedValue(null),
    touch: vi.fn(),
    acquireRefreshLease: vi.fn(),
    completeRefresh: vi.fn(),
    releaseRefreshLease: vi.fn(),
    rotateId: vi.fn(),
    elevateToAal2: vi.fn().mockResolvedValue({
      status: 'elevated',
      id: '22222222-0000-4000-8000-000000000001',
      version: 2,
      aal: 'aal2',
      createdAt: new Date().toISOString(),
      idleExpiresAt: new Date(Date.now() + 1800_000).toISOString(),
      absoluteExpiresAt: new Date(Date.now() + 43200_000).toISOString(),
    }),
    setActiveWedding: vi.fn(),
    revoke: vi.fn(),
    revokeUser: vi.fn(),
    recordSecurityAudit: vi.fn().mockResolvedValue('audit-1'),
    issueInvitationToken: vi.fn(),
    inspectInvitation: vi.fn(),
    acceptInvitation: vi.fn(),
    revokeInvitationTokens: vi.fn(),
    createMfaRecoveryRequest: vi.fn().mockResolvedValue({
      status: 'pending',
      ticketId: '99999999-0000-4000-8000-000000000001',
      requestedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
    }),
    ...overrides,
  };
}

describe('Phase 3B MFA assurance, factor protection, recovery & provisioning guardrails (unit)', () => {
  it('rejects MFA elevation if Supabase verification does not yield an authentic aal2 claim', async () => {
    const logger = createLogger('error', 'req-mfa-1', () => {});
    const store = makeStubStore();
    const mfaAdapter: SupabaseMfaAdapter = {
      listFactors: vi.fn().mockResolvedValue([
        { id: 'f1', friendlyName: 'Primary', factorType: 'totp', status: 'verified', createdAt: new Date().toISOString() },
      ]),
      enrollTotp: vi.fn(),
      createChallenge: vi.fn(),
      verifyChallenge: vi.fn().mockResolvedValue({
        accessToken: 'forged-aal1-token',
        refreshToken: 'refresh-1',
        expiresAtIso: new Date(Date.now() + 3600_000).toISOString(),
      }),
      deleteFactor: vi.fn(),
    };
    const authAdapter: SupabaseAuthAdapter = {
      signInWithPassword: vi.fn(),
      refreshSession: vi.fn(),
      signOutUpstream: vi.fn(),
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@example.test',
        fullName: 'Test Owner',
        aal: 'aal1', // NOT aal2!
        supabaseSessionId: 'sb-1',
      }),
    };

    await expect(
      verifyMfaAndElevateSession(
        AUTH_CONFIG,
        makePrincipal('aal1'),
        { factorId: 'f1', challengeId: 'c1', code: '123456' },
        'req-mfa-1',
        logger,
        { storeFactory: () => store, authAdapter, mfaAdapter },
      ),
    ).rejects.toThrow(/verified AAL2/i);

    expect(store.elevateToAal2).not.toHaveBeenCalled();
  });

  it('denies AAL1 removal of a verified factor and denies AAL2 removal of the last verified factor', async () => {
    const logger = createLogger('error', 'req-mfa-2', () => {});
    const store = makeStubStore();
    const deleteFactor = vi.fn();
    const mfaAdapter: SupabaseMfaAdapter = {
      listFactors: vi.fn().mockResolvedValue([
        { id: 'f-verified', friendlyName: 'Primary', factorType: 'totp', status: 'verified', createdAt: new Date().toISOString() },
        { id: 'f-unverified', friendlyName: 'Incomplete', factorType: 'totp', status: 'unverified', createdAt: new Date().toISOString() },
      ]),
      enrollTotp: vi.fn(),
      createChallenge: vi.fn(),
      verifyChallenge: vi.fn(),
      deleteFactor,
    };

    // 1. AAL1 cannot delete a verified factor
    await expect(
      cancelOrRemoveMfaFactor(AUTH_CONFIG, makePrincipal('aal1'), 'f-verified', 'req-1', logger, {
        storeFactory: () => store,
        mfaAdapter,
      }),
    ).rejects.toThrow(/requires AAL2/i);

    // 2. AAL2 cannot delete the LAST verified factor (mandatory MFA)
    await expect(
      cancelOrRemoveMfaFactor(AUTH_CONFIG, makePrincipal('aal2'), 'f-verified', 'req-2', logger, {
        storeFactory: () => store,
        mfaAdapter,
      }),
    ).rejects.toThrow(/at least one verified authenticator/i);

    expect(deleteFactor).not.toHaveBeenCalled();

    // 3. AAL1 CAN cancel an unverified incomplete enrollment safely
    await cancelOrRemoveMfaFactor(AUTH_CONFIG, makePrincipal('aal1'), 'f-unverified', 'req-3', logger, {
      storeFactory: () => store,
      mfaAdapter,
    });
    expect(deleteFactor).toHaveBeenCalledTimes(1);
    expect(deleteFactor).toHaveBeenCalledWith(AUTH_CONFIG, 'upstream-access-jwt', 'f-unverified');
  });

  it('MFA recovery request logs an auditable ticket and never bypasses MFA or rotates to AAL2', async () => {
    const logger = createLogger('error', 'req-rec-1', () => {});
    const store = makeStubStore();

    const result = await requestMfaRecovery(
      AUTH_CONFIG,
      makePrincipal('aal1'),
      'Replaced my phone and lost authenticator backup',
      'req-rec-1',
      logger,
      { storeFactory: () => store },
    );

    expect(result.mfaBypassed).toBe(false);
    expect(result.ticketId).toBeTruthy();
    expect(store.elevateToAal2).not.toHaveBeenCalled();
  });

  it('enforces strong password policy and excludes owner role from assignable team roles', () => {
    expect(strongPasswordSchema.safeParse('short1A').success).toBe(false);
    expect(strongPasswordSchema.safeParse('alllowercase1234').success).toBe(false);
    expect(strongPasswordSchema.safeParse('ALLUPPERCASE1234').success).toBe(false);
    expect(strongPasswordSchema.safeParse('NoDigitsPasswordHere').success).toBe(false);
    expect(strongPasswordSchema.safeParse('StrongWeddingPass2026').success).toBe(true);

    expect(assignableTeamRoleSchema.safeParse('owner').success).toBe(false);
    expect(assignableTeamRoleSchema.safeParse('partner').success).toBe(true);
    expect(assignableTeamRoleSchema.safeParse('planner').success).toBe(true);
    expect(assignableTeamRoleSchema.safeParse('coordinator').success).toBe(true);
    expect(assignableTeamRoleSchema.safeParse('viewer').success).toBe(true);
  });

  it('refuses local studio provisioning against non-loopback remote Supabase URLs', () => {
    expect(() => assertLocalProvisioningUrl('https://prod-project.supabase.co')).toThrow(/non-loopback/i);
    expect(() => assertLocalProvisioningUrl('http://127.0.0.1:54321')).not.toThrow();
    expect(() => assertLocalProvisioningUrl('http://localhost:54321')).not.toThrow();
  });
});
