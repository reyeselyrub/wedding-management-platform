import { describe, expect, it } from 'vitest';
import { assertTenantAccess, ROLE_PERMISSIONS, roleHasPermission } from '../../auth/authorization';
import type { AuthContext } from '../../auth/types';
import { resolveWorkerConfig } from '../../config/env';
import { createAdminSupabaseClient, createRequestScopedSupabaseClient } from '../../db/supabaseClient';
import { createLogger, REDACTED, redactSensitiveData, type LogEntry } from '../../logging/logger';
import { constantTimeEqual } from '../../middleware/csrf';
import { LocalMemoryRateLimiter, resolveRateLimitKey } from '../../middleware/rateLimit';

const VALID_CONFIG = resolveWorkerConfig({
  APP_ENV: 'local',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-test-anon-key-payload.sig',
  TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
});

describe('Log redaction, authorization interfaces, rate limiting & DB clients (unit)', () => {
  it('recursively redacts credentials, tokens, PII, dietary notes, and embedded JWTs from logs', () => {
    const entries: LogEntry[] = [];
    const logger = createLogger('debug', 'req-123', (entry) => entries.push(entry));

    const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    logger.warn('auth.failed', {
      authorization: `Bearer ${fakeJwt}`,
      cookie: '__Host-session=secret-opaque-id',
      guestEmail: 'guest@example.com',
      dietary_restrictions: 'Severe peanut allergy',
      nested: {
        token_ciphertext: '01020304',
        supabase_service_role_key: 'sb_secret_super_private',
        note: `Contact alice@example.com with Bearer secret123 and ${fakeJwt}`,
      },
      weddingId: '11111111-1111-4111-8111-111111111111',
    });

    expect(entries).toHaveLength(1);
    const serialized = JSON.stringify(entries[0]);
    expect(serialized).not.toContain(fakeJwt);
    expect(serialized).not.toContain('secret-opaque-id');
    expect(serialized).not.toContain('guest@example.com');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('peanut');
    expect(serialized).not.toContain('sb_secret_super_private');
    expect(serialized).toContain('11111111-1111-4111-8111-111111111111');

    const redacted = redactSensitiveData({ password: 'abc', ok: true }) as Record<string, unknown>;
    expect(redacted.password).toBe(REDACTED);
    expect(redacted.ok).toBe(true);
  });

  it('enforces the exact 5-role permission matrix and tenant isolation helper', () => {
    expect(ROLE_PERMISSIONS.owner).toHaveLength(8);
    expect(roleHasPermission('owner', 'settings.manage')).toBe(true);
    expect(roleHasPermission('partner', 'settings.manage')).toBe(false);
    expect(roleHasPermission('partner', 'users.manage')).toBe(true);
    expect(roleHasPermission('planner', 'users.manage')).toBe(false);
    expect(roleHasPermission('planner', 'guests.manage')).toBe(true);
    expect(roleHasPermission('coordinator', 'seating.manage')).toBe(true);
    expect(roleHasPermission('coordinator', 'guests.manage')).toBe(false);
    expect(ROLE_PERMISSIONS.viewer).toHaveLength(0);

    const aal1Ctx: AuthContext = {
      kind: 'authenticated',
      principal: {
        userId: 'u1',
        weddingId: 'w-a',
        role: 'owner',
        permissions: ROLE_PERMISSIONS.owner,
        aal: 'aal1',
        sessionId: 's1',
        verifiedAccessToken: 'tok',
      },
    };
    expect(() => assertTenantAccess({ kind: 'anonymous' }, 'w-a')).toThrow(/Authentication/);
    expect(() => assertTenantAccess(aal1Ctx, 'w-a')).toThrow(/AAL2/);

    const aal2Ctx: AuthContext = {
      kind: 'authenticated',
      principal: { ...aal1Ctx.principal, aal: 'aal2' },
    };
    expect(() => assertTenantAccess(aal2Ctx, 'w-b')).toThrow(/tenant/);
    expect(() => assertTenantAccess(aal2Ctx, 'w-a')).not.toThrow();
  });

  it('validates CSRF tokens in constant time and enforces local rate-limiter windows without trusting X-Forwarded-For', async () => {
    expect(constantTimeEqual('csrf-token-abc', 'csrf-token-abc')).toBe(true);
    expect(constantTimeEqual('csrf-token-abc', 'csrf-token-abd')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(false);

    const req = new Request('http://127.0.0.1:8787/api/v1/health/live', {
      headers: { 'X-Forwarded-For': '203.0.113.99' },
    });
    expect(resolveRateLimitKey(req, false, 'api')).toBe('api:local-client');
    expect(resolveRateLimitKey(req, true, 'api')).toBe('api:local-client');

    const limiter = new LocalMemoryRateLimiter();
    const d1 = await limiter.check('k1', 2, 10_000, 1000);
    const d2 = await limiter.check('k1', 2, 10_000, 2000);
    const d3 = await limiter.check('k1', 2, 10_000, 3000);
    const d4 = await limiter.check('k1', 2, 10_000, 12_000);

    expect(d1.allowed).toBe(true);
    expect(d1.scope).toBe('local-isolate-memory');
    expect(d2.allowed).toBe(true);
    expect(d3.allowed).toBe(false);
    expect(d3.remaining).toBe(0);
    expect(d4.allowed).toBe(true);
  });

  it('fails closed when creating request-scoped or admin Supabase clients without valid credentials', () => {
    expect(() => createRequestScopedSupabaseClient(VALID_CONFIG, '   ')).toThrow(/access token/);
    expect(() => createAdminSupabaseClient(VALID_CONFIG)).toThrow(/not configured/);
  });
});
