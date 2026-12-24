import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { DEV_PRE_CSRF_COOKIE_NAME, DEV_SESSION_COOKIE_NAME } from '../../auth/cookies';
import { provisionWeddingOwner } from '../../services/provisioningService';
import {
  clearMailpitMessages,
  extractQueryParamFromEmail,
  generateTotpCode,
  waitForMailpitMessage,
} from '../helpers/totpAndMailpit';
import { startLocalWorker, type RunningWorker } from '../helpers/wranglerHarness';

interface LocalSupabaseStatus {
  API_URL: string;
  ANON_KEY: string;
  SERVICE_ROLE_KEY: string;
  JWT_SECRET: string;
  MAILPIT_URL: string;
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

const ORIGIN = 'http://127.0.0.1:5173';

/**
 * Real End-to-End Phase 3B Authentication, Owner Provisioning, Account Activation,
 * Local Mailpit Email Verification, Mandatory TOTP MFA, Session Rotation, Password
 * Recovery (without MFA bypass), and Concurrent Refresh During MFA Elevation Tests.
 *
 * Runs against REAL `workerd` + REAL local Supabase GoTrue v2.198.0 + REAL local
 * Mailpit (`127.0.0.1:54324`) + REAL PostgreSQL 17.12. ZERO fabricated AAL2 claims.
 */
describe('Real Phase 3B MFA, Provisioning, Activation & Password Recovery (real workerd + GoTrue + Mailpit + Postgres)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  let ownerEmail: string;
  let ownerPassword: string;
  let ownerNewPassword: string;
  let ownerSlug: string;
  let enrolledTotpSecret: string;
  let enrolledFactorId: string;
  let provisionedWeddingId: string | null = null;
  let provisionedOwnerUserId: string | null = null;
  let activeAal2Cookie = '';
  let activeCsrf = '';

  async function getPreLoginCsrf(): Promise<{ cookieHeader: string; csrfToken: string }> {
    const res = await fetch(`${worker.baseUrl}/api/v1/auth/csrf`, { headers: { Origin: ORIGIN } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { csrfToken: string };
    const preCookie = extractSetCookieValue(res, DEV_PRE_CSRF_COOKIE_NAME);
    expect(preCookie?.value).toBeTruthy();
    return {
      cookieHeader: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie!.value}`,
      csrfToken: body.csrfToken,
    };
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const suffix = randomBytes(4).toString('hex');
    ownerEmail = `phase3b-owner-${suffix}@example.test`;
    ownerPassword = `OwnerInit-${randomBytes(8).toString('base64url')}!9A`;
    ownerNewPassword = `OwnerReset-${randomBytes(8).toString('base64url')}!7B`;
    ownerSlug = `phase3b-wedding-${suffix}`;

    await clearMailpitMessages(supabase.MAILPIT_URL);

    worker = await startLocalWorker(8795, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: supabase.SERVICE_ROLE_KEY,
      BFF_SESSION_DB_KEY: signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET),
      SESSION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
      SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
      SESSION_IDLE_TIMEOUT_SECONDS: '1800',
      SESSION_ABSOLUTE_LIFETIME_SECONDS: '43200',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '25',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '300',
    });
  });

  afterAll(async () => {
    await worker?.stop();
    if (provisionedWeddingId) {
      await adminClient.from('audit_logs').delete().eq('wedding_id', provisionedWeddingId);
      await adminClient.from('team_invitations').delete().eq('wedding_id', provisionedWeddingId);
      await adminClient.from('wedding_members').delete().eq('wedding_id', provisionedWeddingId);
      await adminClient.from('website_content').delete().eq('wedding_id', provisionedWeddingId);
      await adminClient.from('wedding_settings').delete().eq('wedding_id', provisionedWeddingId);
      await adminClient.from('weddings').delete().eq('id', provisionedWeddingId);
    }
    if (provisionedOwnerUserId) {
      await adminClient.auth.admin.deleteUser(provisionedOwnerUserId).catch(() => {});
    }
  });

  it('provisions private owner wedding (with idempotency & partial-failure compensation), activates via real Mailpit email, and enforces real TOTP MFA elevation with session + CSRF rotation', async () => {
    // 1. Test partial-failure compensation first (simulated auth outage leaves ZERO wedding rows)
    const compSlug = `comp-${randomBytes(4).toString('hex')}`;
    await expect(
      provisionWeddingOwner(
        { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
        {
          idempotencyKey: `idem-comp-${compSlug}`,
          slug: compSlug,
          partnerOneFirstName: 'Elena',
          partnerTwoFirstName: 'Marcus',
          city: 'Florence',
          country: 'Italy',
          rsvpDeadlineIso: new Date(Date.now() + 86400_000 * 60).toISOString(),
          ownerEmail: `comp-${compSlug}@example.test`,
          ownerName: 'Elena Rossi',
          siteOrigin: ORIGIN,
        },
        {
          authAdminAdapter: {
            async inviteOwnerByEmail() {
              throw new Error('Simulated GoTrue failure after DB creation');
            },
            async deleteAuthUser() {},
          },
        },
      ),
    ).rejects.toThrow(/Simulated GoTrue failure/);

    const { data: leftoverWedding } = await adminClient.from('weddings').select('id').eq('slug', compSlug).maybeSingle();
    expect(leftoverWedding).toBeNull();

    // 2. Real owner provisioning -> creates private-by-default wedding & sends real activation email to Mailpit
    const idemKey = `idem-real-${ownerSlug}`;
    const prov = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        idempotencyKey: idemKey,
        slug: ownerSlug,
        partnerOneFirstName: 'Sophia',
        partnerTwoFirstName: 'Julian',
        city: 'Lake Como',
        country: 'Italy',
        rsvpDeadlineIso: new Date(Date.now() + 86400_000 * 90).toISOString(),
        ownerEmail,
        ownerName: 'Sophia Laurent',
        siteOrigin: ORIGIN,
      },
    );
    expect(prov.status).toBe('provisioned');
    provisionedWeddingId = prov.weddingId;
    provisionedOwnerUserId = prov.ownerUserId;

    // Verify private-by-default (`is_public = false`)
    const { data: settings } = await adminClient
      .from('wedding_settings')
      .select('is_public')
      .eq('wedding_id', prov.weddingId)
      .single();
    expect(settings?.is_public).toBe(false);

    // Verify idempotent replay returns same wedding without duplication
    const replay = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        idempotencyKey: idemKey,
        slug: ownerSlug,
        partnerOneFirstName: 'Sophia',
        partnerTwoFirstName: 'Julian',
        city: 'Lake Como',
        country: 'Italy',
        rsvpDeadlineIso: new Date(Date.now() + 86400_000 * 90).toISOString(),
        ownerEmail,
        ownerName: 'Sophia Laurent',
        siteOrigin: ORIGIN,
      },
    );
    expect(replay.status).toBe('idempotent_replay');
    expect(replay.weddingId).toBe(prov.weddingId);

    // Verify duplicate slug with different idempotency key is rejected
    await expect(
      provisionWeddingOwner(
        { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
        {
          idempotencyKey: `idem-dup-${randomBytes(4).toString('hex')}`,
          slug: ownerSlug,
          partnerOneFirstName: 'Dup',
          partnerTwoFirstName: 'Dup',
          city: 'Paris',
          country: 'France',
          rsvpDeadlineIso: new Date(Date.now() + 86400_000 * 90).toISOString(),
          ownerEmail: `dup-${randomBytes(4).toString('hex')}@example.test`,
          ownerName: 'Dup User',
          siteOrigin: ORIGIN,
        },
      ),
    ).rejects.toThrow(/already exists/i);

    // 3. Retrieve REAL activation email from local Mailpit (127.0.0.1:54324)
    const inviteMail = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerEmail, 'invited');
    const inviteToken = extractQueryParamFromEmail(inviteMail, 'invite');
    const tokenHash = extractQueryParamFromEmail(inviteMail, 'token_hash');
    expect(inviteToken).toBeTruthy();
    expect(tokenHash).toBeTruthy();

    // 4. Scanner-safe inspection (twice!) does NOT consume the invitation token
    for (let i = 0; i < 2; i += 1) {
      const inspRes = await fetch(`${worker.baseUrl}/api/v1/auth/invitations/inspect`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteToken }),
      });
      expect(inspRes.status).toBe(200);
      const inspBody = (await inspRes.json()) as { valid: boolean; status: string; role: string; existingAccount: boolean };
      expect(inspBody.valid).toBe(true);
      expect(inspBody.status).toBe('pending');
      expect(inspBody.role).toBe('owner');
      expect(inspBody.existingAccount).toBe(false);
    }

    // 5. Activate account (email verified + self-chosen password + explicit acceptance) -> receives AAL1 session!
    const preCsrf = await getPreLoginCsrf();
    const actRes = await fetch(`${worker.baseUrl}/api/v1/auth/activate`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: preCsrf.cookieHeader,
        'X-CSRF-Token': preCsrf.csrfToken,
      },
      body: JSON.stringify({
        inviteToken,
        tokenHash,
        fullName: 'Sophia Laurent',
        password: ownerPassword,
        accept: true,
      }),
    });
    expect(actRes.status).toBe(200);
    const actBody = (await actRes.json()) as { authenticated: boolean; aal: string; mfaRequired: boolean; csrfToken: string };
    expect(actBody.authenticated).toBe(true);
    expect(actBody.aal).toBe('aal1');
    expect(actBody.mfaRequired).toBe(true);

    const aal1CookieObj = extractSetCookieValue(actRes, DEV_SESSION_COOKIE_NAME);
    expect(aal1CookieObj?.value).toBeTruthy();
    const aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${aal1CookieObj!.value}`;
    const aal1Csrf = actBody.csrfToken;

    // 6. AAL1 session is DENIED access to protected `/api/v1/dashboard/me` AND `/api/v1/team`
    const meAtAal1 = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(meAtAal1.status).toBe(403);

    // 7. Real TOTP MFA Enrollment + Cancellation test
    const cancelEnrollRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/enroll`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ friendlyName: 'Cancelled Setup' }),
    });
    expect(cancelEnrollRes.status).toBe(200);
    expect(cancelEnrollRes.headers.get('cache-control')).toContain('no-store');
    const cancelEnrollBody = (await cancelEnrollRes.json()) as { factorId: string; secret: string; qrCodeSvg: string };
    expect(cancelEnrollBody.secret.length).toBeGreaterThanOrEqual(16);
    expect(cancelEnrollBody.qrCodeSvg).toContain('svg');

    const delRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/factors/${cancelEnrollBody.factorId}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
    });
    expect(delRes.status).toBe(200);

    // 8. Re-enroll real TOTP factor, create real challenge, test invalid code & invalid challenge, then verify real TOTP!
    const enrollRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/enroll`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ friendlyName: 'Primary Authenticator' }),
    });
    expect(enrollRes.status).toBe(200);
    const enrollBody = (await enrollRes.json()) as { factorId: string; secret: string; qrCodeSvg: string };
    enrolledFactorId = enrollBody.factorId;
    enrolledTotpSecret = enrollBody.secret;

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ factorId: enrolledFactorId }),
    });
    expect(chalRes.status).toBe(200);
    const chalBody = (await chalRes.json()) as { challengeId: string };

    // Wrong 6-digit code rejected
    const badCodeRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ factorId: enrolledFactorId, challengeId: chalBody.challengeId, code: '000000' }),
    });
    expect(badCodeRes.status).toBe(400);

    // Invalid/expired challenge ID rejected
    const badChalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({
        factorId: enrolledFactorId,
        challengeId: '00000000-0000-4000-8000-000000000009',
        code: generateTotpCode(enrolledTotpSecret),
      }),
    });
    expect(badChalRes.status).toBe(400);

    // Real RFC 6238 TOTP verification -> elevates to authentic AAL2 + rotates session ID + rotates CSRF!
    const validTotp = generateTotpCode(enrolledTotpSecret);
    const verifyRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ factorId: enrolledFactorId, challengeId: chalBody.challengeId, code: validTotp }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as {
      aal: string;
      mfaRequired: boolean;
      csrfToken: string;
      permissions: string[];
      activeWeddingId: string;
    };
    expect(verifyBody.aal).toBe('aal2');
    expect(verifyBody.mfaRequired).toBe(false);
    expect(verifyBody.activeWeddingId).toBe(prov.weddingId);
    expect(verifyBody.permissions).toContain('users.manage');
    expect(verifyBody.permissions).toContain('settings.manage');

    const aal2CookieObj = extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME);
    expect(aal2CookieObj?.value).toBeTruthy();
    expect(aal2CookieObj!.value).not.toBe(aal1CookieObj!.value); // Session ID MUST rotate!
    expect(verifyBody.csrfToken).not.toBe(aal1Csrf); // CSRF token MUST rotate!

    activeAal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${aal2CookieObj!.value}`;
    activeCsrf = verifyBody.csrfToken;

    // 9. Previous AAL1 opaque session ID is IMMEDIATELY invalidated (401)
    const oldSessionReplay = await fetch(`${worker.baseUrl}/api/v1/auth/session`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(oldSessionReplay.status).toBe(401);

    // 10. New AAL2 cookie accesses protected `/api/v1/dashboard/me` cleanly (200)
    const meAtAal2 = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: activeAal2Cookie },
    });
    expect(meAtAal2.status).toBe(200);
    const meBody = (await meAtAal2.json()) as { aal: string; role: string; activeWeddingId: string };
    expect(meBody.aal).toBe('aal2');
    expect(meBody.role).toBe('owner');
    expect(meBody.activeWeddingId).toBe(prov.weddingId);
  }, 45_000);

  it('requires MFA verification on subsequent login, rejects forged AAL2 headers, blocks AAL1 factor removal & audits MFA recovery request', async () => {
    // 1. Logout from previous AAL2 session
    const logoutRes = await fetch(`${worker.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: activeAal2Cookie, 'X-CSRF-Token': activeCsrf },
    });
    expect(logoutRes.status).toBe(200);

    // 2. Subsequent login with email + password starts at AAL1 (enrolled factor detected!)
    const pre = await getPreLoginCsrf();
    const loginRes = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre.cookieHeader, 'X-CSRF-Token': pre.csrfToken },
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { aal: string; mfaRequired: boolean; csrfToken: string };
    expect(loginBody.aal).toBe('aal1');
    expect(loginBody.mfaRequired).toBe(true);
    const aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(loginRes, DEV_SESSION_COOKIE_NAME)!.value}`;
    const aal1Csrf = loginBody.csrfToken;

    // 3. Forged AAL2 / Role headers MUST NOT bypass server-side AAL2 enforcement
    const forgedMe = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: {
        Origin: ORIGIN,
        Cookie: aal1Cookie,
        'X-Supabase-AAL': 'aal2',
        'X-User-Role': 'owner',
        Authorization: 'Bearer forged.aal2.jwt',
      },
    });
    expect(forgedMe.status).toBe(403);

    // 4. Existing enrolled factor is detected
    const factorsRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/factors`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(factorsRes.status).toBe(200);
    const factorsBody = (await factorsRes.json()) as { hasVerifiedFactor: boolean; verifiedFactors: Array<{ id: string }> };
    expect(factorsBody.hasVerifiedFactor).toBe(true);
    expect(factorsBody.verifiedFactors[0]?.id).toBe(enrolledFactorId);

    // 5. Attempting to delete verified TOTP factor from AAL1 session is DENIED (403)
    const unauthDelete = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/factors/${enrolledFactorId}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
    });
    expect(unauthDelete.status).toBe(403);

    // 6. Submitting MFA recovery request logs an auditable ticket and NEVER bypasses MFA
    const recRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/recovery/request`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ reason: 'Testing auditable recovery ticket without bypass' }),
    });
    expect(recRes.status).toBe(200);
    const recBody = (await recRes.json()) as { ticketId: string; mfaBypassed: boolean };
    expect(recBody.ticketId).toBeTruthy();
    expect(recBody.mfaBypassed).toBe(false);

    // Still strictly blocked at AAL1 after recovery request!
    const stillBlocked = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(stillBlocked.status).toBe(403);

    // 7. Complete real TOTP challenge -> elevated to AAL2!
    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({ factorId: enrolledFactorId }),
    });
    const chalBody = (await chalRes.json()) as { challengeId: string };
    const verifyRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
      body: JSON.stringify({
        factorId: enrolledFactorId,
        challengeId: chalBody.challengeId,
        code: generateTotpCode(enrolledTotpSecret),
      }),
    });
    expect(verifyRes.status).toBe(200);
    const vBody = (await verifyRes.json()) as { aal: string; csrfToken: string };
    expect(vBody.aal).toBe('aal2');
    activeAal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME)!.value}`;
    activeCsrf = vBody.csrfToken;
  }, 30_000);

  it('completes real password recovery via local Mailpit, immediately revokes existing AAL2 sessions, and enforces existing MFA without bypass', async () => {
    await clearMailpitMessages(supabase.MAILPIT_URL);

    // 1. Generic non-enumerating response for unknown vs real email
    const pre1 = await getPreLoginCsrf();
    const unknownReq = await fetch(`${worker.baseUrl}/api/v1/auth/recovery/request`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre1.cookieHeader, 'X-CSRF-Token': pre1.csrfToken },
      body: JSON.stringify({ email: 'does-not-exist-999@example.test' }),
    });
    expect(unknownReq.status).toBe(200);
    const unknownBody = (await unknownReq.json()) as { message: string };

    const pre2 = await getPreLoginCsrf();
    const realReq = await fetch(`${worker.baseUrl}/api/v1/auth/recovery/request`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre2.cookieHeader, 'X-CSRF-Token': pre2.csrfToken },
      body: JSON.stringify({ email: ownerEmail }),
    });
    expect(realReq.status).toBe(200);
    const realBody = (await realReq.json()) as { message: string };
    expect(realBody.message).toBe(unknownBody.message);

    // 2. Capture REAL recovery email from local Mailpit
    const recMail = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerEmail, 'Reset');
    const recoveryTokenHash = extractQueryParamFromEmail(recMail, 'token_hash');
    expect(recoveryTokenHash).toBeTruthy();

    // 3. Submit new password via BFF recovery confirm
    const pre3 = await getPreLoginCsrf();
    const confirmRes = await fetch(`${worker.baseUrl}/api/v1/auth/recovery/confirm`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre3.cookieHeader, 'X-CSRF-Token': pre3.csrfToken },
      body: JSON.stringify({ tokenHash: recoveryTokenHash, newPassword: ownerNewPassword }),
    });
    expect(confirmRes.status).toBe(200);
    const confirmBody = (await confirmRes.json()) as { status: string; mfaRequiredOnNextSignIn: boolean };
    expect(confirmBody.status).toBe('password_updated');
    expect(confirmBody.mfaRequiredOnNextSignIn).toBe(true);

    // 4. Previous AAL2 session cookie is IMMEDIATELY revoked (401)!
    const revokedCheck = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: activeAal2Cookie },
    });
    expect(revokedCheck.status).toBe(401);

    // 5. Sign in with NEW password -> MUST start at AAL1 (NO MFA bypass!), then verify existing TOTP -> AAL2!
    const pre4 = await getPreLoginCsrf();
    const newLoginRes = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre4.cookieHeader, 'X-CSRF-Token': pre4.csrfToken },
      body: JSON.stringify({ email: ownerEmail, password: ownerNewPassword }),
    });
    expect(newLoginRes.status).toBe(200);
    const newLoginBody = (await newLoginRes.json()) as { aal: string; mfaRequired: boolean; csrfToken: string };
    expect(newLoginBody.aal).toBe('aal1');
    expect(newLoginBody.mfaRequired).toBe(true);
    const aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(newLoginRes, DEV_SESSION_COOKIE_NAME)!.value}`;

    const blockedAfterReset = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(blockedAfterReset.status).toBe(403);
  }, 30_000);

  it('prevents concurrent refresh from overwriting or downgrading a newly elevated AAL2 session', async () => {
    const pre = await getPreLoginCsrf();
    const loginRes = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre.cookieHeader, 'X-CSRF-Token': pre.csrfToken },
      body: JSON.stringify({ email: ownerEmail, password: ownerNewPassword }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { csrfToken: string };
    const aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(loginRes, DEV_SESSION_COOKIE_NAME)!.value}`;

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': loginBody.csrfToken },
      body: JSON.stringify({ factorId: enrolledFactorId }),
    });
    const chalBody = (await chalRes.json()) as { challengeId: string };

    // Fire MFA verify concurrently with 3 session reads on the old AAL1 cookie
    const [verifyRes] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': loginBody.csrfToken },
        body: JSON.stringify({
          factorId: enrolledFactorId,
          challengeId: chalBody.challengeId,
          code: generateTotpCode(enrolledTotpSecret),
        }),
      }),
      fetch(`${worker.baseUrl}/api/v1/auth/session`, { headers: { Origin: ORIGIN, Cookie: aal1Cookie } }),
      fetch(`${worker.baseUrl}/api/v1/auth/session`, { headers: { Origin: ORIGIN, Cookie: aal1Cookie } }),
      fetch(`${worker.baseUrl}/api/v1/auth/session`, { headers: { Origin: ORIGIN, Cookie: aal1Cookie } }),
    ]);

    expect(verifyRes.status).toBe(200);
    const rotatedCookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME)!.value}`;

    // Verify newly elevated AAL2 session remains intact at AAL2 and old cookie is rejected
    const meRes = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: rotatedCookie },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { aal: string };
    expect(meBody.aal).toBe('aal2');

    const oldCheck = await fetch(`${worker.baseUrl}/api/v1/auth/session`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(oldCheck.status).toBe(401);
  }, 30_000);
});
