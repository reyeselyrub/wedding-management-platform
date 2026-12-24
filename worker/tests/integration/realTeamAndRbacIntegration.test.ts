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

function extractSetCookieValue(res: Response, cookieName: string): string | null {
  const headers = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') ?? ''];
  for (const h of headers) {
    if (h.startsWith(`${cookieName}=`)) {
      return h.slice(cookieName.length + 1).split(';')[0] ?? '';
    }
  }
  return null;
}

const ORIGIN = 'http://127.0.0.1:5173';

/**
 * Real End-to-End Team Invitations, Multi-Wedding Memberships, Role Enforcement,
 * Immediate Membership Revocation on Active Sessions, and Concurrent Last-Owner
 * Protection Tests against real `workerd` + real GoTrue + real Mailpit + real Postgres.
 */
describe('Real Phase 3B Team Invitations, Multi-Wedding RBAC, Revocation & Ownership Concurrency', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  const cleanupWeddingIds: string[] = [];
  const cleanupUserIds: string[] = [];

  let weddingAId = '';
  let weddingBId = '';
  let ownerACookie = '';
  let ownerACsrf = '';
  let ownerBCookie = '';
  let ownerBCsrf = '';
  let plannerEmail = '';
  let plannerUserId = '';
  let plannerCookie = '';
  let plannerCsrf = '';

  async function getPreLoginCsrf(): Promise<{ cookieHeader: string; csrfToken: string }> {
    const res = await fetch(`${worker.baseUrl}/api/v1/auth/csrf`, { headers: { Origin: ORIGIN } });
    const body = (await res.json()) as { csrfToken: string };
    const preCookie = extractSetCookieValue(res, DEV_PRE_CSRF_COOKIE_NAME);
    return { cookieHeader: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie!}`, csrfToken: body.csrfToken };
  }

  async function activateAndEnrollMfa(inviteToken: string, tokenHash: string, fullName: string, password: string) {
    const pre = await getPreLoginCsrf();
    const actRes = await fetch(`${worker.baseUrl}/api/v1/auth/activate`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre.cookieHeader, 'X-CSRF-Token': pre.csrfToken },
      body: JSON.stringify({ inviteToken, tokenHash, fullName, password, accept: true }),
    });
    expect(actRes.status).toBe(200);
    const actBody = (await actRes.json()) as { csrfToken: string; user: { id: string } };
    const aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(actRes, DEV_SESSION_COOKIE_NAME)!}`;

    const enrollRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/enroll`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ friendlyName: 'Test Authenticator' }),
    });
    expect(enrollRes.status).toBe(200);
    const enrollBody = (await enrollRes.json()) as { factorId: string; secret: string };

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ factorId: enrollBody.factorId }),
    });
    const chalBody = (await chalRes.json()) as { challengeId: string };

    const verifyRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({
        factorId: enrollBody.factorId,
        challengeId: chalBody.challengeId,
        code: generateTotpCode(enrollBody.secret),
      }),
    });
    expect(verifyRes.status).toBe(200);
    const vBody = (await verifyRes.json()) as { csrfToken: string };
    const aal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME)!}`;
    return { userId: actBody.user.id, cookie: aal2Cookie, csrf: vBody.csrfToken, secret: enrollBody.secret };
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    await clearMailpitMessages(supabase.MAILPIT_URL);

    worker = await startLocalWorker(8796, {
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
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '30',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '400',
    });

    // Provision Owner A (Wedding A) and Owner B (Wedding B) and elevate both to real AAL2!
    const tag = randomBytes(4).toString('hex');
    const ownerAEmail = `owner-a-${tag}@example.test`;
    const ownerBEmail = `owner-b-${tag}@example.test`;
    plannerEmail = `planner-${tag}@example.test`;

    const provA = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        idempotencyKey: `idem-ta-${tag}`,
        slug: `team-a-${tag}`,
        partnerOneFirstName: 'Claire',
        partnerTwoFirstName: 'Henri',
        city: 'Paris',
        country: 'France',
        rsvpDeadlineIso: new Date(Date.now() + 86400_000 * 90).toISOString(),
        ownerEmail: ownerAEmail,
        ownerName: 'Claire Owner',
        siteOrigin: ORIGIN,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);
    if (provA.ownerUserId) cleanupUserIds.push(provA.ownerUserId);

    const mailA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const sessA = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailA, 'invite')!,
      extractQueryParamFromEmail(mailA, 'token_hash')!,
      'Claire Owner',
      `OwnerAPass-${tag}!1`,
    );
    ownerACookie = sessA.cookie;
    ownerACsrf = sessA.csrf;

    const provB = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        idempotencyKey: `idem-tb-${tag}`,
        slug: `team-b-${tag}`,
        partnerOneFirstName: 'Nadia',
        partnerTwoFirstName: 'Liam',
        city: 'Rome',
        country: 'Italy',
        rsvpDeadlineIso: new Date(Date.now() + 86400_000 * 90).toISOString(),
        ownerEmail: ownerBEmail,
        ownerName: 'Nadia Owner',
        siteOrigin: ORIGIN,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);
    if (provB.ownerUserId) cleanupUserIds.push(provB.ownerUserId);

    const mailB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const sessB = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailB, 'invite')!,
      extractQueryParamFromEmail(mailB, 'token_hash')!,
      'Nadia Owner',
      `OwnerBPass-${tag}!2`,
    );
    ownerBCookie = sessB.cookie;
    ownerBCsrf = sessB.csrf;
  }, 60_000);

  afterAll(async () => {
    await worker?.stop();
    for (const wid of cleanupWeddingIds) {
      await adminClient.from('audit_logs').delete().eq('wedding_id', wid);
      await adminClient.from('team_invitations').delete().eq('wedding_id', wid);
      await adminClient.from('wedding_members').delete().eq('wedding_id', wid);
      await adminClient.from('website_content').delete().eq('wedding_id', wid);
      await adminClient.from('wedding_settings').delete().eq('wedding_id', wid);
      await adminClient.from('weddings').delete().eq('id', wid);
    }
    for (const uid of cleanupUserIds) {
      await adminClient.auth.admin.deleteUser(uid).catch(() => {});
    }
  });

  it('invites a new team member, supports resend rotation & revoke, activates with mandatory MFA, and enforces planner RBAC restrictions', async () => {
    await clearMailpitMessages(supabase.MAILPIT_URL);

    // 1. Attempting to invite `owner` role through team API is rejected (400)
    const badOwnerInvite = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ name: 'Rogue Owner', email: 'rogue@example.test', role: 'owner' }),
    });
    expect(badOwnerInvite.status).toBe(400);

    // 2. Invite & revoke a temporary viewer invitation
    const tempEmail = `revoked-${randomBytes(3).toString('hex')}@example.test`;
    const tempInvRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ name: 'Temp Viewer', email: tempEmail, role: 'viewer' }),
    });
    expect(tempInvRes.status).toBe(201);
    const tempInvBody = (await tempInvRes.json()) as { invitation: { id: string } };
    const tempMail = await waitForMailpitMessage(supabase.MAILPIT_URL, tempEmail, 'invited');
    const tempToken = extractQueryParamFromEmail(tempMail, 'invite')!;

    const revokeRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations/${tempInvBody.invitation.id}/revoke`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(revokeRes.status).toBe(200);

    // Revoked invitation inspection reports `revoked`
    const revInspect = await fetch(`${worker.baseUrl}/api/v1/auth/invitations/inspect`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken: tempToken }),
    });
    const revInspectBody = (await revInspect.json()) as { valid: boolean; status: string };
    expect(revInspectBody.valid).toBe(false);
    expect(revInspectBody.status).toBe('revoked');

    // 3. Invite new Planner to Wedding A, resend (invalidating old link), and accept with new link
    await clearMailpitMessages(supabase.MAILPIT_URL);
    const invRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ name: 'Camille Planner', email: plannerEmail, role: 'planner' }),
    });
    expect(invRes.status).toBe(201);
    const invBody = (await invRes.json()) as { invitation: { id: string } };
    const firstMail = await waitForMailpitMessage(supabase.MAILPIT_URL, plannerEmail, 'invited');
    const firstToken = extractQueryParamFromEmail(firstMail, 'invite')!;

    // Resend rotates invitation token hash -> firstToken immediately becomes revoked!
    await clearMailpitMessages(supabase.MAILPIT_URL);
    const resendRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations/${invBody.invitation.id}/resend`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(resendRes.status).toBe(200);

    const firstTokenInspect = await fetch(`${worker.baseUrl}/api/v1/auth/invitations/inspect`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken: firstToken }),
    });
    expect(((await firstTokenInspect.json()) as { status: string }).status).toBe('revoked');

    // Note: Supabase `inviteUserByEmail` already created the unconfirmed user on the first invite,
    // so resend delivers the rotated link via local Mailpit while the original Supabase `token_hash`
    // remains valid for email verification!
    const resendMail = await waitForMailpitMessage(supabase.MAILPIT_URL, plannerEmail);
    const secondToken = extractQueryParamFromEmail(resendMail, 'invite')!;
    const supabaseTokenHash =
      extractQueryParamFromEmail(resendMail, 'token_hash') ?? extractQueryParamFromEmail(firstMail, 'token_hash')!;
    expect(secondToken).not.toBe(firstToken);

    const plannerSession = await activateAndEnrollMfa(
      secondToken,
      supabaseTokenHash,
      'Camille Planner',
      `PlannerPass-${randomBytes(4).toString('hex')}!3A`,
    );
    plannerUserId = plannerSession.userId;
    cleanupUserIds.push(plannerUserId);
    plannerCookie = plannerSession.cookie;
    plannerCsrf = plannerSession.csrf;

    // 4. Planner (AAL2) CAN view `/api/v1/team`, CANNOT invite or self-promote (403)
    const teamRead = await fetch(`${worker.baseUrl}/api/v1/team`, {
      headers: { Origin: ORIGIN, Cookie: plannerCookie },
    });
    expect(teamRead.status).toBe(200);

    const plannerInviteDenied = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerCookie, 'X-CSRF-Token': plannerCsrf },
      body: JSON.stringify({ name: 'Sneaky', email: 'sneaky@example.test', role: 'viewer' }),
    });
    expect(plannerInviteDenied.status).toBe(403);

    const selfPromoteDenied = await fetch(`${worker.baseUrl}/api/v1/team/members/${plannerUserId}/role`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerCookie, 'X-CSRF-Token': plannerCsrf },
      body: JSON.stringify({ role: 'partner' }),
    });
    expect(selfPromoteDenied.status).toBe(403);
  }, 45_000);

  it('invites an existing user to a second wedding, rejects wrong-recipient acceptance, and switches active weddings with distinct roles', async () => {
    await clearMailpitMessages(supabase.MAILPIT_URL);

    // Owner B invites existing Planner user as `viewer` on Wedding B
    const invB = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
      body: JSON.stringify({ name: 'Camille Planner', email: plannerEmail, role: 'viewer' }),
    });
    expect(invB.status).toBe(201);

    const mailForExisting = await waitForMailpitMessage(supabase.MAILPIT_URL, plannerEmail, 'invited');
    const inviteBToken = extractQueryParamFromEmail(mailForExisting, 'invite')!;
    expect(inviteBToken).toBeTruthy();

    // Inspection detects `existingAccount: true` without consuming token
    const inspB = await fetch(`${worker.baseUrl}/api/v1/auth/invitations/inspect`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken: inviteBToken }),
    });
    const inspBBody = (await inspB.json()) as { valid: boolean; existingAccount: boolean; role: string };
    expect(inspBBody.valid).toBe(true);
    expect(inspBBody.existingAccount).toBe(true);
    expect(inspBBody.role).toBe('viewer');

    // Wrong logged-in user (Owner A) attempting to accept forwarded invitation is REJECTED (403)
    const wrongAccept = await fetch(`${worker.baseUrl}/api/v1/auth/invitations/accept`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ inviteToken: inviteBToken, accept: true }),
    });
    expect(wrongAccept.status).toBe(403);

    // Matching AAL2 user (Camille) accepts -> now belongs to BOTH Wedding A (planner) & Wedding B (viewer)!
    const goodAccept = await fetch(`${worker.baseUrl}/api/v1/auth/invitations/accept`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerCookie, 'X-CSRF-Token': plannerCsrf },
      body: JSON.stringify({ inviteToken: inviteBToken, accept: true }),
    });
    expect(goodAccept.status).toBe(200);
    const acceptBody = (await goodAccept.json()) as { memberships: Array<{ weddingId: string; role: string }> };
    expect(acceptBody.memberships.length).toBe(2);

    // Active wedding switched to Wedding B -> role is `viewer` (0 permissions)
    const meB = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: plannerCookie },
    });
    const meBBody = (await meB.json()) as { activeWeddingId: string; role: string; permissions: string[] };
    expect(meBBody.activeWeddingId).toBe(weddingBId);
    expect(meBBody.role).toBe('viewer');
    expect(meBBody.permissions).toEqual([]);

    // Switch back to Wedding A -> role is `planner` (6 permissions)
    const switchA = await fetch(`${worker.baseUrl}/api/v1/auth/active-wedding`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerCookie, 'X-CSRF-Token': plannerCsrf },
      body: JSON.stringify({ weddingId: weddingAId }),
    });
    expect(switchA.status).toBe(200);
    const switchABody = (await switchA.json()) as { role: string; permissions: string[] };
    expect(switchABody.role).toBe('planner');
    expect(switchABody.permissions).toContain('guests.manage');
    expect(switchABody.permissions).not.toContain('users.manage');
  }, 30_000);

  it('enforces immediate membership revocation on active session without disrupting unrelated wedding memberships', async () => {
    // 1. Owner A changes Camille from `planner` to `coordinator` -> reflected immediately on next request
    const roleRes = await fetch(`${worker.baseUrl}/api/v1/team/members/${plannerUserId}/role`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ role: 'coordinator' }),
    });
    expect(roleRes.status).toBe(200);

    const meUpdated = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: plannerCookie },
    });
    const meUpdatedBody = (await meUpdated.json()) as { role: string; permissions: string[] };
    expect(meUpdatedBody.role).toBe('coordinator');
    expect(meUpdatedBody.permissions).not.toContain('guests.manage');

    // 2. Owner A attempts ownership transfer (`role: 'owner'`) -> rejected (400)
    const transferRes = await fetch(`${worker.baseUrl}/api/v1/team/members/${plannerUserId}/role`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ role: 'owner' }),
    });
    expect(transferRes.status).toBe(400);

    // 3. Owner A removes Camille from Wedding A while Camille STILL holds a valid AAL2 BFF cookie!
    const removeRes = await fetch(`${worker.baseUrl}/api/v1/team/members/${plannerUserId}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(removeRes.status).toBe(200);

    // 4. Camille's VERY NEXT request targeting Wedding A (`switchActiveWedding` to Wedding A) fails IMMEDIATELY (403)!
    const deniedSwitchA = await fetch(`${worker.baseUrl}/api/v1/auth/active-wedding`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerCookie, 'X-CSRF-Token': plannerCsrf },
      body: JSON.stringify({ weddingId: weddingAId }),
    });
    expect(deniedSwitchA.status).toBe(403);

    // 5. Meanwhile, Camille STILL retains valid access to Wedding B (unrelated wedding NOT revoked!)
    const meStillB = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: { Origin: ORIGIN, Cookie: plannerCookie },
    });
    expect(meStillB.status).toBe(200);
    const meStillBBody = (await meStillB.json()) as { activeWeddingId: string; role: string; memberships: Array<{ weddingId: string }> };
    expect(meStillBBody.activeWeddingId).toBe(weddingBId);
    expect(meStillBBody.role).toBe('viewer');
    expect(meStillBBody.memberships.map((m) => m.weddingId)).toEqual([weddingBId]);
  }, 30_000);

  it('prevents concurrent revocation of the last two owners from ever leaving a wedding with zero active owners (real PostgreSQL FOR UPDATE lock)', async () => {
    // Create a second temporary owner on Wedding A via service_role so Wedding A has 2 active owners,
    // then race two simultaneous revocations against real PostgreSQL 17.12!
    const secondOwnerEmail = `owner2-race-${randomBytes(4).toString('hex')}@example.test`;
    const { data: u2, error: u2Err } = await adminClient.auth.admin.createUser({
      email: secondOwnerEmail,
      password: `Owner2Pass-${randomBytes(6).toString('hex')}!9A`,
      email_confirm: true,
      user_metadata: { full_name: 'Second Owner' },
    });
    expect(u2Err).toBeNull();
    const user2Id = u2.user!.id;
    cleanupUserIds.push(user2Id);

    const { data: insertedM2, error: m2Err } = await adminClient
      .from('wedding_members')
      .insert({ wedding_id: weddingAId, user_id: user2Id, role: 'owner', status: 'active' })
      .select('id')
      .single();
    expect(m2Err).toBeNull();

    const { data: allOwners } = await adminClient
      .from('wedding_members')
      .select('id')
      .eq('wedding_id', weddingAId)
      .eq('role', 'owner')
      .eq('status', 'active')
      .is('revoked_at', null);
    expect(allOwners?.length).toBe(2);

    const [owner1Row, owner2Row] = allOwners!;

    // Fire BOTH revocations at the exact same instant!
    const [res1, res2] = await Promise.all([
      adminClient
        .from('wedding_members')
        .update({ status: 'revoked', revoked_at: new Date().toISOString() })
        .eq('id', owner1Row!.id),
      adminClient
        .from('wedding_members')
        .update({ status: 'revoked', revoked_at: new Date().toISOString() })
        .eq('id', owner2Row!.id),
    ]);

    // Exactly ONE must succeed and exactly ONE must be rejected by the serialized last-owner trigger (23514)!
    const succeeded = [res1, res2].filter((r) => !r.error).length;
    const failed = [res1, res2].filter((r) => r.error?.code === '23514').length;
    expect(succeeded).toBe(1);
    expect(failed).toBe(1);

    const { data: remainingOwners } = await adminClient
      .from('wedding_members')
      .select('id')
      .eq('wedding_id', weddingAId)
      .eq('role', 'owner')
      .eq('status', 'active')
      .is('revoked_at', null);
    expect(remainingOwners?.length).toBe(1);

    // Clean up second owner membership if it happened to be the survivor by restoring owner 1 first
    if (remainingOwners?.[0]?.id === insertedM2!.id) {
      await adminClient
        .from('wedding_members')
        .update({ status: 'active', revoked_at: null })
        .eq('id', owner1Row!.id);
      await adminClient
        .from('wedding_members')
        .update({ status: 'revoked', revoked_at: new Date().toISOString() })
        .eq('id', insertedM2!.id);
    }
  }, 30_000);
});
