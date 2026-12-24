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
 * Real End-to-End Phase 6C Song Request Management & Private Guest Messages
 * Integration & Concurrency Suite (real Cloudflare `workerd` + local Supabase).
 */
describe('Real Phase 6C Song Requests, Private Guest Messages, RBAC Privacy & Concurrency (workerd + Supabase)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  const cleanupWeddingIds: string[] = [];
  const cleanupUserIds: string[] = [];

  let weddingAId = '';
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
  let aal1Csrf = '';

  let mealId = '';

  let hh1Id = '';
  let g1Id = '';
  let inv1Id = '';
  let guest1Cookie = '';
  let guest1Csrf = '';

  let hh2Id = '';
  let g2Id = '';
  let guest2Cookie = '';
  let guest2Csrf = '';

  let hh3Id = '';
  let g3Id = '';
  let guest3Cookie = '';
  let guest3Csrf = '';

  let song1Id = '';
  let song2Id = '';
  let msg1Id = '';
  let msg3DeclinedId = '';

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
    const aal1Hdr = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(actRes, DEV_SESSION_COOKIE_NAME)!}`;

    const enrollRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/enroll`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Hdr, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ friendlyName: 'Phase6C Test Authenticator' }),
    });
    expect(enrollRes.status).toBe(200);
    const enrollBody = (await enrollRes.json()) as { factorId: string; secret: string };

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Hdr, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({ factorId: enrollBody.factorId }),
    });
    expect(chalRes.status).toBe(200);
    const chalBody = (await chalRes.json()) as { challengeId: string };

    const verRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Hdr, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({
        factorId: enrollBody.factorId,
        challengeId: chalBody.challengeId,
        code: generateTotpCode(enrollBody.secret),
      }),
    });
    expect(verRes.status).toBe(200);
    const verBody = (await verRes.json()) as { csrfToken: string };
    return {
      cookieHeader: `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verRes, DEV_SESSION_COOKIE_NAME)!}`,
      csrfToken: verBody.csrfToken,
      userId: actBody.user.id,
    };
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    worker = await startLocalWorker(8802, {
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
    const password = `P6c-Content!${suffix}`;

    const ownerAEmail = `p6c.owner.a.${suffix}@example.test`;
    const plannerAEmail = `p6c.planner.a.${suffix}@example.test`;
    const coordAEmail = `p6c.coord.a.${suffix}@example.test`;
    const viewerAEmail = `p6c.viewer.a.${suffix}@example.test`;
    const ownerBEmail = `p6c.owner.b.${suffix}@example.test`;

    const provA = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: `p6c-wedding-a-${suffix}`,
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
        ownerName: 'Owner A',
        siteOrigin: ORIGIN,
        idempotencyKey: `p6c-a-${suffix}`,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);

    const mailA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const ownerA = await activateAndElevateUser({
      inviteToken: extractQueryParamFromEmail(mailA, 'invite')!,
      tokenHash: extractQueryParamFromEmail(mailA, 'token_hash')!,
      fullName: 'Owner A',
      password,
    });
    ownerACookie = ownerA.cookieHeader;
    ownerACsrf = ownerA.csrfToken;
    cleanupUserIds.push(ownerA.userId);

    // Live AAL1 session
    const preAal1 = await getPreLoginCsrf();
    const aal1Res = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: preAal1.cookieHeader, 'X-CSRF-Token': preAal1.csrfToken },
      body: JSON.stringify({ email: ownerAEmail, password }),
    });
    expect(aal1Res.status).toBe(200);
    aal1Csrf = ((await aal1Res.json()) as { csrfToken: string }).csrfToken;
    aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(aal1Res, DEV_SESSION_COOKIE_NAME)!}`;

    // Invite Planner, Coordinator & Viewer
    const inviteRole = async (email: string, name: string, role: 'planner' | 'coordinator' | 'viewer') => {
      const r = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ email, name, role }),
      });
      expect(r.status).toBe(201);
      const msg = await waitForMailpitMessage(supabase.MAILPIT_URL, email, 'invited');
      const u = await activateAndElevateUser({
        inviteToken: extractQueryParamFromEmail(msg, 'invite')!,
        tokenHash: extractQueryParamFromEmail(msg, 'token_hash')!,
        fullName: name,
        password,
      });
      cleanupUserIds.push(u.userId);
      return u;
    };

    const plannerA = await inviteRole(plannerAEmail, 'Planner A', 'planner');
    plannerACookie = plannerA.cookieHeader;
    plannerACsrf = plannerA.csrfToken;

    const coordA = await inviteRole(coordAEmail, 'Coordinator A', 'coordinator');
    coordinatorACookie = coordA.cookieHeader;
    coordinatorACsrf = coordA.csrfToken;

    const viewerA = await inviteRole(viewerAEmail, 'Viewer A', 'viewer');
    viewerACookie = viewerA.cookieHeader;
    viewerACsrf = viewerA.csrfToken;

    // Independent Wedding B
    const provB = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: `p6c-wedding-b-${suffix}`,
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
        ownerName: 'Owner B',
        siteOrigin: ORIGIN,
        idempotencyKey: `p6c-b-${suffix}`,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);
    const mailB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const ownerB = await activateAndElevateUser({
      inviteToken: extractQueryParamFromEmail(mailB, 'invite')!,
      tokenHash: extractQueryParamFromEmail(mailB, 'token_hash')!,
      fullName: 'Owner B',
      password,
    });
    ownerBCookie = ownerB.cookieHeader;
    ownerBCsrf = ownerB.csrfToken;
    cleanupUserIds.push(ownerB.userId);

    // Ensure Wedding A has a reception event + 1 active meal option
    const { data: evs } = await adminClient.from('events').select('id').eq('wedding_id', weddingAId);
    if (!evs || evs.length === 0) {
      await adminClient.from('events').insert([
        {
          wedding_id: weddingAId,
          kind: 'reception',
          title: 'Dinner & Dancing',
          description: 'Reception',
          venue_ref: 'v1',
          starts_at: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          ends_at: new Date(Date.now() + 90 * 86_400_000 + 18_000_000).toISOString(),
          sort_order: 1,
        },
      ]);
    }
    const mealRes = await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ label: 'Risotto', description: 'Porcini risotto', category: 'vegetarian', childrenOnly: false }),
    });
    expect(mealRes.status).toBe(201);
    mealId = ((await mealRes.json()) as { id: string }).id;

    // Create 3 households & guest sessions
    const makeHouseholdAndGuestSession = async (name: string, first: string, last: string, email: string) => {
      const hRes = await fetch(`${worker.baseUrl}/api/v1/guests`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({
          household: { kind: 'new', name, salutation: `Dear ${first}` },
          plusOneAllowed: false,
          guests: [{ firstName: first, lastName: last, email, ageGroup: 'adult', rsvpStatus: 'pending' }],
        }),
      });
      expect(hRes.status).toBe(201);
      const hBody = (await hRes.json()) as { household: { id: string }; guests: Array<{ id: string }> };

      const invRes = await fetch(`${worker.baseUrl}/api/v1/invitations`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ householdId: hBody.household.id }),
      });
      expect(invRes.status).toBe(201);
      const invId = ((await invRes.json()) as { invitation: { id: string } }).invitation.id;

      const linkRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${invId}/link`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      });
      expect(linkRes.status).toBe(200);
      const token = ((await linkRes.json()) as { url: string }).url.split('/invite/')[1]!;

      const verRes = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      expect(verRes.status).toBe(200);
      const verBody = (await verRes.json()) as { guestCsrfToken: string };
      return {
        hhId: hBody.household.id,
        guestId: hBody.guests[0]!.id,
        invId,
        cookie: `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(verRes, DEV_GUEST_SESSION_COOKIE_NAME)!}`,
        csrf: verBody.guestCsrfToken,
      };
    };

    const h1 = await makeHouseholdAndGuestSession('Moretti Household', 'Chiara', 'Moretti', `chiara.${suffix}@example.test`);
    hh1Id = h1.hhId;
    g1Id = h1.guestId;
    inv1Id = h1.invId;
    guest1Cookie = h1.cookie;
    guest1Csrf = h1.csrf;

    const h2 = await makeHouseholdAndGuestSession('Bellini Household', 'Matteo', 'Bellini', `matteo.${suffix}@example.test`);
    hh2Id = h2.hhId;
    g2Id = h2.guestId;
    guest2Cookie = h2.cookie;
    guest2Csrf = h2.csrf;

    const h3 = await makeHouseholdAndGuestSession('Declining Household', 'Sofia', 'Ferri', `sofia.${suffix}@example.test`);
    hh3Id = h3.hhId;
    g3Id = h3.guestId;
    guest3Cookie = h3.cookie;
    guest3Csrf = h3.csrf;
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

  it('1. Persists RSVP songs & private messages (multilingual/emoji/XSS text), groups repeated songs & isolates guest contexts', async () => {
    const xssMessage = `Auguri di cuore! 🥂 <script>alert("xss")</script> Café`;

    // Household 1 submits RSVP with song + multilingual/emoji/XSS test message
    const r1 = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `p6c-r1-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [{ guestId: g1Id, attending: true, mealOptionId: mealId }],
        plusOne: null,
        song: { title: 'Volare (Nel Blu Dipinto di Blu)', artist: 'Domenico Modugno' },
        message: xssMessage,
        confirmed: true,
        expectedRevision: 0,
      }),
    });
    expect(r1.status).toBe(200);

    // Household 2 submits the SAME song with different casing/whitespace -> legitimate second request preserved
    const r2 = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest2Cookie,
        'X-Guest-CSRF-Token': guest2Csrf,
        'Idempotency-Key': `p6c-r2-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [{ guestId: g2Id, attending: true, mealOptionId: mealId }],
        plusOne: null,
        song: { title: '  volare (nel blu dipinto di blu) ', artist: 'domenico modugno' },
        message: 'Private note from Matteo only',
        confirmed: true,
        expectedRevision: 0,
      }),
    });
    expect(r2.status).toBe(200);

    // Household 3 DECLINES attendance but STILL leaves a personal message -> message MUST be preserved!
    const r3 = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest3Cookie,
        'X-Guest-CSRF-Token': guest3Csrf,
        'Idempotency-Key': `p6c-r3-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [{ guestId: g3Id, attending: false }],
        plusOne: null,
        song: null,
        message: 'So sorry to miss it, sending all our love from afar!',
        confirmed: true,
        expectedRevision: 0,
      }),
    });
    expect(r3.status).toBe(200);

    // Cross-household guest isolation: Guest 2's GET /guest/rsvp NEVER sees Guest 1's private message or XSS string
    const guest2Get = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      headers: { Origin: ORIGIN, Cookie: guest2Cookie },
    });
    expect(guest2Get.status).toBe(200);
    const g2Text = await guest2Get.text();
    expect(g2Text).toContain('Private note from Matteo only');
    expect(g2Text).not.toContain('Auguri di cuore');
    expect(g2Text).not.toContain('sending all our love');

    // Public wedding endpoint NEVER exposes private guest messages or song requests
    const pubSlug = (await adminClient.from('weddings').select('slug').eq('id', weddingAId).single()).data.slug;
    const pubRes = await fetch(`${worker.baseUrl}/api/v1/public/weddings/${pubSlug}`, { headers: { Origin: ORIGIN } });
    const pubText = await pubRes.text();
    expect(pubText).not.toContain('Auguri di cuore');
    expect(pubText).not.toContain('Volare');

    // Owner A fetches /api/v1/songs/summary: 2 individual rows preserved, grouped into 1 unique song with 2 votes
    const songsSumRes = await fetch(`${worker.baseUrl}/api/v1/songs/summary`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(songsSumRes.status).toBe(200);
    expect(songsSumRes.headers.get('cache-control')).toContain('no-store');
    const songsSumText = await songsSumRes.text();
    expect(songsSumText).not.toContain('@example.test');
    const songsSum = JSON.parse(songsSumText) as {
      songs: Array<{ id: string; householdId: string; moderationStatus: string }>;
      groups: Array<{ votes: number; requestedBy: string[] }>;
      statistics: { totalRequests: number; uniqueSongs: number; repeatedSongs: number; approvedPlaylistCount: number };
    };
    expect(songsSum.statistics.totalRequests).toBe(2);
    expect(songsSum.statistics.uniqueSongs).toBe(1);
    expect(songsSum.statistics.repeatedSongs).toBe(1);
    expect(songsSum.statistics.approvedPlaylistCount).toBe(0); // suggestions != approved playlist
    expect(songsSum.groups[0]!.votes).toBe(2);
    song1Id = songsSum.songs.find((s) => s.householdId === hh1Id)!.id;
    song2Id = songsSum.songs.find((s) => s.householdId === hh2Id)!.id;

    // Owner A fetches /api/v1/messages/summary: all 3 messages (incl. declined household's note & verbatim XSS/emoji)
    const msgSumRes = await fetch(`${worker.baseUrl}/api/v1/messages/summary`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(msgSumRes.status).toBe(200);
    expect(msgSumRes.headers.get('cache-control')).toContain('no-store');
    const msgSum = (await msgSumRes.json()) as {
      messages: Array<{ id: string; householdId: string; body: string; readAt: string | null }>;
      statistics: { totalMessages: number; unreadMessages: number; readMessages: number };
    };
    expect(msgSum.statistics.totalMessages).toBe(3);
    expect(msgSum.statistics.unreadMessages).toBe(3);
    const m1 = msgSum.messages.find((m) => m.householdId === hh1Id)!;
    const m3 = msgSum.messages.find((m) => m.householdId === hh3Id)!;
    expect(m1.body).toBe(xssMessage);
    expect(m3.body).toContain('sending all our love');
    msg1Id = m1.id;
    msg3DeclinedId = m3.id;
  });

  it('2. Enforces AAL2, RBAC private-message restrictions, CSRF, oversized guards & cross-wedding isolation', async () => {
    // Unauthenticated, guest session & AAL1 denied
    expect((await fetch(`${worker.baseUrl}/api/v1/songs`, { headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: guest1Cookie } })).status).toBe(401);
    expect((await fetch(`${worker.baseUrl}/api/v1/songs`, { headers: { Origin: ORIGIN, Cookie: aal1Cookie } })).status).toBe(403);
    expect((await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: aal1Cookie } })).status).toBe(403);

    // Viewer A: CAN read songs, DENIED song moderation (403), DENIED private guest messages (403)
    const viewerSongs = await fetch(`${worker.baseUrl}/api/v1/songs`, {
      headers: { Origin: ORIGIN, Cookie: viewerACookie },
    });
    expect(viewerSongs.status).toBe(200);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
          body: JSON.stringify({ moderationStatus: 'approved' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: viewerACookie } })).status,
    ).toBe(403);

    // Coordinator A: CAN moderate songs (rsvps.manage), DENIED song delete & DENIED private guest messages (guests.manage)
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: coordinatorACookie } })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
          method: 'DELETE',
          headers: { Origin: ORIGIN, Cookie: coordinatorACookie, 'X-CSRF-Token': coordinatorACsrf },
        })
      ).status,
    ).toBe(403);

    // Invalid CSRF, malformed status, and oversized body rejected
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': 'bad-csrf' },
          body: JSON.stringify({ moderationStatus: 'approved' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
          body: JSON.stringify({ moderationStatus: 'invalid_state' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
          body: JSON.stringify({ moderationStatus: 'approved', pad: 'x'.repeat(20_000) }),
        })
      ).status,
    ).toBe(413);

    // Cross-tenant Wedding B sees 0 songs, 0 messages, and receives 404 on Wedding A IDs
    expect(((await (await fetch(`${worker.baseUrl}/api/v1/songs`, { headers: { Origin: ORIGIN, Cookie: ownerBCookie } })).json()) as unknown[]).length).toBe(0);
    expect(((await (await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: ownerBCookie } })).json()) as unknown[]).length).toBe(0);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
          body: JSON.stringify({ moderationStatus: 'rejected' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/messages/${msg1Id}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
          body: JSON.stringify({ read: true }),
        })
      ).status,
    ).toBe(404);
  });

  it('3. Moderates songs into DJ playlist, manages message read/archive/delete without leaking message text to audit logs & blocks revoked invitations', async () => {
    // Coordinator approves song1 -> appears in GET /api/v1/songs/playlist with minimal DJ fields (no guest email/name)
    const appRes = await fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: coordinatorACookie, 'X-CSRF-Token': coordinatorACsrf },
      body: JSON.stringify({ moderationStatus: 'approved', expectedVersion: 1 }),
    });
    expect(appRes.status).toBe(200);

    const plRes = await fetch(`${worker.baseUrl}/api/v1/songs/playlist`, {
      headers: { Origin: ORIGIN, Cookie: viewerACookie },
    });
    expect(plRes.status).toBe(200);
    const plText = await plRes.text();
    const pl = JSON.parse(plText) as { approvedCount: number; playlist: Array<{ title: string; artist: string; votes: number }> };
    expect(pl.approvedCount).toBe(1);
    expect(pl.playlist[0]!.title).toBe('Volare (Nel Blu Dipinto di Blu)');
    expect(plText).not.toContain('Chiara');
    expect(plText).not.toContain('@example.test');

    // Owner marks msg1 read, archives & permanently deletes msg3Declined -> household/RSVP preserved, audit clean
    const readRes = await fetch(`${worker.baseUrl}/api/v1/messages/${msg1Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ read: true, expectedVersion: 1 }),
    });
    expect(readRes.status).toBe(200);

    const delMsg = await fetch(`${worker.baseUrl}/api/v1/messages/${msg3DeclinedId}?expectedVersion=1`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(delMsg.status).toBe(200);

    // Check household 3 audit history: message.deleted recorded, ZERO message body text in audit!
    const hh3Hist = await fetch(`${worker.baseUrl}/api/v1/households/${hh3Id}/history`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(hh3Hist.status).toBe(200);
    const hh3HistText = await hh3Hist.text();
    expect(hh3HistText).toContain('message.deleted');
    expect(hh3HistText).not.toContain('sending all our love');

    // Guest 1 edits RSVP: materially changes song -> resets moderationStatus from approved back to pending!
    const editR1 = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `p6c-edit1-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [{ guestId: g1Id, attending: true, mealOptionId: mealId }],
        plusOne: null,
        song: { title: 'La Vie En Rose', artist: 'Édith Piaf' },
        message: 'Updated note from Chiara ✨',
        confirmed: true,
        expectedRevision: 1,
      }),
    });
    expect(editR1.status).toBe(200);

    const songsAfterEdit = (await (
      await fetch(`${worker.baseUrl}/api/v1/songs`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string; title: string; moderationStatus: string; version: number }>;
    const updatedS1 = songsAfterEdit.find((s) => s.id === song1Id)!;
    expect(updatedS1.title).toBe('La Vie En Rose');
    expect(updatedS1.moderationStatus).toBe('pending'); // renewed moderation required!

    // Guest 1's edited message also reset readAt to null (unread again!)
    const msgsAfterEdit = (await (
      await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string; body: string; readAt: string | null }>;
    const updatedM1 = msgsAfterEdit.find((m) => m.id === msg1Id)!;
    expect(updatedM1.body).toBe('Updated note from Chiara ✨');
    expect(updatedM1.readAt).toBeNull();

    // Guest 2 explicitly clears both song and message -> both removed cleanly without leaving ghosts
    const clearR2 = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest2Cookie,
        'X-Guest-CSRF-Token': guest2Csrf,
        'Idempotency-Key': `p6c-clear2-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [{ guestId: g2Id, attending: true, mealOptionId: mealId }],
        plusOne: null,
        song: null,
        message: '',
        confirmed: true,
        expectedRevision: 1,
      }),
    });
    expect(clearR2.status).toBe(200);
    const songsAfterClear = (await (
      await fetch(`${worker.baseUrl}/api/v1/songs`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string }>;
    expect(songsAfterClear.some((s) => s.id === song2Id)).toBe(false);

    // Revoke Household 1's invitation -> guest can no longer modify song/message
    const revRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${inv1Id}/revoke`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ reason: 'Test revocation' }),
    });
    expect(revRes.status).toBe(200);

    const postRevokeEdit = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `p6c-revoked-${Date.now()}`,
      },
      body: JSON.stringify({
        responses: [{ guestId: g1Id, attending: true, mealOptionId: mealId }],
        plusOne: null,
        song: { title: 'Blocked Song', artist: 'Blocked' },
        message: 'Should be rejected',
        confirmed: true,
        expectedRevision: 2,
      }),
    });
    expect([401, 403, 410]).toContain(postRevokeEdit.status);
  });

  it('4. Enforces real multi-request optimistic concurrency on simultaneous song moderation & private message state updates', async () => {
    const songsNow = (await (
      await fetch(`${worker.baseUrl}/api/v1/songs`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string; version: number }>;
    const s1Version = songsNow.find((s) => s.id === song1Id)!.version;

    // Owner A and Coordinator A race to moderate song1 with the exact same expectedVersion -> [200, 409]
    const [songRace1, songRace2] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ moderationStatus: 'approved', expectedVersion: s1Version }),
      }),
      fetch(`${worker.baseUrl}/api/v1/songs/${song1Id}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: coordinatorACookie, 'X-CSRF-Token': coordinatorACsrf },
        body: JSON.stringify({ moderationStatus: 'rejected', expectedVersion: s1Version }),
      }),
    ]);
    expect([songRace1.status, songRace2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const msgsNow = (await (
      await fetch(`${worker.baseUrl}/api/v1/messages`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string; version: number }>;
    const m1Version = msgsNow.find((m) => m.id === msg1Id)!.version;

    // Owner A and Planner A race to update msg1 with the exact same expectedVersion -> [200, 409]
    const [msgRace1, msgRace2] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/messages/${msg1Id}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ read: true, expectedVersion: m1Version }),
      }),
      fetch(`${worker.baseUrl}/api/v1/messages/${msg1Id}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerACookie, 'X-CSRF-Token': plannerACsrf },
        body: JSON.stringify({ archived: true, expectedVersion: m1Version }),
      }),
    ]);
    expect([msgRace1.status, msgRace2.status].sort((a, b) => a - b)).toEqual([200, 409]);
  });
});
