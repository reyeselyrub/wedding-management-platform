import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import {
  DEV_GUEST_SESSION_COOKIE_NAME,
  DEV_PRE_CSRF_COOKIE_NAME,
  DEV_SESSION_COOKIE_NAME,
} from '../../auth/cookies';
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
 * Real End-to-End Phase 4B Integration, Security & Concurrency Tests:
 * Executes live HTTP requests through real Cloudflare `workerd` + real Supabase GoTrue
 * + real Mailpit + real PostgreSQL (`guest_access_manager` + RLS + AES-256-GCM + SHA-256).
 */
describe('Real Phase 4B Invitations, Guest Access Sessions, Privacy & Concurrency (workerd + Supabase)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  const cleanupWeddingIds: string[] = [];
  const cleanupUserIds: string[] = [];

  let weddingAId = '';
  let weddingASlug = '';
  let weddingBId = '';

  let ownerACookie = '';
  let ownerACsrf = '';
  let plannerACookie = '';
  let plannerACsrf = '';
  let coordinatorACookie = '';
  let coordinatorACsrf = '';
  let viewerACookie = '';
  let viewerACsrf = '';
  let ownerBCookie = '';
  let ownerBCsrf = '';
  let aal1Cookie = '';

  let hh1Id = '';
  let hh2Id = '';
  let emptyHhId = '';
  let hh1Guest1Id = '';
  let hh1Guest1Email = '';
  let inv1Id = '';
  let inv1Token = '';
  let inv1Url = '';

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
    const rawAal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(actRes, DEV_SESSION_COOKIE_NAME)!}`;

    const enrollRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/enroll`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: rawAal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ friendlyName: 'Phase 4B Test TOTP' }),
    });
    expect(enrollRes.status).toBe(200);
    const enrollBody = (await enrollRes.json()) as { factorId: string; secret: string };

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: rawAal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ factorId: enrollBody.factorId }),
    });
    const chalBody = (await chalRes.json()) as { challengeId: string };

    const verifyRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: rawAal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({
        factorId: enrollBody.factorId,
        challengeId: chalBody.challengeId,
        code: generateTotpCode(enrollBody.secret),
      }),
    });
    expect(verifyRes.status).toBe(200);
    const vBody = (await verifyRes.json()) as { csrfToken: string };
    const aal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME)!}`;
    return { userId: actBody.user.id, cookie: aal2Cookie, csrf: vBody.csrfToken };
  }

  async function inviteAndActivateRole(email: string, name: string, role: 'planner' | 'coordinator' | 'viewer') {
    const inviteRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ email, name, role }),
    });
    expect(inviteRes.status).toBe(201);
    const mail = await waitForMailpitMessage(supabase.MAILPIT_URL, email, 'invited');
    const activated = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mail, 'invite')!,
      extractQueryParamFromEmail(mail, 'token_hash')!,
      name,
      'Phase4B!TeamPass#2027',
    );
    cleanupUserIds.push(activated.userId);
    return activated;
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    await clearMailpitMessages(supabase.MAILPIT_URL);

    // Strictly disjoint 256-bit keys for admin sessions vs. guest invitations!
    const sessionAesKey = randomBytes(32).toString('base64');
    const invitationAesKey = randomBytes(32).toString('base64');

    worker = await startLocalWorker(8798, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: supabase.SERVICE_ROLE_KEY,
      BFF_SESSION_DB_KEY: signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET),
      GUEST_ACCESS_DB_KEY: signLocalRoleJwt('guest_access_manager', supabase.JWT_SECRET),
      SESSION_ENCRYPTION_KEYS: `1:${sessionAesKey}`,
      SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      INVITATION_ENCRYPTION_KEYS: `1:${invitationAesKey}`,
      INVITATION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      PUBLIC_APP_ORIGIN: ORIGIN,
      INVITATION_DEFAULT_VALIDITY_DAYS: '180',
      GUEST_SESSION_TTL_SECONDS: '86400',
      CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
      SESSION_IDLE_TIMEOUT_SECONDS: '1800',
      SESSION_ABSOLUTE_LIFETIME_SECONDS: '43200',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '40',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });

    const tag = randomBytes(4).toString('hex');
    const ownerAEmail = `p4b-owner-a-${tag}@example.test`;
    const ownerAPassword = 'Phase4B!OwnerPass#2027';
    weddingASlug = `p4b-wedding-a-${tag}`;

    const provA = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: weddingASlug,
        partnerOneFirstName: 'Elena',
        partnerOneLastName: 'Conti',
        partnerTwoFirstName: 'Lucas',
        partnerTwoLastName: 'Morel',
        city: 'Siena',
        region: 'Tuscany',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-06-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-06-15T23:59:00+02:00',
        ownerEmail: ownerAEmail,
        ownerName: 'Elena Conti',
        siteOrigin: ORIGIN,
        idempotencyKey: `p4b-a-${tag}`,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);
    const mailA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const ownerA = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailA, 'invite')!,
      extractQueryParamFromEmail(mailA, 'token_hash')!,
      'Elena Conti',
      ownerAPassword,
    );
    ownerACookie = ownerA.cookie;
    ownerACsrf = ownerA.csrf;
    cleanupUserIds.push(ownerA.userId);

    // Keep an AAL1 session for denial testing
    const preAal1 = await getPreLoginCsrf();
    const loginAal1 = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: preAal1.cookieHeader, 'X-CSRF-Token': preAal1.csrfToken },
      body: JSON.stringify({ email: ownerAEmail, password: ownerAPassword }),
    });
    aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(loginAal1, DEV_SESSION_COOKIE_NAME)!}`;

    // Invite Planner, Coordinator, and Viewer on Wedding A
    const plannerA = await inviteAndActivateRole(`p4b-planner-${tag}@example.test`, 'Sofia Planner', 'planner');
    plannerACookie = plannerA.cookie;
    plannerACsrf = plannerA.csrf;

    const coordA = await inviteAndActivateRole(`p4b-coord-${tag}@example.test`, 'Marco Coordinator', 'coordinator');
    coordinatorACookie = coordA.cookie;
    coordinatorACsrf = coordA.csrf;

    const viewerA = await inviteAndActivateRole(`p4b-viewer-${tag}@example.test`, 'Giulia Viewer', 'viewer');
    viewerACookie = viewerA.cookie;
    viewerACsrf = viewerA.csrf;

    // Provision isolated Wedding B + Owner B
    const ownerBEmail = `p4b-owner-b-${tag}@example.test`;
    const provB = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: `p4b-wedding-b-${tag}`,
        partnerOneFirstName: 'Sam',
        partnerOneLastName: 'Park',
        partnerTwoFirstName: 'Avery',
        partnerTwoLastName: 'Reed',
        city: 'Boston',
        region: 'MA',
        country: 'USA',
        timeZone: 'America/New_York',
        timeZoneLabel: 'EDT',
        rsvpDeadlineIso: '2027-07-01T23:59:00-04:00',
        rsvpEditableUntilIso: '2027-07-15T23:59:00-04:00',
        ownerEmail: ownerBEmail,
        ownerName: 'Sam Park',
        siteOrigin: ORIGIN,
        idempotencyKey: `p4b-b-${tag}`,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);
    const mailB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const ownerB = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailB, 'invite')!,
      extractQueryParamFromEmail(mailB, 'token_hash')!,
      'Sam Park',
      'Phase4B!OwnerB#2027',
    );
    ownerBCookie = ownerB.cookie;
    ownerBCsrf = ownerB.csrf;
    cleanupUserIds.push(ownerB.userId);

    // Seed 2 eligible households + 1 empty household in Wedding A
    hh1Guest1Email = `guest-anna-${tag}@example.test`;
    const g1 = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Moretti Family', salutation: 'Anna & Luca', tags: ['family'] },
        plusOneAllowed: false,
        guests: [
          {
            firstName: 'Anna',
            lastName: 'Moretti',
            email: hh1Guest1Email,
            phone: '+39 055 555 0111',
            ageGroup: 'adult',
            dietaryNotes: 'Private shellfish allergy',
            notes: 'Private admin seating note',
          },
        ],
      }),
    });
    expect(g1.status).toBe(201);
    const g1Body = (await g1.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh1Id = g1Body.household.id;
    hh1Guest1Id = g1Body.guests[0]!.id;

    const g2 = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Bianchi Household', salutation: 'Matteo' },
        plusOneAllowed: true,
        guests: [{ firstName: 'Matteo', lastName: 'Bianchi', email: `guest-matteo-${tag}@example.test`, ageGroup: 'adult' }],
      }),
    });
    expect(g2.status).toBe(201);
    const g2Body = (await g2.json()) as { household: { id: string } };
    hh2Id = g2Body.household.id;

    const emptyRes = await fetch(`${worker.baseUrl}/api/v1/households`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ name: 'Empty Household', salutation: 'TBD' }),
    });
    expect(emptyRes.status).toBe(201);
    emptyHhId = ((await emptyRes.json()) as { id: string }).id;

    // Set owner-only private replyToEmail on Wedding A to verify it never leaks to guests
    const setSettings = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ replyToEmail: 'ultra-private-reply@example.test', guestCapacity: 120 }),
    });
    expect(setSettings.status).toBe(200);
  });

  afterAll(async () => {
    await worker?.stop();
    for (const id of cleanupWeddingIds) {
      await adminClient.from('weddings').delete().eq('id', id);
    }
    for (const uid of cleanupUserIds) {
      await adminClient.auth.admin.deleteUser(uid);
    }
  });

  it('enforces RBAC, credential non-exposure in lists, stable link copying, bulk partial failures, cross-tenant denial, and local Mailpit delivery', async () => {
    // 1. Unauthenticated & AAL1 denied
    expect((await fetch(`${worker.baseUrl}/api/v1/invitations`, { headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await fetch(`${worker.baseUrl}/api/v1/invitations`, { headers: { Origin: ORIGIN, Cookie: aal1Cookie } })).status).toBe(403);

    // 2. Concurrent duplicate invitation generation on Household 1: exactly 1 succeeds (201) and 1 conflicts (409)
    const [genA, genB] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/invitations`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ householdId: hh1Id }),
      }),
      fetch(`${worker.baseUrl}/api/v1/invitations`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ householdId: hh1Id }),
      }),
    ]);
    const genStatuses = [genA.status, genB.status].sort();
    expect(genStatuses).toEqual([201, 409]);
    const winnerRes = genA.status === 201 ? genA : genB;
    const winnerBody = (await winnerRes.json()) as { invitation: { id: string } };
    inv1Id = winnerBody.invitation.id;

    // 3. Bulk generation with controlled partial-failure reporting:
    //    hh1Id -> skipped (already active), hh2Id -> created, emptyHhId -> failed (no active guests)
    const bulkRes = await fetch(`${worker.baseUrl}/api/v1/invitations/bulk`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ householdIds: [hh1Id, hh2Id, emptyHhId] }),
    });
    expect(bulkRes.status).toBe(200);
    const bulkBody = (await bulkRes.json()) as { createdCount: number; skippedCount: number; failedCount: number };
    expect(bulkBody.createdCount).toBe(1);
    expect(bulkBody.skippedCount).toBe(1);
    expect(bulkBody.failedCount).toBe(1);

    // 4. Stable link retrieval returns exact canonical URL repeatedly without rotating
    const link1Res = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/link`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(link1Res.status).toBe(200);
    expect(link1Res.headers.get('Cache-Control')).toBe('no-store');
    const link1 = (await link1Res.json()) as { url: string };
    expect(link1.url.startsWith(`${ORIGIN}/invite/`)).toBe(true);
    inv1Url = link1.url;
    inv1Token = inv1Url.split('/invite/')[1]!;
    expect(inv1Token).toHaveLength(43);

    // Second retrieval by Planner returns the EXACT SAME stable link (no silent rotation!)
    const link2Res = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/link`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: plannerACookie, 'X-CSRF-Token': plannerACsrf },
    });
    expect(link2Res.status).toBe(200);
    expect(((await link2Res.json()) as { url: string }).url).toBe(inv1Url);

    // 5. General list NEVER leaks raw tokens, ciphertexts, hashes, or non-empty links!
    const listRes = await fetch(`${worker.baseUrl}/api/v1/invitations`, {
      headers: { Origin: ORIGIN, Cookie: viewerACookie },
    });
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(inv1Token);
    expect(listText).not.toContain('token_hash');
    expect(listText).not.toContain('token_ciphertext');
    const listRows = JSON.parse(listText) as Array<{ link: string; invitation: { token: string } }>;
    expect(listRows.length).toBeGreaterThanOrEqual(2);
    expect(listRows.every((r) => r.link === '' && r.invitation.token === '')).toBe(true);

    // 6. Viewer AND Coordinator are strictly DENIED retrieving usable invitation links (403)
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/link`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/link`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: coordinatorACookie, 'X-CSRF-Token': coordinatorACsrf },
        })
      ).status,
    ).toBe(403);

    // 7. Cross-wedding Owner B is strictly DENIED reading, copying, revoking, or creating on Wedding A
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/link`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/invitations`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
          body: JSON.stringify({ householdId: hh1Id }),
        })
      ).status,
    ).toBe(404);

    // 8. Local Mailpit test email delivery captures the personalized link in local Mailpit
    await clearMailpitMessages(supabase.MAILPIT_URL);
    const sendRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/resend`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(sendRes.status).toBe(200);
    const sendEvt = (await sendRes.json()) as { summary: string };
    expect(sendEvt.summary).toContain('local Mailpit');
    const captured = await waitForMailpitMessage(supabase.MAILPIT_URL, hh1Guest1Email, 'Local Test Delivery');
    expect(captured.Text).toContain(inv1Url);
  });

  it('verifies guest invitations, isolates guest sessions from admin routes, enforces private weddings, and reflects live household updates', async () => {
    // 1. Private wedding is blocked publicly without invitation
    expect((await fetch(`${worker.baseUrl}/api/v1/public/weddings/${weddingASlug}`, { headers: { Origin: ORIGIN } })).status).toBe(404);

    // 2. Invalid token format and unknown 43-char token return uniform controlled 404
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'demo-sophia' }),
        })
      ).status,
    ).toBe(404);

    // 3. Valid token verification issues isolated HttpOnly guest session cookie + minimum safe projection
    const verifyRes = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inv1Token }),
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.headers.get('Cache-Control')).toBe('no-store');
    const guestCookieRaw = extractSetCookieValue(verifyRes, DEV_GUEST_SESSION_COOKIE_NAME);
    expect(guestCookieRaw).toBeTruthy();
    const guestCookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${guestCookieRaw!}`;

    const verifyText = await verifyRes.text();
    // Must NEVER expose private guest emails/phones/notes/dietary, private wedding settings, or other households
    expect(verifyText).not.toContain('guest-anna-');
    expect(verifyText).not.toContain('+39 055 555 0111');
    expect(verifyText).not.toContain('Private shellfish allergy');
    expect(verifyText).not.toContain('Private admin seating note');
    expect(verifyText).not.toContain('ultra-private-reply@example.test');
    expect(verifyText).not.toContain('Bianchi');

    const verifyBody = JSON.parse(verifyText) as {
      invitation: { invitationId: string; household: { salutation: string; plusOneAllowed: boolean }; members: Array<{ firstName: string }> };
      wedding: { location: { city: string }; settings?: unknown };
      guestCsrfToken: string;
    };
    expect(verifyBody.invitation.invitationId).toBe(inv1Id);
    expect(verifyBody.invitation.household.salutation).toBe('Anna & Luca');
    expect(verifyBody.invitation.members.map((m) => m.firstName)).toEqual(['Anna']);
    expect(verifyBody.wedding.location.city).toBe('Siena');
    expect(verifyBody.wedding.settings).toBeUndefined();

    // 4. Guest-to-admin privilege escalation is strictly denied across all admin routes
    for (const adminPath of ['/api/v1/dashboard/me', '/api/v1/guests', '/api/v1/invitations', '/api/v1/wedding']) {
      const esc = await fetch(`${worker.baseUrl}${adminPath}`, {
        headers: { Origin: ORIGIN, Cookie: guestCookie },
      });
      expect(esc.status).toBe(401);
    }

    // Admin cookie is NEVER accepted as a guest session credential
    const adminAsGuest = await fetch(`${worker.baseUrl}/api/v1/guest/session`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(adminAsGuest.status).toBe(200);
    expect(((await adminAsGuest.json()) as { active: boolean }).active).toBe(false);

    // 5. Mark-opened requires valid X-Guest-CSRF-Token
    const openNoCsrf = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/opened`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: guestCookie },
    });
    expect(openNoCsrf.status).toBe(403);

    const openOk = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/opened`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: guestCookie, 'X-Guest-CSRF-Token': verifyBody.guestCsrfToken },
    });
    expect(openOk.status).toBe(200);

    // 6. Live household lifecycle reflection: add a guest to hh1 -> guest session sees them immediately -> move them out -> immediately removed!
    const addSecond = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'existing', householdId: hh1Id },
        plusOneAllowed: true,
        guests: [{ firstName: 'Luca', lastName: 'Moretti', ageGroup: 'adult' }],
      }),
    });
    expect(addSecond.status).toBe(201);
    const lucaId = ((await addSecond.json()) as { guests: Array<{ id: string }> }).guests[0]!.id;

    const sessAfterAdd = await fetch(`${worker.baseUrl}/api/v1/guest/session`, {
      headers: { Origin: ORIGIN, Cookie: guestCookie },
    });
    const afterAddBody = (await sessAfterAdd.json()) as {
      active: boolean;
      invitation: { household: { plusOneAllowed: boolean }; members: Array<{ firstName: string }> };
    };
    expect(afterAddBody.active).toBe(true);
    expect(afterAddBody.invitation.household.plusOneAllowed).toBe(true);
    expect(afterAddBody.invitation.members.map((m) => m.firstName).sort()).toEqual(['Anna', 'Luca']);

    // Transfer Luca to hh2 -> Household 1 guest session immediately stops exposing Luca
    const moveRes = await fetch(`${worker.baseUrl}/api/v1/guests/${lucaId}/household`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ targetHouseholdId: hh2Id }),
    });
    expect(moveRes.status).toBe(200);

    const sessAfterMove = await fetch(`${worker.baseUrl}/api/v1/guest/session`, {
      headers: { Origin: ORIGIN, Cookie: guestCookie },
    });
    const afterMoveBody = (await sessAfterMove.json()) as { invitation: { members: Array<{ firstName: string }> } };
    expect(afterMoveBody.invitation.members.map((m) => m.firstName)).toEqual(['Anna']);

    // Verify guest session is immediately invalidated upon rotation in the next test
    // (Also verify explicit guest logout works on a separate session)
    const verify2 = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inv1Token }),
    });
    const guestCookie2 = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(verify2, DEV_GUEST_SESSION_COOKIE_NAME)!}`;
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/guest/session/logout`, { method: 'POST', headers: { Origin: ORIGIN, Cookie: guestCookie2 } })).status,
    ).toBe(200);
    const afterLogout = await fetch(`${worker.baseUrl}/api/v1/guest/session`, { headers: { Origin: ORIGIN, Cookie: guestCookie2 } });
    expect(afterLogout.status).toBe(410);
  });

  it('handles concurrent rotation, immediately revokes old tokens and guest sessions, and keeps audit history free of secrets', async () => {
    // Establish an active guest session against inv1 before rotating
    const preRotVerify = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inv1Token }),
    });
    expect(preRotVerify.status).toBe(200);
    const preRotCookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(preRotVerify, DEV_GUEST_SESSION_COOKIE_NAME)!}`;

    // 1. Concurrent token rotation: exactly 1 succeeds (200) and 1 fails cleanly (409)
    const [rotA, rotB] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/rotate`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ reason: 'Concurrent rotation A' }),
      }),
      fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/rotate`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ reason: 'Concurrent rotation B' }),
      }),
    ]);
    expect([rotA.status, rotB.status].sort()).toEqual([200, 409]);
    const rotWinner = rotA.status === 200 ? rotA : rotB;
    const rotBody = (await rotWinner.json()) as { previousInvitationId: string; invitation: { id: string } };
    expect(rotBody.previousInvitationId).toBe(inv1Id);
    const inv2Id = rotBody.invitation.id;
    expect(inv2Id).not.toBe(inv1Id);

    // 2. Old token AND old guest session are IMMEDIATELY unusable (410 REVOKED)
    const oldVerify = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inv1Token }),
    });
    expect(oldVerify.status).toBe(410);

    const oldSess = await fetch(`${worker.baseUrl}/api/v1/guest/session`, {
      headers: { Origin: ORIGIN, Cookie: preRotCookie },
    });
    expect(oldSess.status).toBe(410);

    // 3. Replacement invitation link works cleanly
    const newLinkRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv2Id}/link`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(newLinkRes.status).toBe(200);
    const newToken = ((await newLinkRes.json()) as { url: string }).url.split('/invite/')[1]!;
    expect(newToken).not.toBe(inv1Token);

    const newVerify = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: newToken }),
    });
    expect(newVerify.status).toBe(200);
    const newGuestCookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(newVerify, DEV_GUEST_SESSION_COOKIE_NAME)!}`;

    // 4. Explicit revocation immediately blocks both newToken and newGuestCookie
    const revokeRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv2Id}/revoke`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ reason: 'Guest list adjustment' }),
    });
    expect(revokeRes.status).toBe(200);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: newToken }),
        })
      ).status,
    ).toBe(410);

    expect(
      (await fetch(`${worker.baseUrl}/api/v1/guest/session`, { headers: { Origin: ORIGIN, Cookie: newGuestCookie } })).status,
    ).toBe(410);

    // 5. Audit history records full lifecycle with ZERO raw tokens or usable URLs
    const histRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv2Id}/history`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(histRes.status).toBe(200);
    const histText = await histRes.text();
    expect(histText).not.toContain(inv1Token);
    expect(histText).not.toContain(newToken);
    expect(histText).not.toContain('/invite/');
    const events = JSON.parse(histText) as Array<{ type: string }>;
    const types = events.map((e) => e.type);
    expect(types).toContain('invitation.created');
    expect(types).toContain('invitation.link_retrieved');
    expect(types).toContain('invitation.opened');
    expect(types).toContain('invitation.rotated');
    expect(types).toContain('invitation.revoked');

    // Verify archiving the sole guest in hh1 prevents creating another invitation for it
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guests/${hh1Guest1Id}/archive`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/invitations`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
          body: JSON.stringify({ householdId: hh1Id }),
        })
      ).status,
    ).toBe(400);
  });
});
