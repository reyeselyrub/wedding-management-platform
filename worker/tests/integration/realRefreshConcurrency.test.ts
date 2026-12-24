import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireAuthConfig, resolveWorkerConfig, type AuthReadyWorkerConfig } from '../../config/env';
import { createPostgresBffSessionStore } from '../../db/sessionStore';
import { createLogger } from '../../logging/logger';
import {
  defaultSupabaseAuthAdapter,
  loginWithPassword,
  logoutBffSession,
  refreshSessionWithCoordination,
} from '../../services/authService';

interface LocalSupabaseStatus {
  API_URL: string;
  ANON_KEY: string;
  SERVICE_ROLE_KEY: string;
  JWT_SECRET: string;
}

function readLocalSupabaseStatus(): LocalSupabaseStatus {
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npx';
  const args =
    process.platform === 'win32'
      ? ['/d', '/s', '/c', 'npx supabase status --output json']
      : ['supabase', 'status', '--output', 'json'];

  const stdout = execFileSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const start = stdout.indexOf('{');
  if (start === -1) throw new Error('Local Supabase is not running. Run `npm run db:start` first.');
  return JSON.parse(stdout.slice(start)) as LocalSupabaseStatus;
}

function signLocalRoleJwt(role: string, secret: string): string {
  const b64u = (v: string | Buffer) =>
    Buffer.from(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64u(JSON.stringify({ iss: 'supabase-demo', role, iat: now, exp: now + 3600 }));
  const sig = b64u(createHmac('sha256', secret).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

/**
 * Real Supabase Auth + Real PostgreSQL ACID Concurrent Token Refresh Integration Suite.
 *
 * Proves that 6 simultaneous refresh requests against the REAL local Supabase GoTrue
 * Auth service and REAL PostgreSQL `app_security.bff_sessions` execute exactly ONE
 * upstream refresh-token rotation without triggering GoTrue replay protection, while
 * all 6 callers receive valid, verified access tokens and `absolute_expires_at` never extends.
 */
describe('Real Supabase Auth + PostgreSQL Concurrent Refresh-Token Rotation', () => {
  let supabase: LocalSupabaseStatus;
  let config: AuthReadyWorkerConfig;
  let testEmail: string;
  let testPassword: string;
  let createdUserId: string | null = null;

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    testEmail = `phase3a-conc-${randomBytes(4).toString('hex')}@example.com`;
    testPassword = `LocalConc-${randomBytes(12).toString('base64url')}!1`;

    const createRes = await fetch(`${supabase.API_URL}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabase.SERVICE_ROLE_KEY,
        Authorization: `Bearer ${supabase.SERVICE_ROLE_KEY}`,
      },
      body: JSON.stringify({
        email: testEmail,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: 'Phase 3A Concurrency Tester' },
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Failed to provision concurrency test user: HTTP ${createRes.status}`);
    }
    createdUserId = ((await createRes.json()) as { id: string }).id;

    config = requireAuthConfig(
      resolveWorkerConfig({
        APP_ENV: 'local',
        SUPABASE_URL: supabase.API_URL,
        SUPABASE_ANON_KEY: supabase.ANON_KEY,
        BFF_SESSION_DB_KEY: signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET),
        SESSION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
        SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
        CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
        TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
      }),
    );
  });

  afterAll(async () => {
    if (createdUserId) {
      await fetch(`${supabase.API_URL}/auth/v1/admin/users/${createdUserId}`, {
        method: 'DELETE',
        headers: {
          apikey: supabase.SERVICE_ROLE_KEY,
          Authorization: `Bearer ${supabase.SERVICE_ROLE_KEY}`,
        },
      }).catch(() => {});
    }
  });

  it('coordinates 6 concurrent real Supabase refreshes into a single atomic rotation without extending absolute_expires_at', async () => {
    const logger = createLogger('error', 'conc-real-1', () => {});
    const store = createPostgresBffSessionStore(config);

    // 1. Real login against local GoTrue -> encrypted session persisted in PostgreSQL (`version = 1`)
    const login = await loginWithPassword(config, testEmail, testPassword, 'conc-login', logger);
    const beforeRow = await store.get(login.sessionIdHashHex);
    expect(beforeRow).not.toBeNull();
    expect(beforeRow!.version).toBe(1);

    // 2. Fire 6 concurrent refresh attempts simultaneously against the SAME real session row!
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        refreshSessionWithCoordination(
          config,
          store,
          defaultSupabaseAuthAdapter,
          login.sessionIdHashHex,
          beforeRow!,
          logger,
        ),
      ),
    );

    // Exactly ONE caller performed the real GoTrue refresh; all 6 received valid version-2 tokens!
    expect(results.filter((r) => r.refreshed)).toHaveLength(1);
    expect(results.every((r) => r.version === 2)).toBe(true);
    const uniqueTokens = new Set(results.map((r) => r.accessToken));
    expect(uniqueTokens.size).toBe(1);

    // Verify rotated token is genuinely accepted by real local Supabase Auth `getUser(jwt)`
    const verified = await defaultSupabaseAuthAdapter.verifyAccessToken(config, results[0]!.accessToken);
    expect(verified?.userId).toBe(createdUserId);

    // Verify PostgreSQL state: version === 2, nonces rotated, lease cleared, absolute_expires_at UNCHANGED!
    const afterRow = await store.get(login.sessionIdHashHex);
    expect(afterRow!.version).toBe(2);
    expect(afterRow!.refreshLeaseId).toBeNull();
    expect(afterRow!.accessTokenNonceB64).not.toBe(beforeRow!.accessTokenNonceB64);
    expect(afterRow!.refreshTokenNonceB64).not.toBe(beforeRow!.refreshTokenNonceB64);
    expect(afterRow!.absoluteExpiresAt).toBe(beforeRow!.absoluteExpiresAt);

    // 3. Subsequent refresh rotates version 2 -> 3 cleanly (proves new refresh token was persisted intact!)
    const nextRefresh = await refreshSessionWithCoordination(
      config,
      store,
      defaultSupabaseAuthAdapter,
      login.sessionIdHashHex,
      afterRow!,
      logger,
    );
    expect(nextRefresh.refreshed).toBe(true);
    expect(nextRefresh.version).toBe(3);

    // 4. Logout revokes session immediately and blocks any further refresh
    await logoutBffSession(config, login.opaqueSessionId, logger);
    const afterRevokeRow = await store.get(login.sessionIdHashHex);
    expect(afterRevokeRow!.revokedAt).not.toBeNull();

    await expect(
      refreshSessionWithCoordination(
        config,
        store,
        defaultSupabaseAuthAdapter,
        login.sessionIdHashHex,
        afterRow!,
        logger,
      ),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});
