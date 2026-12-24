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
  const headers =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie') ?? ''];
  for (const h of headers) {
    if (h.startsWith(`${cookieName}=`)) {
      return h.slice(cookieName.length + 1).split(';')[0] ?? '';
    }
  }
  return null;
}

const ORIGIN = 'http://127.0.0.1:5173';

/**
 * Real End-to-End Phase 6B Interactive Seating Management, Capacity Enforcement,
 * Atomic Transfers, Attendance Sync, Table Catering Privacy & Concurrency Suite.
 *
 * Executes live HTTP requests through real Cloudflare `workerd` + real
 * PostgreSQL (authenticated AAL2 RLS + `guest_access_manager`).
 */
describe('Real Phase 6B Seating Management, Capacity, Transfers, Attendance Sync & Concurrency (workerd + Supabase)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  const cleanupWeddingIds: string[] = [];
  const cleanupUserIds: string[] = [];

  let weddingAId = '';
  let weddingBId = '';
  let ownerACookie = '';
  let ownerACsrf = '';
  let coordinatorACookie = '';
  let coordinatorACsrf = '';
  let viewerACookie = '';
  let viewerACsrf = '';
  let ownerBCookie = '';
  let ownerBCsrf = '';
  let aal1Cookie = '';
  let aal1Csrf = '';

  let fishMealId = '';
  let vegMealId = '';

  let hh1Id = '';
  let g1Id = '';
  let g2Id = '';
  let g1PlusOneId = '';
  let guest1Cookie = '';
  let guest1Csrf = '';

  let hh2Id = '';
  let g3Id = '';
  let g4PendingId = '';
  let guest2Cookie = '';
  let guest2Csrf = '';

  let table1Id = '';
  let table2Id = '';

  async function getPreLoginCsrf(): Promise<{ cookieHeader: string; csrfToken: string }> {
    const res = await fetch(`${worker.baseUrl}/api/v1/auth/csrf`, { headers: { Origin: ORIGIN } });
    const body = (await res.json()) as { csrfToken: string };
    const preCookie = extractSetCookieValue(res, DEV_PRE_CSRF_COOKIE_NAME);
    return { cookieHeader: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie!}`, csrfToken: body.csrfToken };
  }

  async function activateAndElevateUser(opts: {
    inviteToken: string;
    tokenHash: string;
    fullName: string;
    password: string;
  }): Promise<{ cookieHeader: string; csrfToken: string; userId: string }> {
    const pre = await getPreLoginCsrf();
    const actRes = await fetch(`${worker.baseUrl}/api/v1/auth/activate`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: pre.cookieHeader,
        'X-CSRF-Token': pre.csrfToken,
      },
      body: JSON.stringify({
        inviteToken: opts.inviteToken,
        tokenHash: opts.tokenHash,
        fullName: opts.fullName,
        password: opts.password,
        accept: true,
      }),
    });
    expect(actRes.status).toBe(200);
    const actBody = (await actRes.json()) as { csrfToken: string; user: { id: string } };
    const aal1Sid = extractSetCookieValue(actRes, DEV_SESSION_COOKIE_NAME)!;
    const aal1Hdr = `${DEV_SESSION_COOKIE_NAME}=${aal1Sid}`;

    const enrollRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/enroll`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: aal1Hdr,
        'X-CSRF-Token': actBody.csrfToken,
      },
      body: JSON.stringify({ friendlyName: 'Phase6B Test Authenticator' }),
    });
    expect(enrollRes.status).toBe(200);
    const enrollBody = (await enrollRes.json()) as { factorId: string; secret: string };

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: aal1Hdr,
        'X-CSRF-Token': actBody.csrfToken,
      },
      body: JSON.stringify({ factorId: enrollBody.factorId }),
    });
    expect(chalRes.status).toBe(200);
    const chalBody = (await chalRes.json()) as { challengeId: string };

    const totpCode = generateTotpCode(enrollBody.secret);
    const verRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: aal1Hdr,
        'X-CSRF-Token': actBody.csrfToken,
      },
      body: JSON.stringify({ factorId: enrollBody.factorId, challengeId: chalBody.challengeId, code: totpCode }),
    });
    expect(verRes.status).toBe(200);
    const verBody = (await verRes.json()) as { csrfToken: string };
    const aal2Sid = extractSetCookieValue(verRes, DEV_SESSION_COOKIE_NAME)!;

    return {
      cookieHeader: `${DEV_SESSION_COOKIE_NAME}=${aal2Sid}`,
      csrfToken: verBody.csrfToken,
      userId: actBody.user.id,
    };
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    worker = await startLocalWorker(8801, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: supabase.SERVICE_ROLE_KEY,
      BFF_SESSION_DB_KEY: signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET),
      GUEST_ACCESS_DB_KEY: signLocalRoleJwt('guest_access_manager', supabase.JWT_SECRET),
      SESSION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
      SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      INVITATION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
      INVITATION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
      TRUSTED_ORIGINS: ORIGIN,
      PUBLIC_APP_ORIGIN: ORIGIN,
      MAX_BODY_BYTES: '16384',
      INVITATION_DEFAULT_VALIDITY_DAYS: '180',
      GUEST_SESSION_TTL_SECONDS: '86400',
      SESSION_IDLE_TIMEOUT_SECONDS: '1800',
      SESSION_ABSOLUTE_LIFETIME_SECONDS: '43200',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '40',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });

    await clearMailpitMessages(supabase.MAILPIT_URL);

    const suffix = randomBytes(4).toString('hex');
    const ownerAEmail = `p6b.owner.a.${suffix}@example.test`;
    const coordAEmail = `p6b.coord.a.${suffix}@example.test`;
    const viewerAEmail = `p6b.viewer.a.${suffix}@example.test`;
    const ownerBEmail = `p6b.owner.b.${suffix}@example.test`;
    const password = `P6b-Seating!${suffix}`;

    const provA = await provisionWeddingOwner(
      {
        supabaseUrl: supabase.API_URL,
        serviceRoleKey: supabase.SERVICE_ROLE_KEY,
      },
      {
        slug: `p6b-wedding-a-${suffix}`,
        partnerOneFirstName: 'Elena',
        partnerOneLastName: 'Conti',
        partnerTwoFirstName: 'Marco',
        partnerTwoLastName: 'Rinaldi',
        city: 'Siena',
        region: 'Tuscany',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-06-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-06-15T23:59:00+02:00',
        ownerEmail: ownerAEmail,
        ownerName: 'Owner A Seating',
        siteOrigin: ORIGIN,
        idempotencyKey: `p6b-a-${suffix}`,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);

    const mailA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const ownerA = await activateAndElevateUser({
      inviteToken: extractQueryParamFromEmail(mailA, 'invite')!,
      tokenHash: extractQueryParamFromEmail(mailA, 'token_hash')!,
      fullName: 'Owner A Seating',
      password,
    });
    ownerACookie = ownerA.cookieHeader;
    ownerACsrf = ownerA.csrfToken;
    cleanupUserIds.push(ownerA.userId);

    // Log in again WITHOUT MFA to capture a live AAL1 session
    const preAal1 = await getPreLoginCsrf();
    const aal1Res = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: preAal1.cookieHeader,
        'X-CSRF-Token': preAal1.csrfToken,
      },
      body: JSON.stringify({ email: ownerAEmail, password }),
    });
    expect(aal1Res.status).toBe(200);
    const aal1Body = (await aal1Res.json()) as { csrfToken: string };
    aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(aal1Res, DEV_SESSION_COOKIE_NAME)!}`;
    aal1Csrf = aal1Body.csrfToken;

    // Invite Coordinator A & Viewer A
    const invCoordRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ email: coordAEmail, name: 'Coordinator A', role: 'coordinator' }),
    });
    expect(invCoordRes.status).toBe(201);
    const coordEmailMsg = await waitForMailpitMessage(supabase.MAILPIT_URL, coordAEmail, 'invited');
    const coordA = await activateAndElevateUser({
      inviteToken: extractQueryParamFromEmail(coordEmailMsg, 'invite')!,
      tokenHash: extractQueryParamFromEmail(coordEmailMsg, 'token_hash')!,
      fullName: 'Coordinator A',
      password,
    });
    coordinatorACookie = coordA.cookieHeader;
    coordinatorACsrf = coordA.csrfToken;
    cleanupUserIds.push(coordA.userId);

    const invViewerRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ email: viewerAEmail, name: 'Viewer A', role: 'viewer' }),
    });
    expect(invViewerRes.status).toBe(201);
    const viewerEmailMsg = await waitForMailpitMessage(supabase.MAILPIT_URL, viewerAEmail, 'invited');
    const viewerA = await activateAndElevateUser({
      inviteToken: extractQueryParamFromEmail(viewerEmailMsg, 'invite')!,
      tokenHash: extractQueryParamFromEmail(viewerEmailMsg, 'token_hash')!,
      fullName: 'Viewer A',
      password,
    });
    viewerACookie = viewerA.cookieHeader;
    viewerACsrf = viewerA.csrfToken;
    cleanupUserIds.push(viewerA.userId);

    // Provision independent Wedding B
    const provB = await provisionWeddingOwner(
      {
        supabaseUrl: supabase.API_URL,
        serviceRoleKey: supabase.SERVICE_ROLE_KEY,
      },
      {
        slug: `p6b-wedding-b-${suffix}`,
        partnerOneFirstName: 'Clara',
        partnerOneLastName: 'Rossi',
        partnerTwoFirstName: 'Matteo',
        partnerTwoLastName: 'Galli',
        city: 'Fiesole',
        region: 'Tuscany',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-06-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-06-15T23:59:00+02:00',
        ownerEmail: ownerBEmail,
        ownerName: 'Owner B Seating',
        siteOrigin: ORIGIN,
        idempotencyKey: `p6b-b-${suffix}`,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);

    const mailB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const ownerB = await activateAndElevateUser({
      inviteToken: extractQueryParamFromEmail(mailB, 'invite')!,
      tokenHash: extractQueryParamFromEmail(mailB, 'token_hash')!,
      fullName: 'Owner B Seating',
      password,
    });
    ownerBCookie = ownerB.cookieHeader;
    ownerBCsrf = ownerB.csrfToken;
    cleanupUserIds.push(ownerB.userId);

    // Ensure Wedding A has a reception event for RSVP & seating persistence
    const { data: evs } = await adminClient.from('events').select('id').eq('wedding_id', weddingAId);
    if (!evs || evs.length === 0) {
      await adminClient.from('events').insert([
        {
          wedding_id: weddingAId,
          kind: 'reception',
          title: 'Dinner & Dancing',
          description: 'Reception dinner',
          venue_ref: 'v1',
          starts_at: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          ends_at: new Date(Date.now() + 90 * 86_400_000 + 18_000_000).toISOString(),
          sort_order: 1,
        },
      ]);
    }

    // Create two menu options for Wedding A so table-level catering tests use real meal choices
    const m1Res = await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ label: 'Branzino', description: 'Roasted sea bass', category: 'fish', childrenOnly: false }),
    });
    expect(m1Res.status).toBe(201);
    fishMealId = ((await m1Res.json()) as { id: string }).id;

    const m2Res = await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ label: 'Risotto', description: 'Porcini risotto', category: 'vegetarian', childrenOnly: false }),
    });
    expect(m2Res.status).toBe(201);
    vegMealId = ((await m2Res.json()) as { id: string }).id;

    // Create Household 1 (2 adults + plus-one allowed) and Household 2 (2 adults)
    const hh1Res = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Conti Family', salutation: 'Dear Elena & Marco' },
        plusOneAllowed: true,
        guests: [
          { firstName: 'Elena', lastName: 'Conti', email: `elena.${suffix}@example.test`, ageGroup: 'adult', rsvpStatus: 'pending' },
          { firstName: 'Marco', lastName: 'Conti', ageGroup: 'adult', rsvpStatus: 'pending' },
        ],
      }),
    });
    expect(hh1Res.status).toBe(201);
    const hh1Body = (await hh1Res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh1Id = hh1Body.household.id;
    g1Id = hh1Body.guests[0]!.id;
    g2Id = hh1Body.guests[1]!.id;

    const hh2Res = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Moretti Duo', salutation: 'Dear Chiara & Luca' },
        plusOneAllowed: false,
        guests: [
          { firstName: 'Chiara', lastName: 'Moretti', email: `chiara.${suffix}@example.test`, ageGroup: 'adult', rsvpStatus: 'pending' },
          { firstName: 'Luca', lastName: 'Moretti', ageGroup: 'adult', rsvpStatus: 'pending' },
        ],
      }),
    });
    expect(hh2Res.status).toBe(201);
    const hh2Body = (await hh2Res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh2Id = hh2Body.household.id;
    g3Id = hh2Body.guests[0]!.id;
    g4PendingId = hh2Body.guests[1]!.id;

    // Issue invitations & verify guest sessions for both households
    const createGuestSession = async (householdId: string) => {
      const invRes = await fetch(`${worker.baseUrl}/api/v1/invitations`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: ownerACookie,
          'X-CSRF-Token': ownerACsrf,
        },
        body: JSON.stringify({ householdId }),
      });
      expect(invRes.status).toBe(201);
      const invBody = (await invRes.json()) as { invitation: { id: string } };

      const linkRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${invBody.invitation.id}/link`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      });
      expect(linkRes.status).toBe(200);
      const linkBody = (await linkRes.json()) as { url: string };
      const rawToken = linkBody.url.split('/invite/')[1]!;

      const verifyRes = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      });
      expect(verifyRes.status).toBe(200);
      const verifyBody = (await verifyRes.json()) as { guestCsrfToken: string };
      const gCookie = extractSetCookieValue(verifyRes, DEV_GUEST_SESSION_COOKIE_NAME)!;
      return { cookie: `${DEV_GUEST_SESSION_COOKIE_NAME}=${gCookie}`, csrf: verifyBody.guestCsrfToken };
    };

    const g1Sess = await createGuestSession(hh1Id);
    guest1Cookie = g1Sess.cookie;
    guest1Csrf = g1Sess.csrf;

    const g2Sess = await createGuestSession(hh2Id);
    guest2Cookie = g2Sess.cookie;
    guest2Csrf = g2Sess.csrf;

    // Submit real RSVP for Household 1: Elena + Marco + Plus-One ("Sofia Neri") attending with meals & dietary notes
    const rsvp1Res = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `p6b-rsvp1-${suffix}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: g1Id, attending: true, mealOptionId: fishMealId, dietaryRestrictions: 'Severe shellfish allergy' },
          { guestId: g2Id, attending: true, mealOptionId: vegMealId },
        ],
        plusOne: { fullName: 'Sofia Neri', mealOptionId: fishMealId, dietaryRestrictions: 'Gluten free' },
        song: null,
        message: '',
        confirmed: true,
        expectedRevision: 0,
      }),
    });
    expect(rsvp1Res.status).toBe(200);
    const guestsList = (await (
      await fetch(`${worker.baseUrl}/api/v1/guests`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ guest: { id: string; plusOneOf?: string } }>;
    g1PlusOneId = guestsList.find((r) => r.guest.plusOneOf)?.guest.id ?? '';
    expect(g1PlusOneId).toBeTruthy();

    // Submit real RSVP for Household 2: Chiara attending (no meal selected yet), Luca declined
    const rsvp2Res = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest2Cookie,
        'X-Guest-CSRF-Token': guest2Csrf,
        'Idempotency-Key': `p6b-rsvp2-${suffix}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: g3Id, attending: true, mealOptionId: vegMealId },
          { guestId: g4PendingId, attending: false },
        ],
        plusOne: null,
        song: null,
        message: '',
        confirmed: true,
        expectedRevision: 0,
      }),
    });
    expect(rsvp2Res.status).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    if (adminClient) {
      for (const wid of cleanupWeddingIds) {
        await adminClient.from('seating_assignments').delete().eq('wedding_id', wid);
        await adminClient.from('seating_tables').delete().eq('wedding_id', wid);
        await adminClient.from('meal_selections').delete().eq('wedding_id', wid);
        await adminClient.from('rsvps').delete().eq('wedding_id', wid);
        await adminClient.from('song_requests').delete().eq('wedding_id', wid);
        await adminClient.from('guest_messages').delete().eq('wedding_id', wid);
        await adminClient.from('meal_options').delete().eq('wedding_id', wid);
        await adminClient.from('invitations').delete().eq('wedding_id', wid);
        await adminClient.from('event_invitations').delete().eq('wedding_id', wid);
        await adminClient.from('events').delete().eq('wedding_id', wid);
        await adminClient.from('guests').delete().eq('wedding_id', wid);
        await adminClient.from('households').delete().eq('wedding_id', wid);
        await adminClient.from('team_invitations').delete().eq('wedding_id', wid);
        await adminClient.from('wedding_members').delete().eq('wedding_id', wid);
        await adminClient.from('website_content').delete().eq('wedding_id', wid);
        await adminClient.from('wedding_settings').delete().eq('wedding_id', wid);
        await adminClient.from('weddings').delete().eq('id', wid);
      }
      for (const uid of cleanupUserIds) {
        await adminClient.auth.admin.deleteUser(uid);
      }
    }
  });

  it('1. Enforces AAL2, RBAC, CSRF, validation, cross-tenant isolation & optimistic table updates', async () => {
    // Unauthenticated & AAL1 denied
    const unauthRes = await fetch(`${worker.baseUrl}/api/v1/seating/plan`, { headers: { Origin: ORIGIN } });
    expect(unauthRes.status).toBe(401);

    const aal1Res = await fetch(`${worker.baseUrl}/api/v1/seating/plan`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(aal1Res.status).toBe(403);

    // Guest session denied administrative seating access
    const guestAdminRes = await fetch(`${worker.baseUrl}/api/v1/seating/plan`, {
      headers: { Origin: ORIGIN, Cookie: guest1Cookie },
    });
    expect(guestAdminRes.status).toBe(401);

    // Invalid CSRF rejected on table creation
    const badCsrfRes = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': 'invalid-csrf-token',
      },
      body: JSON.stringify({ name: 'Bad CSRF Table', capacity: 8, shape: 'round' }),
    });
    expect(badCsrfRes.status).toBe(403);

    // Viewer denied write (403)
    const viewerCreateRes = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: viewerACookie,
        'X-CSRF-Token': viewerACsrf,
      },
      body: JSON.stringify({ name: 'Viewer Table', capacity: 8, shape: 'round' }),
    });
    expect(viewerCreateRes.status).toBe(403);

    // Malformed & oversized requests rejected
    const badCapRes = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ name: 'Too Big', capacity: 50, shape: 'round' }),
    });
    expect(badCapRes.status).toBe(400);

    const oversizedRes = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ name: 'A'.repeat(20_000), capacity: 8, shape: 'round' }),
    });
    expect(oversizedRes.status).toBe(413);

    // Coordinator (holds seating.manage) creates Table 1 (capacity 2)
    const createT1 = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: coordinatorACookie,
        'X-CSRF-Token': coordinatorACsrf,
      },
      body: JSON.stringify({ name: 'Table 1 · Lakeview', capacity: 2, shape: 'round', notes: 'Head table' }),
    });
    expect(createT1.status).toBe(201);
    const t1Body = (await createT1.json()) as { id: string; version: number; capacity: number };
    table1Id = t1Body.id;
    expect(t1Body.version).toBe(1);
    expect(t1Body.capacity).toBe(2);

    // Duplicate table name rejected with 409
    const dupRes = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ name: '  table 1 · lakeview ', capacity: 6, shape: 'long' }),
    });
    expect(dupRes.status).toBe(409);

    // Owner A creates Table 2 (capacity 4)
    const createT2 = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ name: 'Table 2 · Garden', capacity: 4, shape: 'long' }),
    });
    expect(createT2.status).toBe(201);
    table2Id = ((await createT2.json()) as { id: string }).id;

    // Cross-tenant Wedding B cannot view, edit, or delete Wedding A's tables
    const crossList = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      headers: { Origin: ORIGIN, Cookie: ownerBCookie },
    });
    expect(crossList.status).toBe(200);
    expect(((await crossList.json()) as unknown[]).length).toBe(0);

    const crossPatch = await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}`, {
      method: 'PATCH',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerBCookie,
        'X-CSRF-Token': ownerBCsrf,
      },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect(crossPatch.status).toBe(404);

    const crossCatering = await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}/catering`, {
      headers: { Origin: ORIGIN, Cookie: ownerBCookie },
    });
    expect(crossCatering.status).toBe(404);
  });

  it('2. Assigns guests & plus-ones, enforces capacity & rollback, supports atomic bulk household seating & table catering privacy', async () => {
    // Bulk assign Conti Family (Elena + Marco) atomically to Table 1 (capacity 2 -> full)
    const bulkRes = await fetch(`${worker.baseUrl}/api/v1/seats/bulk`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ tableId: table1Id, guestIds: [g1Id, g2Id] }),
    });
    expect(bulkRes.status).toBe(200);
    const bulkBody = (await bulkRes.json()) as { assignedCount: number; assignments: Array<{ guestId: string; tableId: string }> };
    expect(bulkBody.assignedCount).toBe(2);

    // Seat confirmed plus-one (Sofia Neri) at Table 2
    const plusSeatRes = await fetch(`${worker.baseUrl}/api/v1/seats/${g1PlusOneId}`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: coordinatorACookie,
        'X-CSRF-Token': coordinatorACsrf,
      },
      body: JSON.stringify({ tableId: table2Id }),
    });
    expect(plusSeatRes.status).toBe(200);

    // Declined guest (g4PendingId) cannot be seated (400 validation / check violation)
    const declinedSeatRes = await fetch(`${worker.baseUrl}/api/v1/seats/${g4PendingId}`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ tableId: table2Id }),
    });
    expect(declinedSeatRes.status).toBe(400);

    // Attempting to transfer Sofia (Table 2) into FULL Table 1 (2/2) fails with 409 AND preserves her seat at Table 2!
    const overCapTransfer = await fetch(`${worker.baseUrl}/api/v1/seats/${g1PlusOneId}`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ tableId: table1Id }),
    });
    expect(overCapTransfer.status).toBe(409);

    const seatsAfterFail = (await (
      await fetch(`${worker.baseUrl}/api/v1/seats`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ guestId: string; tableId: string }>;
    expect(seatsAfterFail.find((s) => s.guestId === g1PlusOneId)?.tableId).toBe(table2Id);

    // Reducing Table 1 capacity from 2 to 1 while 2 are seated is rejected with 409
    const shrinkRes = await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}`, {
      method: 'PATCH',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ capacity: 1 }),
    });
    expect(shrinkRes.status).toBe(409);

    // Table-level catering for Owner A includes meal counts & dietary details, zero email/contact PII
    const ownerCateringRes = await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}/catering`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(ownerCateringRes.status).toBe(200);
    const ownerCatering = (await ownerCateringRes.json()) as {
      occupiedSeats: number;
      byOption: Array<{ label: string; count: number }>;
      dietaryCount: number;
      dietaryRedacted: boolean;
      dietary: Array<{ guestName: string; restriction: string }>;
    };
    expect(ownerCatering.occupiedSeats).toBe(2);
    expect(ownerCatering.byOption.find((o) => o.label === 'Branzino')?.count).toBe(1);
    expect(ownerCatering.byOption.find((o) => o.label === 'Risotto')?.count).toBe(1);
    expect(ownerCatering.dietaryCount).toBe(1);
    expect(ownerCatering.dietaryRedacted).toBe(false);
    expect(ownerCatering.dietary[0]!.restriction).toBe('Severe shellfish allergy');
    expect(JSON.stringify(ownerCatering)).not.toContain('@example.test');

    // Viewer A receives table occupancy & meal counts + aggregate dietaryCount, but free-text allergy string is REDACTED
    const viewerCateringRes = await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}/catering`, {
      headers: { Origin: ORIGIN, Cookie: viewerACookie },
    });
    expect(viewerCateringRes.status).toBe(200);
    const viewerCateringText = await viewerCateringRes.text();
    const viewerCatering = JSON.parse(viewerCateringText) as {
      dietaryCount: number;
      dietaryRedacted: boolean;
      dietary: unknown[];
    };
    expect(viewerCatering.dietaryCount).toBe(1);
    expect(viewerCatering.dietaryRedacted).toBe(true);
    expect(viewerCatering.dietary).toEqual([]);
    expect(viewerCateringText).not.toContain('Severe shellfish allergy');

    // Admin updates Marco's meal from Risotto -> Branzino -> Table 1 catering reflects 2 Branzino immediately
    const mealOverride = await fetch(`${worker.baseUrl}/api/v1/guests/${g2Id}/response`, {
      method: 'PATCH',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ mealOptionId: fishMealId }),
    });
    expect(mealOverride.status).toBe(200);

    const updatedCatering = (await (
      await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}/catering`, {
        headers: { Origin: ORIGIN, Cookie: ownerACookie },
      })
    ).json()) as { byOption: Array<{ label: string; count: number }> };
    expect(updatedCatering.byOption.find((o) => o.label === 'Branzino')?.count).toBe(2);
    expect(updatedCatering.byOption.find((o) => o.label === 'Risotto')).toBeUndefined();
  });

  it('3. Synchronizes seating on RSVP decline, plus-one removal & table deletion while keeping audit history secret-free', async () => {
    // Move Marco from Table 1 -> Table 2 (valid atomic transfer)
    const moveRes = await fetch(`${worker.baseUrl}/api/v1/seats/${g2Id}`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ tableId: table2Id }),
    });
    expect(moveRes.status).toBe(200);

    // Seat Chiara (g3Id, no meal selected) at Table 2 as well
    const seatG3 = await fetch(`${worker.baseUrl}/api/v1/seats/${g3Id}`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ tableId: table2Id }),
    });
    expect(seatG3.status).toBe(200);

    // Admin changes Chiara (g3Id) to declined -> automatically unassigned from Table 2!
    const declineG3 = await fetch(`${worker.baseUrl}/api/v1/guests/${g3Id}/response`, {
      method: 'PATCH',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ rsvpStatus: 'declined' }),
    });
    expect(declineG3.status).toBe(200);

    // Household 1 guest removes plus-one (Sofia Neri) via real guest RSVP update -> automatically unassigned!
    const currentGuestRsvp = (await (
      await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
        headers: { Origin: ORIGIN, Cookie: guest1Cookie },
      })
    ).json()) as { invitation?: { rsvp?: { revision?: number } }; rsvp?: { revision?: number } };

    const removePlusOne = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `p6b-rm-plusone-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: g1Id, attending: true, mealOptionId: fishMealId, dietaryRestrictions: 'Severe shellfish allergy' },
          { guestId: g2Id, attending: true, mealOptionId: fishMealId },
        ],
        plusOne: null,
        song: null,
        message: '',
        confirmed: true,
        expectedRevision: currentGuestRsvp.invitation?.rsvp?.revision ?? currentGuestRsvp.rsvp?.revision ?? 2,
      }),
    });
    expect(removePlusOne.status).toBe(200);

    // Verify seating plan reflects: 2 confirmed attendees (Elena at T1, Marco at T2), 0 plus-ones, 0 unassigned
    const planAfterSync = (await (
      await fetch(`${worker.baseUrl}/api/v1/seating/plan`, {
        headers: { Origin: ORIGIN, Cookie: ownerACookie },
      })
    ).json()) as {
      statistics: { confirmedAttendees: number; seatedAttendees: number; unassignedAttendees: number; confirmedPlusOnes: number };
      assignments: Array<{ guestId: string; tableId: string }>;
    };
    expect(planAfterSync.statistics.confirmedAttendees).toBe(2);
    expect(planAfterSync.statistics.seatedAttendees).toBe(2);
    expect(planAfterSync.statistics.unassignedAttendees).toBe(0);
    expect(planAfterSync.statistics.confirmedPlusOnes).toBe(0);
    expect(planAfterSync.assignments.some((a) => a.guestId === g3Id)).toBe(false);
    expect(planAfterSync.assignments.some((a) => a.guestId === g1PlusOneId)).toBe(false);

    // Delete Table 2 -> returns Marco to unassigned without deleting Marco or his RSVP/meal
    const delT2 = await fetch(`${worker.baseUrl}/api/v1/tables/${table2Id}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(delT2.status).toBe(200);
    const delBody = (await delT2.json()) as { unassignedCount: number; unassignedGuestIds: string[] };
    expect(delBody.unassignedCount).toBe(1);
    expect(delBody.unassignedGuestIds).toEqual([g2Id]);

    const planAfterDel = (await (
      await fetch(`${worker.baseUrl}/api/v1/seating/plan`, {
        headers: { Origin: ORIGIN, Cookie: ownerACookie },
      })
    ).json()) as {
      tables: Array<{ id: string }>;
      statistics: { confirmedAttendees: number; seatedAttendees: number; unassignedAttendees: number };
    };
    expect(planAfterDel.tables.some((t) => t.id === table2Id)).toBe(false);
    expect(planAfterDel.statistics.confirmedAttendees).toBe(2);
    expect(planAfterDel.statistics.seatedAttendees).toBe(1);
    expect(planAfterDel.statistics.unassignedAttendees).toBe(1);

    // Audit history contains seating events and ZERO private allergy text
    const histRes = await fetch(`${worker.baseUrl}/api/v1/seating/history`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(histRes.status).toBe(200);
    const histText = await histRes.text();
    const hist = JSON.parse(histText) as Array<{ type: string }>;
    expect(hist.some((e) => e.type === 'seating.table_deleted')).toBe(true);
    expect(hist.some((e) => e.type === 'seating.auto_unassigned')).toBe(true);
    expect(histText).not.toContain('Severe shellfish allergy');
  });

  it('4. Handles real multi-request concurrency: final-seat race, simultaneous opposite-direction transfers & optimistic table version conflict', async () => {
    // Re-confirm Chiara (g3Id) as attending so we have 3 confirmed attendees: Elena (at T1), Marco (unassigned), Chiara (unassigned)
    const reAttend = await fetch(`${worker.baseUrl}/api/v1/guests/${g3Id}/response`, {
      method: 'PATCH',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ rsvpStatus: 'attending', mealOptionId: vegMealId }),
    });
    expect(reAttend.status).toBe(200);

    // Table 1 has capacity 2 and currently 1 occupied (Elena) -> EXACTLY 1 seat left!
    // Owner A tries to seat Marco while Coordinator A simultaneously tries to seat Chiara in that final seat.
    const [raceA, raceB] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/seats/${g2Id}`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: ownerACookie,
          'X-CSRF-Token': ownerACsrf,
        },
        body: JSON.stringify({ tableId: table1Id }),
      }),
      fetch(`${worker.baseUrl}/api/v1/seats/${g3Id}`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: coordinatorACookie,
          'X-CSRF-Token': coordinatorACsrf,
        },
        body: JSON.stringify({ tableId: table1Id }),
      }),
    ]);

    const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(raceStatuses).toEqual([200, 409]);

    // Verify Table 1 is strictly at 2/2 (NEVER overbooked!)
    const tablesAfterRace = (await (
      await fetch(`${worker.baseUrl}/api/v1/tables`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string; capacity: number; occupancy: number; version: number }>;
    const t1Now = tablesAfterRace.find((t) => t.id === table1Id)!;
    expect(t1Now.occupancy).toBe(2);
    expect(t1Now.capacity).toBe(2);

    // Create Table 3 (capacity 4) and test simultaneous opposite-direction transfers without deadlock
    const createT3 = await fetch(`${worker.baseUrl}/api/v1/tables`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ name: 'Table 3 · Courtyard', capacity: 4, shape: 'round' }),
    });
    expect(createT3.status).toBe(201);
    const table3Id = ((await createT3.json()) as { id: string }).id;

    // Seat whichever of Marco/Chiara lost the race at Table 3, and raise Table 1 capacity to 3 for clean swap
    const winnerId = raceA.status === 200 ? g2Id : g3Id;
    const loserId = raceA.status === 200 ? g3Id : g2Id;

    const raiseCap = await fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}`, {
      method: 'PATCH',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ capacity: 3, expectedVersion: t1Now.version }),
    });
    expect(raiseCap.status).toBe(200);
    const t1Raised = (await raiseCap.json()) as { version: number };

    const seatLoser = await fetch(`${worker.baseUrl}/api/v1/seats/${loserId}`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: ownerACookie,
        'X-CSRF-Token': ownerACsrf,
      },
      body: JSON.stringify({ tableId: table3Id }),
    });
    expect(seatLoser.status).toBe(200);

    // Simultaneous opposite-direction transfers: winner (T1->T3) and loser (T3->T1) — deterministic locking prevents deadlock!
    const [swap1, swap2] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/seats/${winnerId}`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: ownerACookie,
          'X-CSRF-Token': ownerACsrf,
        },
        body: JSON.stringify({ tableId: table3Id }),
      }),
      fetch(`${worker.baseUrl}/api/v1/seats/${loserId}`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: coordinatorACookie,
          'X-CSRF-Token': coordinatorACsrf,
        },
        body: JSON.stringify({ tableId: table1Id }),
      }),
    ]);
    expect(swap1.status).toBe(200);
    expect(swap2.status).toBe(200);

    // Simultaneous table configuration updates carrying the same expectedVersion -> exactly one 200 and one 409!
    const [upd1, upd2] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}`, {
        method: 'PATCH',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: ownerACookie,
          'X-CSRF-Token': ownerACsrf,
        },
        body: JSON.stringify({ name: 'Table 1 · Owner Edit', expectedVersion: t1Raised.version }),
      }),
      fetch(`${worker.baseUrl}/api/v1/tables/${table1Id}`, {
        method: 'PATCH',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: coordinatorACookie,
          'X-CSRF-Token': coordinatorACsrf,
        },
        body: JSON.stringify({ name: 'Table 1 · Coord Edit', expectedVersion: t1Raised.version }),
      }),
    ]);
    expect([upd1.status, upd2.status].sort((a, b) => a - b)).toEqual([200, 409]);
  });
});
