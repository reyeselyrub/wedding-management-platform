import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRE_CSRF_COOKIE_NAME, DEV_SESSION_COOKIE_NAME } from '../../auth/cookies';
import { startLocalWorker, type RunningWorker } from '../helpers/wranglerHarness';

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

function extractSetCookieValue(res: Response, cookieName: string): { value: string; raw: string } | null {
  const headers = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') ?? ''];
  for (const h of headers) {
    if (h.startsWith(`${cookieName}=`)) {
      const value = h.slice(cookieName.length + 1).split(';')[0] ?? '';
      return { value, raw: h };
    }
  }
  return null;
}

/**
 * Real end-to-end Authentication Integration Tests:
 * Real `workerd` Cloudflare Worker (`127.0.0.1:8793`) -> Real Local Supabase GoTrue Auth
 * + Real PostgreSQL 17.12 `app_security.bff_sessions` via narrowly scoped `bff_session_manager` role
 * (ZERO `service_role` in Worker bindings!).
 */
describe('Real Worker -> Local Supabase Auth & BFF Session Integration (real workerd + GoTrue + Postgres)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let testEmail: string;
  let testPassword: string;
  let createdUserId: string | null = null;

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    testEmail = `phase3a-auth-${randomBytes(4).toString('hex')}@example.com`;
    testPassword = `LocalTest-${randomBytes(12).toString('base64url')}!1`;

    // Provision a real isolated fictional local user via GoTrue local Admin API (127.0.0.1 only)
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
        user_metadata: { full_name: 'Phase 3A Test Owner' },
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Failed to create local GoTrue test user: HTTP ${createRes.status}`);
    }
    const created = (await createRes.json()) as { id: string };
    createdUserId = created.id;

    // Start real `workerd` Worker using ONLY `ANON_KEY` + narrowly scoped `bff_session_manager` JWT
    worker = await startLocalWorker(8793, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      BFF_SESSION_DB_KEY: signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET),
      SESSION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
      SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
      SESSION_IDLE_TIMEOUT_SECONDS: '1800',
      SESSION_ABSOLUTE_LIFETIME_SECONDS: '43200',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '8',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '200',
    });
  });

  afterAll(async () => {
    await worker?.stop();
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

  async function fetchPreLoginCsrf() {
    const res = await fetch(`${worker.baseUrl}/api/v1/auth/csrf`, {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    expect(res.status).toBe(200);
    const cookie = extractSetCookieValue(res, DEV_PRE_CSRF_COOKIE_NAME);
    expect(cookie).not.toBeNull();
    const body = (await res.json()) as { csrfToken: string };
    return { token: body.csrfToken, cookiePair: `${DEV_PRE_CSRF_COOKIE_NAME}=${cookie!.value}` };
  }

  it('rejects cross-origin login, missing CSRF token, forged CSRF token, and malformed login payloads', async () => {
    const pre = await fetchPreLoginCsrf();

    // Cross-origin login -> 403
    const crossOrigin = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
        Cookie: pre.cookiePair,
        'X-CSRF-Token': pre.token,
      },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    expect(crossOrigin.status).toBe(403);

    // Missing CSRF token -> 403
    const noCsrf = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: pre.cookiePair,
      },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    expect(noCsrf.status).toBe(403);

    // Forged CSRF token -> 403
    const badCsrf = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: pre.cookiePair,
        'X-CSRF-Token': 'forged-csrf-token',
      },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    expect(badCsrf.status).toBe(403);

    // Malformed login body -> 400 VALIDATION
    const malformed = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: pre.cookiePair,
        'X-CSRF-Token': pre.token,
      },
      body: JSON.stringify({ email: 'not-an-email', password: '' }),
    });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { code: string }).code).toBe('VALIDATION');
  });

  it('returns identical generic 401 errors for invalid password and unknown user (enumeration resistance)', async () => {
    const pre1 = await fetchPreLoginCsrf();
    const wrongPass = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: pre1.cookiePair,
        'X-CSRF-Token': pre1.token,
      },
      body: JSON.stringify({ email: testEmail, password: 'WrongPassword-999!' }),
    });

    const pre2 = await fetchPreLoginCsrf();
    const unknownUser = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: pre2.cookiePair,
        'X-CSRF-Token': pre2.token,
      },
      body: JSON.stringify({ email: 'does-not-exist-999@example.com', password: 'WrongPassword-999!' }),
    });

    expect(wrongPass.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    const body1 = (await wrongPass.json()) as { code: string; message: string };
    const body2 = (await unknownUser.json()) as { code: string; message: string };
    expect(body1.code).toBe('UNAUTHENTICATED');
    expect(body2.code).toBe('UNAUTHENTICATED');
    expect(body1.message).toBe(body2.message);
  });

  it('performs real login -> MFA-required (AAL1), prevents fixation, blocks AAL1 from protected routes, enforces session-bound CSRF on logout, and revokes immediately', async () => {
    // 1. Login #1 presenting a pre-existing attacker session cookie (tests session fixation prevention)
    const pre1 = await fetchPreLoginCsrf();
    const attackerFixatedCookie = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const login1 = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: `${pre1.cookiePair}; ${DEV_SESSION_COOKIE_NAME}=${attackerFixatedCookie}`,
        'X-CSRF-Token': pre1.token,
      },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });

    expect(login1.status).toBe(200);
    expect(login1.headers.get('Cache-Control')).toBe('no-store');
    const sessCookie1 = extractSetCookieValue(login1, DEV_SESSION_COOKIE_NAME);
    expect(sessCookie1).not.toBeNull();
    expect(sessCookie1!.value).not.toBe(attackerFixatedCookie);
    expect(sessCookie1!.raw).toContain('HttpOnly');
    expect(sessCookie1!.raw).toContain('SameSite=Strict');
    expect(sessCookie1!.raw).toContain('Path=/');

    const loginBody1 = (await login1.json()) as {
      authenticated: boolean;
      status: string;
      mfaRequired: boolean;
      aal: string;
      user: { id: string; email: string; name: string };
      permissions: string[];
      csrfToken: string;
    };
    expect(loginBody1.authenticated).toBe(true);
    expect(loginBody1.status).toBe('mfa_required');
    expect(loginBody1.mfaRequired).toBe(true);
    expect(loginBody1.aal).toBe('aal1');
    expect(loginBody1.permissions).toEqual([]);
    expect(loginBody1.user.email).toBe(testEmail);
    // Upstream Supabase tokens & password MUST NEVER appear in HTTP response or cookie
    const rawLoginJson = JSON.stringify(loginBody1);
    expect(rawLoginJson).not.toContain('access_token');
    expect(rawLoginJson).not.toContain('refresh_token');
    expect(rawLoginJson).not.toContain(testPassword);
    expect(rawLoginJson).not.toContain(sessCookie1!.value);

    // 2. Verify session lookup persists across requests
    const sessionCheck1 = await fetch(`${worker.baseUrl}/api/v1/auth/session`, {
      headers: { Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie1!.value}` },
    });
    expect(sessionCheck1.status).toBe(200);
    const sessionBody1 = (await sessionCheck1.json()) as { status: string; aal: string; mfaRequired: boolean; csrfToken: string };
    expect(sessionBody1.status).toBe('mfa_required');
    expect(sessionBody1.aal).toBe('aal1');
    expect(sessionBody1.mfaRequired).toBe(true);

    // 3. AAL1 session MUST BE DENIED on protected dashboard routes even with forged AAL2/role headers
    const aal1Protected = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: {
        Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie1!.value}`,
        'X-MFA-AAL': 'aal2',
        'X-User-Role': 'owner',
        'X-Wedding-Id': '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(aal1Protected.status).toBe(403);
    expect(((await aal1Protected.json()) as { code: string }).code).toBe('FORBIDDEN');

    // 4. Create independent Session #2 for same user
    const pre2 = await fetchPreLoginCsrf();
    const login2 = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        Cookie: pre2.cookiePair,
        'X-CSRF-Token': pre2.token,
      },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    expect(login2.status).toBe(200);
    const sessCookie2 = extractSetCookieValue(login2, DEV_SESSION_COOKIE_NAME)!;
    const loginBody2 = (await login2.json()) as { csrfToken: string };
    expect(sessCookie2.value).not.toBe(sessCookie1!.value);
    expect(loginBody2.csrfToken).not.toBe(loginBody1.csrfToken);

    // 5. Logout CSRF enforcement: cross-origin, missing token, and Session #2's token on Session #1 MUST fail (403)
    const crossOriginLogout = await fetch(`${worker.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie1!.value}`,
        'X-CSRF-Token': loginBody1.csrfToken,
      },
    });
    expect(crossOriginLogout.status).toBe(403);

    const crossSessionCsrfLogout = await fetch(`${worker.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie1!.value}`,
        'X-CSRF-Token': loginBody2.csrfToken,
      },
    });
    expect(crossSessionCsrfLogout.status).toBe(403);

    // 6. Valid logout revokes Session #1 immediately & clears cookie
    const logout1 = await fetch(`${worker.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie1!.value}`,
        'X-CSRF-Token': loginBody1.csrfToken,
      },
    });
    expect(logout1.status).toBe(200);
    const cleared = extractSetCookieValue(logout1, DEV_SESSION_COOKIE_NAME);
    expect(cleared?.raw).toContain('Max-Age=0');

    // 7. Reusing revoked Session #1 immediately fails with 401 UNAUTHENTICATED
    const reuseRevoked = await fetch(`${worker.baseUrl}/api/v1/auth/session`, {
      headers: { Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie1!.value}` },
    });
    expect(reuseRevoked.status).toBe(401);

    // 8. Independent Session #2 remains valid, then cleans up via logout
    const session2StillOk = await fetch(`${worker.baseUrl}/api/v1/auth/session`, {
      headers: { Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie2.value}` },
    });
    expect(session2StillOk.status).toBe(200);

    const logout2 = await fetch(`${worker.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        Cookie: `${DEV_SESSION_COOKIE_NAME}=${sessCookie2.value}`,
        'X-CSRF-Token': loginBody2.csrfToken,
      },
    });
    expect(logout2.status).toBe(200);
  });

  it('enforces login rate limiting after repeated failed attempts', async () => {
    let sawRateLimit = false;
    for (let i = 0; i < 12; i += 1) {
      const pre = await fetchPreLoginCsrf();
      const res = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          Origin: 'http://127.0.0.1:5173',
          'Content-Type': 'application/json',
          Cookie: pre.cookiePair,
          'X-CSRF-Token': pre.token,
        },
        body: JSON.stringify({ email: 'rate-limit-probe@example.com', password: 'WrongPassword-123!' }),
      });
      if (res.status === 429) {
        sawRateLimit = true;
        expect(((await res.json()) as { code: string }).code).toBe('RATE_LIMITED');
        break;
      }
    }
    expect(sawRateLimit).toBe(true);
  });
});
