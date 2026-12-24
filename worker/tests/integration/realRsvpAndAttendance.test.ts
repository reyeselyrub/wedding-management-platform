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
 * Real End-to-End Phase 5 RSVP, Transactional Persistence, Concurrency,
 * Idempotency, Deadline Enforcement & Attendance Tracking Integration Suite.
 *
 * Executes live HTTP requests through real Cloudflare `workerd` + real
 * PostgreSQL (`guest_access_manager` + authenticated AAL2 RLS) + real Mailpit.
 */
describe('Real Phase 5 RSVP System, Transactional Persistence, Concurrency & Attendance (workerd + Supabase)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  const cleanupWeddingIds: string[] = [];
  const cleanupUserIds: string[] = [];

  let weddingAId = '';
  let weddingBId = '';
  let ownerACookie = '';
  let ownerACsrf = '';
  let viewerACookie = '';
  let viewerACsrf = '';
  let ownerBCookie = '';
  let ownerBCsrf = '';
  let aal1Cookie = '';
  let aal1Csrf = '';

  let ceremonyAId = '';
  let receptionAId = '';
  let adultMealAId = '';
  let kidsMealAId = '';
  let inactiveMealAId = '';
  let mealBId = '';

  let hh1Id = '';
  let hh1AdultId = '';
  let hh1ChildId = '';
  let hh1Email = '';
  let inv1Id = '';
  let inv1Token = '';
  let guest1Cookie = '';
  let guest1Csrf = '';

  let hh2Id = '';
  let hh2AdultId = '';
  let inv2Id = '';
  let inv2Token = '';
  let guest2Cookie = '';
  let guest2Csrf = '';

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
      body: JSON.stringify({ friendlyName: 'Phase 5 Authenticator' }),
    });
    expect(enrollRes.status).toBe(200);
    const enrollBody = (await enrollRes.json()) as { factorId: string; secret: string };

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: rawAal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ factorId: enrollBody.factorId }),
    });
    expect(chalRes.status).toBe(200);
    const chalBody = (await chalRes.json()) as { challengeId: string };

    const code = generateTotpCode(enrollBody.secret);
    const verRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: rawAal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ factorId: enrollBody.factorId, challengeId: chalBody.challengeId, code }),
    });
    expect(verRes.status).toBe(200);
    const verBody = (await verRes.json()) as { csrfToken: string };
    const aal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verRes, DEV_SESSION_COOKIE_NAME)!}`;
    return { userId: actBody.user.id, aal2Cookie, csrfToken: verBody.csrfToken };
  }

  async function loginAs(email: string, password: string): Promise<{ cookie: string; csrf: string }> {
    const pre = await getPreLoginCsrf();
    const res = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre.cookieHeader, 'X-CSRF-Token': pre.csrfToken },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { csrfToken: string };
    return {
      cookie: `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(res, DEV_SESSION_COOKIE_NAME)!}`,
      csrf: body.csrfToken,
    };
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const bffJwt = signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET);
    const guestJwt = signLocalRoleJwt('guest_access_manager', supabase.JWT_SECRET);
    const sessionKey = randomBytes(32).toString('base64');
    const invitationKey = randomBytes(32).toString('base64');

    worker = await startLocalWorker(8799, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: supabase.SERVICE_ROLE_KEY,
      BFF_SESSION_DB_KEY: bffJwt,
      GUEST_ACCESS_DB_KEY: guestJwt,
      SESSION_ENCRYPTION_KEYS: `1:${sessionKey}`,
      SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      INVITATION_ENCRYPTION_KEYS: `1:${invitationKey}`,
      INVITATION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
      TRUSTED_ORIGINS: ORIGIN,
      PUBLIC_APP_ORIGIN: ORIGIN,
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

    // Provision Wedding A & Wedding B
    const ownerAEmail = `p5-ownera-${suffix}@example.test`;
    const provA = await provisionWeddingOwner(
      {
        supabaseUrl: supabase.API_URL,
        serviceRoleKey: supabase.SERVICE_ROLE_KEY,
      },
      {
        slug: `p5-weda-${suffix}`,
        partnerOneFirstName: 'Elena',
        partnerOneLastName: 'Conti',
        partnerTwoFirstName: 'Marco',
        partnerTwoLastName: 'Rinaldi',
        city: 'Florence',
        region: 'Tuscany',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-06-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-06-15T23:59:00+02:00',
        ownerEmail: ownerAEmail,
        ownerName: 'Elena Conti',
        siteOrigin: ORIGIN,
        idempotencyKey: `p5-a-${suffix}`,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);

    const mailOwnerA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const inviteTokenA = extractQueryParamFromEmail(mailOwnerA, 'invite')!;
    const tokenHashA = extractQueryParamFromEmail(mailOwnerA, 'token_hash')!;
    const ownerAPass = `OwnerA!P5${suffix}`;
    const ownerA = await activateAndEnrollMfa(inviteTokenA, tokenHashA, 'Elena Conti', ownerAPass);
    ownerACookie = ownerA.aal2Cookie;
    ownerACsrf = ownerA.csrfToken;
    cleanupUserIds.push(ownerA.userId);

    // Keep an AAL1 session for negative MFA checks
    const aal1Login = await loginAs(ownerAEmail, ownerAPass);
    aal1Cookie = aal1Login.cookie;
    aal1Csrf = aal1Login.csrf;

    // Invite Viewer A
    const viewerEmail = `p5-viewer-${suffix}@example.test`;
    const vInvRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ email: viewerEmail, name: 'Viewer A', role: 'viewer' }),
    });
    expect(vInvRes.status).toBe(201);
    const mailViewer = await waitForMailpitMessage(supabase.MAILPIT_URL, viewerEmail, 'invited');
    const vToken = extractQueryParamFromEmail(mailViewer, 'invite')!;
    const vHash = extractQueryParamFromEmail(mailViewer, 'token_hash')!;
    const viewerA = await activateAndEnrollMfa(vToken, vHash, 'Viewer A', `ViewerA!P5${suffix}`);
    viewerACookie = viewerA.aal2Cookie;
    viewerACsrf = viewerA.csrfToken;
    cleanupUserIds.push(viewerA.userId);

    // Provision Wedding B (cross-tenant isolation checks)
    const ownerBEmail = `p5-ownerb-${suffix}@example.test`;
    const provB = await provisionWeddingOwner(
      {
        supabaseUrl: supabase.API_URL,
        serviceRoleKey: supabase.SERVICE_ROLE_KEY,
      },
      {
        slug: `p5-wedb-${suffix}`,
        partnerOneFirstName: 'Lucas',
        partnerOneLastName: 'Moretti',
        partnerTwoFirstName: 'Sofia',
        partnerTwoLastName: 'Bianchi',
        city: 'Milan',
        region: 'Lombardy',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-06-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-06-15T23:59:00+02:00',
        ownerEmail: ownerBEmail,
        ownerName: 'Lucas Moretti',
        siteOrigin: ORIGIN,
        idempotencyKey: `p5-b-${suffix}`,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);

    const mailOwnerB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const inviteTokenB = extractQueryParamFromEmail(mailOwnerB, 'invite')!;
    const tokenHashB = extractQueryParamFromEmail(mailOwnerB, 'token_hash')!;
    const ownerB = await activateAndEnrollMfa(inviteTokenB, tokenHashB, 'Lucas Moretti', `OwnerB!P5${suffix}`);
    ownerBCookie = ownerB.aal2Cookie;
    ownerBCsrf = ownerB.csrfToken;
    cleanupUserIds.push(ownerB.userId);

    // Seed events & meal options on Wedding A (and 1 meal option on Wedding B for cross-tenant testing)
    const futureCeremony = new Date(Date.now() + 90 * 86_400_000).toISOString();
    const futureCeremonyEnd = new Date(Date.now() + 90 * 86_400_000 + 3_600_000).toISOString();
    const futureReception = new Date(Date.now() + 90 * 86_400_000 + 5_400_000).toISOString();
    const futureReceptionEnd = new Date(Date.now() + 90 * 86_400_000 + 21_600_000).toISOString();

    const { data: evRows } = await adminClient
      .from('events')
      .select('id, kind')
      .eq('wedding_id', weddingAId);
    if (!evRows || evRows.length === 0) {
      const { data: insertedEvs, error: evErr } = await adminClient
        .from('events')
        .insert([
          { wedding_id: weddingAId, kind: 'ceremony', title: 'Ceremony', description: 'Vows', venue_ref: 'v1', starts_at: futureCeremony, ends_at: futureCeremonyEnd, sort_order: 1 },
          { wedding_id: weddingAId, kind: 'reception', title: 'Reception', description: 'Dinner', venue_ref: 'v1', starts_at: futureReception, ends_at: futureReceptionEnd, sort_order: 2 },
        ])
        .select('id, kind');
      expect(evErr).toBeNull();
      ceremonyAId = insertedEvs.find((e: { kind: string }) => e.kind === 'ceremony').id;
      receptionAId = insertedEvs.find((e: { kind: string }) => e.kind === 'reception').id;
    } else {
      ceremonyAId = evRows.find((e: { kind: string }) => e.kind === 'ceremony')?.id ?? evRows[0].id;
      receptionAId = evRows.find((e: { kind: string }) => e.kind === 'reception')?.id ?? evRows[0].id;
    }

    const { data: mealsA, error: mealsAErr } = await adminClient
      .from('meal_options')
      .insert([
        { wedding_id: weddingAId, label: 'Tuscan Sea Bass', description: 'Grilled herbs', category: 'fish', children_only: false, active: true, sort_order: 1 },
        { wedding_id: weddingAId, label: 'Junior Pasta', description: 'Fresh butter pasta', category: 'kids', children_only: true, active: true, sort_order: 2 },
        { wedding_id: weddingAId, label: 'Retired Duck', description: 'Inactive', category: 'other', children_only: false, active: false, sort_order: 3 },
      ])
      .select('id, label');
    expect(mealsAErr).toBeNull();
    adultMealAId = mealsA.find((m: { label: string }) => m.label === 'Tuscan Sea Bass').id;
    kidsMealAId = mealsA.find((m: { label: string }) => m.label === 'Junior Pasta').id;
    inactiveMealAId = mealsA.find((m: { label: string }) => m.label === 'Retired Duck').id;

    const { data: mealsB } = await adminClient
      .from('meal_options')
      .insert([{ wedding_id: weddingBId, label: 'Milan Risotto', description: 'Saffron', category: 'vegetarian', children_only: false, active: true, sort_order: 1 }])
      .select('id');
    mealBId = mealsB[0].id;

    // Create Household 1 (adult + child, plusOneAllowed: true) via real API
    hh1Email = `p5-clara-${suffix}@example.test`;
    const hh1Res = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Rinaldi Family', salutation: 'Clara & Leo', tags: ['family'] },
        plusOneAllowed: true,
        guests: [
          { firstName: 'Clara', lastName: 'Rinaldi', email: hh1Email, ageGroup: 'adult', rsvpStatus: 'pending' },
          { firstName: 'Leo', lastName: 'Rinaldi', ageGroup: 'child', rsvpStatus: 'pending' },
        ],
      }),
    });
    expect(hh1Res.status).toBe(201);
    const hh1Body = (await hh1Res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh1Id = hh1Body.household.id;
    hh1AdultId = hh1Body.guests[0]!.id;
    hh1ChildId = hh1Body.guests[1]!.id;

    // Create Household 2 (single adult, plusOneAllowed: false, restricted to Ceremony only!)
    const hh2Res = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Bellini Solo', salutation: 'Nora Bellini', tags: ['friends'] },
        plusOneAllowed: false,
        guests: [
          { firstName: 'Nora', lastName: 'Bellini', email: `p5-nora-${suffix}@example.test`, ageGroup: 'adult', rsvpStatus: 'pending' },
        ],
      }),
    });
    expect(hh2Res.status).toBe(201);
    const hh2Body = (await hh2Res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh2Id = hh2Body.household.id;
    hh2AdultId = hh2Body.guests[0]!.id;

    // Explicitly scope Household 2 strictly to Ceremony (NOT Reception)
    await adminClient
      .from('event_invitations')
      .insert([{ wedding_id: weddingAId, household_id: hh2Id, event_id: ceremonyAId }]);

    // Generate & retrieve invitations for Household 1 and Household 2
    const inv1Create = await fetch(`${worker.baseUrl}/api/v1/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ householdId: hh1Id }),
    });
    expect(inv1Create.status).toBe(201);
    inv1Id = ((await inv1Create.json()) as { invitation: { id: string } }).invitation.id;
    const inv1Link = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/link`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    inv1Token = ((await inv1Link.json()) as { url: string }).url.split('/invite/')[1]!;

    const inv2Create = await fetch(`${worker.baseUrl}/api/v1/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ householdId: hh2Id }),
    });
    expect(inv2Create.status).toBe(201);
    inv2Id = ((await inv2Create.json()) as { invitation: { id: string } }).invitation.id;
    const inv2Link = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv2Id}/link`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    inv2Token = ((await inv2Link.json()) as { url: string }).url.split('/invite/')[1]!;

    // Verify both guest invitations to establish isolated HttpOnly guest sessions
    const ver1 = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inv1Token }),
    });
    expect(ver1.status).toBe(200);
    guest1Cookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(ver1, DEV_GUEST_SESSION_COOKIE_NAME)!}`;
    guest1Csrf = ((await ver1.json()) as { guestCsrfToken: string }).guestCsrfToken;

    const ver2 = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inv2Token }),
    });
    expect(ver2.status).toBe(200);
    guest2Cookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(ver2, DEV_GUEST_SESSION_COOKIE_NAME)!}`;
    guest2Csrf = ((await ver2.json()) as { guestCsrfToken: string }).guestCsrfToken;
  }, 120_000);

  afterAll(async () => {
    if (worker) await worker.stop();
    if (adminClient) {
      for (const wid of cleanupWeddingIds) {
        await adminClient.from('meal_selections').delete().eq('wedding_id', wid);
        await adminClient.from('rsvps').delete().eq('wedding_id', wid);
        await adminClient.from('song_requests').delete().eq('wedding_id', wid);
        await adminClient.from('guest_messages').delete().eq('wedding_id', wid);
        await adminClient.from('invitations').delete().eq('wedding_id', wid);
        await adminClient.from('event_invitations').delete().eq('wedding_id', wid);
        await adminClient.from('guests').delete().eq('wedding_id', wid);
        await adminClient.from('households').delete().eq('wedding_id', wid);
        await adminClient.from('meal_options').delete().eq('wedding_id', wid);
        await adminClient.from('events').delete().eq('wedding_id', wid);
        await adminClient.from('website_content').delete().eq('wedding_id', wid);
        await adminClient.from('wedding_settings').delete().eq('wedding_id', wid);
        await adminClient.from('wedding_members').delete().eq('wedding_id', wid);
        await adminClient.from('weddings').delete().eq('id', wid);
      }
      for (const uid of cleanupUserIds) {
        await adminClient.auth.admin.deleteUser(uid);
      }
    }
  });

  it('1. Guest RSVP retrieval, transactional submission (mixed + plus-one + meal + dietary + song + message), Mailpit deduplication, idempotent replay & dashboard stats', async () => {
    // Initial GET /guest/rsvp returns rsvp: null + Cache-Control: no-store
    const initRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      headers: { Origin: ORIGIN, Cookie: guest1Cookie },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get('cache-control')).toContain('no-store');
    const initBody = (await initRes.json()) as {
      invitation: { rsvp: null; rsvpOpen: boolean; canEdit: boolean; members: unknown[] };
    };
    expect(initBody.invitation.rsvp).toBeNull();
    expect(initBody.invitation.rsvpOpen).toBe(true);
    expect(initBody.invitation.canEdit).toBe(true);
    expect(initBody.invitation.members).toHaveLength(2);

    await clearMailpitMessages(supabase.MAILPIT_URL);
    const idemKey = `rsvp-p5-init-${randomBytes(6).toString('hex')}`;
    const payload = {
      responses: [
        { guestId: hh1AdultId, attending: true, mealOptionId: adultMealAId, dietaryRestrictions: 'Coeliac secret note' },
        { guestId: hh1ChildId, attending: false },
      ],
      plusOne: { fullName: 'Matteo Conti', mealOptionId: adultMealAId, dietaryRestrictions: 'Peanut allergy secret' },
      song: { title: 'Volare', artist: 'Domenico Modugno' },
      message: 'Private couple note: so happy for you!',
      confirmed: true,
      expectedRevision: 0,
    };

    const subRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(payload),
    });
    expect(subRes.status).toBe(200);
    expect(subRes.headers.get('cache-control')).toContain('no-store');
    const subBody = (await subRes.json()) as {
      revision: number;
      idempotentReplay: boolean;
      isEdit: boolean;
      plusOne: { guestId: string; fullName: string };
      responses: Array<{ guestId: string; attending: boolean }>;
      song: { title: string; artist: string };
      message: string;
    };
    expect(subBody.revision).toBe(1);
    expect(subBody.idempotentReplay).toBe(false);
    expect(subBody.isEdit).toBe(false);
    expect(subBody.plusOne.fullName).toBe('Matteo Conti');
    expect(subBody.song.title).toBe('Volare');
    expect(subBody.message).toBe('Private couple note: so happy for you!');

    // Verify local Mailpit captured confirmation email
    const confMail = await waitForMailpitMessage(supabase.MAILPIT_URL, hh1Email);
    expect(confMail.Subject).toContain('[Local Test] RSVP received');

    // Replay EXACT same Idempotency-Key + payload (simulating network timeout retry even with original expectedRevision=0)
    const replayRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(payload),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { revision: number; idempotentReplay: boolean };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.revision).toBe(1);

    // Reusing the SAME Idempotency-Key with a DIFFERENT payload -> 409 CONFLICT
    const mismatchRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({ ...payload, message: 'Tampered payload' }),
    });
    expect(mismatchRes.status).toBe(409);

    // Reload GET /guest/rsvp -> prepopulated persisted state
    const reloadRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      headers: { Origin: ORIGIN, Cookie: guest1Cookie },
    });
    expect(reloadRes.status).toBe(200);
    const reloadBody = (await reloadRes.json()) as {
      invitation: { rsvp: { revision: number; plusOne: { fullName: string }; message: string } };
    };
    expect(reloadBody.invitation.rsvp.revision).toBe(1);
    expect(reloadBody.invitation.rsvp.plusOne.fullName).toBe('Matteo Conti');
    expect(reloadBody.invitation.rsvp.message).toBe('Private couple note: so happy for you!');

    // Verify Mailpit received ONLY 1 confirmation email (no duplicate on replay)
    const mpRes = await fetch(`${supabase.MAILPIT_URL}/api/v1/messages`);
    const mpJson = (await mpRes.json()) as { messages: Array<{ To: Array<{ Address: string }> }> };
    const sentToClara = mpJson.messages.filter((m) => m.To.some((t) => t.Address === hh1Email));
    expect(sentToClara).toHaveLength(1);

    // Verify real dashboard overview, invitations, rsvps & non-sensitive audit history
    const [ovRes, rsvpsRes, invsRes, histRes] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/dashboard/overview`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } }),
      fetch(`${worker.baseUrl}/api/v1/rsvps`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } }),
      fetch(`${worker.baseUrl}/api/v1/invitations`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } }),
      fetch(`${worker.baseUrl}/api/v1/households/${hh1Id}/history`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } }),
    ]);
    expect(ovRes.status).toBe(200);
    expect(rsvpsRes.status).toBe(200);
    expect(invsRes.status).toBe(200);
    expect(histRes.status).toBe(200);

    const overview = (await ovRes.json()) as {
      stats: {
        invited: number;
        attending: number;
        declined: number;
        pending: number;
        plusOnes: number;
        mealsSelected: number;
        dietaryRestrictions: number;
        householdsInvited: number;
        householdsResponded: number;
        confirmedHouseholds: number;
      };
      recentResponses: Array<{ householdId: string; attending: number; declined: number }>;
    };
    expect(overview.stats.invited).toBe(3); // Clara, Leo, Nora (not Matteo plus-one)
    expect(overview.stats.attending).toBe(2); // Clara + Matteo plus-one
    expect(overview.stats.declined).toBe(1); // Leo
    expect(overview.stats.pending).toBe(1); // Nora
    expect(overview.stats.plusOnes).toBe(1); // Matteo
    expect(overview.stats.mealsSelected).toBe(2);
    expect(overview.stats.dietaryRestrictions).toBe(2);
    expect(overview.stats.householdsInvited).toBe(2);
    expect(overview.stats.householdsResponded).toBe(1);
    expect(overview.stats.confirmedHouseholds).toBe(1);
    expect(overview.recentResponses[0]).toMatchObject({ householdId: hh1Id, attending: 2, declined: 1 });

    const invRows = (await invsRes.json()) as Array<{ invitation: { id: string; status: string }; rsvp: { revision: number } | null }>;
    const inv1Row = invRows.find((r) => r.invitation.id === inv1Id);
    expect(inv1Row?.invitation.status).toBe('rsvp_complete');
    expect(inv1Row?.rsvp?.revision).toBe(1);

    // Privacy check: audit history NEVER leaks dietary notes, private messages, or tokens
    const histText = await histRes.text();
    expect(histText).not.toContain('Coeliac');
    expect(histText).not.toContain('Peanut');
    expect(histText).not.toContain('Private couple note');
    expect(histText).not.toContain(inv1Token);
  }, 45_000);

  it('2. Guest authorization, CSRF, origin, plus-one, meal, event eligibility & rollback security checks', async () => {
    const validHh2Payload = {
      responses: [{ guestId: hh2AdultId, attending: true, mealOptionId: adultMealAId }],
      plusOne: null,
      song: null,
      message: '',
      confirmed: true,
    };

    // Missing guest session -> 401
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, { headers: { Origin: ORIGIN } })).status,
    ).toBe(401);

    // Missing guest CSRF -> 403
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie },
          body: JSON.stringify(validHh2Payload),
        })
      ).status,
    ).toBe(403);

    // Cross-session CSRF (guest 1 CSRF on guest 2 cookie) -> 403
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            Cookie: guest2Cookie,
            'X-Guest-CSRF-Token': guest1Csrf,
          },
          body: JSON.stringify(validHh2Payload),
        })
      ).status,
    ).toBe(403);

    // Untrusted origin -> 403
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: {
            Origin: 'https://evil.example.test',
            'Content-Type': 'application/json',
            Cookie: guest2Cookie,
            'X-Guest-CSRF-Token': guest2Csrf,
          },
          body: JSON.stringify(validHh2Payload),
        })
      ).status,
    ).toBe(403);

    // Guest session attempting administrative endpoints -> 401 (zero escalation)
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/rsvps`, { headers: { Origin: ORIGIN, Cookie: guest2Cookie } })).status,
    ).toBe(401);
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/dashboard/overview`, { headers: { Origin: ORIGIN, Cookie: guest2Cookie } })).status,
    ).toBe(401);

    // Unauthorized plus-one on Household 2 (plus_one_allowed = false) -> 403
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({
            ...validHh2Payload,
            plusOne: { fullName: 'Uninvited Guest', mealOptionId: adultMealAId },
          }),
        })
      ).status,
    ).toBe(403);

    // Children-only meal for adult guest -> 400
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({
            ...validHh2Payload,
            responses: [{ guestId: hh2AdultId, attending: true, mealOptionId: kidsMealAId }],
          }),
        })
      ).status,
    ).toBe(400);

    // Inactive meal option -> 400
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({
            ...validHh2Payload,
            responses: [{ guestId: hh2AdultId, attending: true, mealOptionId: inactiveMealAId }],
          }),
        })
      ).status,
    ).toBe(400);

    // Cross-wedding meal option (Wedding B meal) -> 400
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({
            ...validHh2Payload,
            responses: [{ guestId: hh2AdultId, attending: true, mealOptionId: mealBId }],
          }),
        })
      ).status,
    ).toBe(400);

    // Unauthorized event ID (Household 2 is restricted to Ceremony, NOT Reception) -> 403
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({ ...validHh2Payload, eventId: receptionAId }),
        })
      ).status,
    ).toBe(403);

    // Cross-household guest ID injection -> 403
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({
            ...validHh2Payload,
            responses: [{ guestId: hh1AdultId, attending: true, mealOptionId: adultMealAId }],
          }),
        })
      ).status,
    ).toBe(403);

    // Verify ZERO partial writes leaked into PostgreSQL for Household 2
    const hh2Check = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      headers: { Origin: ORIGIN, Cookie: guest2Cookie },
    });
    const hh2Data = (await hh2Check.json()) as { invitation: { rsvp: unknown } };
    expect(hh2Data.invitation.rsvp).toBeNull();
  }, 30_000);

  it('3. Concurrent two-device submission conflict (409), plus-one removal, and invitation revocation blocking guest mutations', async () => {
    // Two simultaneous devices submit edits against expectedRevision = 1
    const reqA = fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `concurrent-a-${randomBytes(4).toString('hex')}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: hh1AdultId, attending: true, mealOptionId: adultMealAId },
          { guestId: hh1ChildId, attending: true, mealOptionId: kidsMealAId },
        ],
        plusOne: { fullName: 'Matteo Conti', mealOptionId: adultMealAId },
        song: { title: 'Device A Song', artist: 'Band A' },
        message: 'From Device A',
        confirmed: true,
        expectedRevision: 1,
      }),
    });

    const reqB = fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `concurrent-b-${randomBytes(4).toString('hex')}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: hh1AdultId, attending: true, mealOptionId: adultMealAId },
          { guestId: hh1ChildId, attending: false },
        ],
        plusOne: null,
        song: { title: 'Device B Song', artist: 'Band B' },
        message: 'From Device B',
        confirmed: true,
        expectedRevision: 1,
      }),
    });

    const [resA, resB] = await Promise.all([reqA, reqB]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    // Now edit cleanly against revision 2: remove plus-one & decline all members
    const declineRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `decline-hh1-${randomBytes(4).toString('hex')}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: hh1AdultId, attending: false },
          { guestId: hh1ChildId, attending: false },
        ],
        plusOne: null,
        song: null,
        message: 'Plans changed, wishing you both joy!',
        confirmed: true,
        expectedRevision: 2,
      }),
    });
    expect(declineRes.status).toBe(200);
    const declineBody = (await declineRes.json()) as { revision: number; plusOne: null };
    expect(declineBody.revision).toBe(3);
    expect(declineBody.plusOne).toBeNull();

    // Verify overview reflects 0 attending and 0 active plus-ones
    const ovRes = await fetch(`${worker.baseUrl}/api/v1/dashboard/overview`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    const ov = (await ovRes.json()) as { stats: { attending: number; plusOnes: number; declined: number } };
    expect(ov.stats.attending).toBe(0);
    expect(ov.stats.plusOnes).toBe(0);
    expect(ov.stats.declined).toBe(2);

    // Owner revokes Household 1's invitation -> subsequent guest mutation is immediately rejected (410)
    const revRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/revoke`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ reason: 'Testing revocation during RSVP access' }),
    });
    expect(revRes.status).toBe(200);

    const postRevokeMut = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest1Cookie, 'X-Guest-CSRF-Token': guest1Csrf },
      body: JSON.stringify({
        responses: [
          { guestId: hh1AdultId, attending: true, mealOptionId: adultMealAId },
          { guestId: hh1ChildId, attending: false },
        ],
        plusOne: null,
        song: null,
        message: '',
        confirmed: true,
        expectedRevision: 3,
      }),
    });
    expect(postRevokeMut.status).toBe(410);

    // Existing RSVP remains visible to authorized administrators after invitation revocation
    const adminRsvps = (await (
      await fetch(`${worker.baseUrl}/api/v1/rsvps`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ householdId: string; revision: number }>;
    expect(adminRsvps.find((r) => r.householdId === hh1Id)?.revision).toBe(3);
  }, 30_000);

  it('4. Server-side deadline enforcement, authorized admin override (AAL2 + RBAC), viewer/AAL1/cross-tenant denial & stale admin revision conflict', async () => {
    // Move Wedding A RSVP deadlines into the past
    const pastIso = new Date(Date.now() - 3_600_000).toISOString();
    await adminClient
      .from('wedding_settings')
      .update({ rsvp_deadline: pastIso, rsvp_editable_until: pastIso })
      .eq('wedding_id', weddingAId);

    // Guest 2 can STILL read wedding details / guest RSVP state after RSVP deadline
    const readAfterDeadline = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      headers: { Origin: ORIGIN, Cookie: guest2Cookie },
    });
    expect(readAfterDeadline.status).toBe(200);
    const readBody = (await readAfterDeadline.json()) as { invitation: { rsvpOpen: boolean; canEdit: boolean } };
    expect(readBody.invitation.rsvpOpen).toBe(false);
    expect(readBody.invitation.canEdit).toBe(false);

    // Guest 2 submission is rejected with 422 DEADLINE_PASSED
    const lateSubmit = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
      body: JSON.stringify({
        responses: [{ guestId: hh2AdultId, attending: true, mealOptionId: adultMealAId }],
        plusOne: null,
        song: null,
        message: '',
        confirmed: true,
      }),
    });
    expect(lateSubmit.status).toBe(422);
    const lateJson = (await lateSubmit.json()) as { code: string };
    expect(lateJson.code).toBe('DEADLINE_PASSED');

    // Unauthenticated, AAL1, AAL2 Viewer, and Cross-Wedding Owner B are ALL denied admin override
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guests/${hh2AdultId}/response`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ rsvpStatus: 'attending', mealOptionId: adultMealAId }),
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guests/${hh2AdultId}/response`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
          body: JSON.stringify({ rsvpStatus: 'attending', mealOptionId: adultMealAId }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guests/${hh2AdultId}/response`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
          body: JSON.stringify({ rsvpStatus: 'attending', mealOptionId: adultMealAId }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guests/${hh2AdultId}/response`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
          body: JSON.stringify({ rsvpStatus: 'attending', mealOptionId: adultMealAId }),
        })
      ).status,
    ).toBe(404); // Not found in Owner B's wedding (RLS isolation)

    // Authorized AAL2 Owner A records phone RSVP past deadline (auditable deadline override)
    const overrideRes = await fetch(`${worker.baseUrl}/api/v1/guests/${hh2AdultId}/response`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        rsvpStatus: 'attending',
        mealOptionId: adultMealAId,
        dietaryRestrictions: 'Private allergy via phone',
        expectedRevision: 0,
      }),
    });
    expect(overrideRes.status).toBe(200);
    const updatedRow = (await overrideRes.json()) as { rsvpStatus: string; mealOptionId: string; dietary: string };
    expect(updatedRow.rsvpStatus).toBe('attending');
    expect(updatedRow.mealOptionId).toBe(adultMealAId);
    expect(updatedRow.dietary).toBe('Private allergy via phone');

    // Stale admin expectedRevision = 0 now fails with 409 CONFLICT
    const staleAdminRes = await fetch(`${worker.baseUrl}/api/v1/guests/${hh2AdultId}/response`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ rsvpStatus: 'declined', expectedRevision: 0 }),
    });
    expect(staleAdminRes.status).toBe(409);

    // Guest 2 sees the team-recorded update on GET /guest/rsvp (with source = 'team')
    const guest2After = (await (
      await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, { headers: { Origin: ORIGIN, Cookie: guest2Cookie } })
    ).json()) as { invitation: { rsvp: { source: string; revision: number; responses: Array<{ attending: boolean }> } } };
    expect(guest2After.invitation.rsvp.source).toBe('team');
    expect(guest2After.invitation.rsvp.revision).toBe(1);
    expect(guest2After.invitation.rsvp.responses[0]?.attending).toBe(true);

    // Audit history records `rsvp.deadline_override` without leaking dietary note
    const hh2HistText = await (
      await fetch(`${worker.baseUrl}/api/v1/households/${hh2Id}/history`, {
        headers: { Origin: ORIGIN, Cookie: ownerACookie },
      })
    ).text();
    expect(hh2HistText).toContain('rsvp.deadline_override');
    expect(hh2HistText).not.toContain('Private allergy via phone');
  }, 30_000);
});
