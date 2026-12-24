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
 * Real End-to-End Phase 6A Meal Management, Menu Configuration, Dietary Privacy,
 * Catering Calculations & Concurrency Integration Suite.
 *
 * Executes live HTTP requests through real Cloudflare `workerd` + real
 * PostgreSQL (authenticated AAL2 RLS + `guest_access_manager`).
 */
describe('Real Phase 6A Meal Management, Menu Lifecycle, Catering Summary & Concurrency (workerd + Supabase)', () => {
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
  let kidsMealId = '';

  let hh1Id = '';
  let hh1AdultId = '';
  let hh1ChildId = '';
  let inv1Id = '';
  let guest1Cookie = '';
  let guest1Csrf = '';

  let hh2Id = '';
  let hh2AdultId = '';
  let inv2Id = '';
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
      body: JSON.stringify({ friendlyName: 'Phase 6A TOTP' }),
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

    const verRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: rawAal1Cookie, 'X-CSRF-Token': actBody.csrfToken },
      body: JSON.stringify({
        factorId: enrollBody.factorId,
        challengeId: chalBody.challengeId,
        code: generateTotpCode(enrollBody.secret),
      }),
    });
    expect(verRes.status).toBe(200);
    const verBody = (await verRes.json()) as { csrfToken: string };
    const aal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verRes, DEV_SESSION_COOKIE_NAME)!}`;
    return { userId: actBody.user.id, cookie: aal2Cookie, csrf: verBody.csrfToken };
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

    worker = await startLocalWorker(8800, {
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
      INVITATION_DEFAULT_VALIDITY_DAYS: '180',
      GUEST_SESSION_TTL_SECONDS: '86400',
      SESSION_IDLE_TIMEOUT_SECONDS: '1800',
      SESSION_ABSOLUTE_LIFETIME_SECONDS: '43200',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '40',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });

    await clearMailpitMessages(supabase.MAILPIT_URL);
    const tag = randomBytes(4).toString('hex');

    // Provision Wedding A
    const ownerAEmail = `p6a-ownera-${tag}@example.test`;
    const ownerAPass = `OwnerA!P6A${tag}`;
    const provA = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: `p6a-weda-${tag}`,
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
        ownerName: 'Elena Conti',
        siteOrigin: ORIGIN,
        idempotencyKey: `p6a-a-${tag}`,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);

    const mailA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const ownerA = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailA, 'invite')!,
      extractQueryParamFromEmail(mailA, 'token_hash')!,
      'Elena Conti',
      ownerAPass,
    );
    ownerACookie = ownerA.cookie;
    ownerACsrf = ownerA.csrf;
    cleanupUserIds.push(ownerA.userId);

    // Keep an AAL1 session for negative MFA checks
    const aal1 = await loginAs(ownerAEmail, ownerAPass);
    aal1Cookie = aal1.cookie;
    aal1Csrf = aal1.csrf;

    // Invite Coordinator A (has rsvps.manage, NO website.edit) & Viewer A (read-only)
    const coordEmail = `p6a-coord-${tag}@example.test`;
    const coordInv = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ email: coordEmail, name: 'Coordinator A', role: 'coordinator' }),
    });
    expect(coordInv.status).toBe(201);
    const mailCoord = await waitForMailpitMessage(supabase.MAILPIT_URL, coordEmail, 'invited');
    const coordA = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailCoord, 'invite')!,
      extractQueryParamFromEmail(mailCoord, 'token_hash')!,
      'Coordinator A',
      `Coord!P6A${tag}`,
    );
    coordinatorACookie = coordA.cookie;
    coordinatorACsrf = coordA.csrf;
    cleanupUserIds.push(coordA.userId);

    const viewerEmail = `p6a-viewer-${tag}@example.test`;
    const viewerInv = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ email: viewerEmail, name: 'Viewer A', role: 'viewer' }),
    });
    expect(viewerInv.status).toBe(201);
    const mailViewer = await waitForMailpitMessage(supabase.MAILPIT_URL, viewerEmail, 'invited');
    const viewerA = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailViewer, 'invite')!,
      extractQueryParamFromEmail(mailViewer, 'token_hash')!,
      'Viewer A',
      `Viewer!P6A${tag}`,
    );
    viewerACookie = viewerA.cookie;
    viewerACsrf = viewerA.csrf;
    cleanupUserIds.push(viewerA.userId);

    // Provision Wedding B (cross-tenant isolation checks)
    const ownerBEmail = `p6a-ownerb-${tag}@example.test`;
    const provB = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: `p6a-wedb-${tag}`,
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
        idempotencyKey: `p6a-b-${tag}`,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);
    const mailB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const ownerB = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailB, 'invite')!,
      extractQueryParamFromEmail(mailB, 'token_hash')!,
      'Lucas Moretti',
      `OwnerB!P6A${tag}`,
    );
    ownerBCookie = ownerB.cookie;
    ownerBCsrf = ownerB.csrf;
    cleanupUserIds.push(ownerB.userId);

    // Ensure Wedding A has a reception event for RSVP persistence
    const { data: evs } = await adminClient.from('events').select('id').eq('wedding_id', weddingAId);
    if (!evs || evs.length === 0) {
      await adminClient.from('events').insert([
        {
          wedding_id: weddingAId,
          kind: 'reception',
          title: 'Reception',
          description: 'Dinner & celebration',
          venue_ref: 'v1',
          starts_at: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          ends_at: new Date(Date.now() + 90 * 86_400_000 + 18_000_000).toISOString(),
          sort_order: 1,
        },
      ]);
    }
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

  it('1. Enforces RBAC, AAL2, CSRF, validation & cross-tenant isolation on menu CRUD and reordering', async () => {
    // Unauthenticated, AAL1, Viewer, Coordinator (no website.edit), and missing CSRF are all denied
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/meal-options`, { headers: { Origin: ORIGIN } })).status,
    ).toBe(401);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: aal1Cookie, 'X-CSRF-Token': aal1Csrf },
          body: JSON.stringify({ label: 'AAL1 Dish', description: '', category: 'beef' }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
          body: JSON.stringify({ label: 'Viewer Dish', description: '', category: 'beef' }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: coordinatorACookie, 'X-CSRF-Token': coordinatorACsrf },
          body: JSON.stringify({ label: 'Coordinator Dish', description: '', category: 'beef' }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie },
          body: JSON.stringify({ label: 'No CSRF Dish', description: '', category: 'beef' }),
        })
      ).status,
    ).toBe(403);

    // Malformed & control-character payloads rejected (400)
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
          body: JSON.stringify({ label: 'Bad\u0000Dish', description: '', category: 'beef' }),
        })
      ).status,
    ).toBe(400);

    // Owner A creates 3 real meal options
    const createOpt = async (body: Record<string, unknown>) => {
      const res = await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
      expect(res.headers.get('cache-control')).toContain('no-store');
      return (await res.json()) as { id: string; label: string; version: number };
    };

    const fish = await createOpt({ label: 'Tuscan Sea Bass', description: 'Lemon & capers', category: 'fish', childrenOnly: false });
    const veg = await createOpt({ label: 'Wild Mushroom Risotto', description: 'Truffle & aged parmesan', category: 'vegetarian', childrenOnly: false });
    const kids = await createOpt({ label: 'Bambini Pasta', description: 'Fresh tomato sauce', category: 'kids', childrenOnly: true });
    fishMealId = fish.id;
    vegMealId = veg.id;
    kidsMealId = kids.id;

    // Duplicate case-insensitive name rejected (400 VALIDATION)
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
          body: JSON.stringify({ label: '  tuscan sea bass  ', description: '', category: 'fish' }),
        })
      ).status,
    ).toBe(400);

    // Reorder menu options atomically (veg first, then fish, then kids)
    const reorderRes = await fetch(`${worker.baseUrl}/api/v1/meal-options/order`, {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ ids: [vegMealId, fishMealId, kidsMealId] }),
    });
    expect(reorderRes.status).toBe(200);

    // Verify GET /api/v1/meal-options returns exact persisted order
    const listRes = await fetch(`${worker.baseUrl}/api/v1/meal-options`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get('cache-control')).toContain('no-store');
    const listBody = (await listRes.json()) as Array<{ id: string; selections: number }>;
    expect(listBody.map((m) => m.id)).toEqual([vegMealId, fishMealId, kidsMealId]);

    // Cross-wedding Owner B sees ZERO Wedding A meal options and cannot edit/delete them
    const listB = (await (
      await fetch(`${worker.baseUrl}/api/v1/meal-options`, { headers: { Origin: ORIGIN, Cookie: ownerBCookie } })
    ).json()) as Array<{ id: string }>;
    expect(listB).toHaveLength(0);

    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options/${fishMealId}`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
          body: JSON.stringify({ label: 'Cross-Tenant Hijack' }),
        })
      ).status,
    ).toBe(404);
  }, 30_000);

  it('2. Integrates real guest RSVP meal selections, plus-ones, dietary privacy & accurate catering summary counts', async () => {
    // Create Household 1 (adult + child, plusOneAllowed: true) & Household 2 (adult, pending)
    const hh1Res = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Conti Family', salutation: 'Clara & Leo', tags: ['family'] },
        plusOneAllowed: true,
        guests: [
          { firstName: 'Clara', lastName: 'Conti', email: 'clara.p6a@example.test', ageGroup: 'adult', rsvpStatus: 'pending' },
          { firstName: 'Leo', lastName: 'Conti', ageGroup: 'child', rsvpStatus: 'pending' },
        ],
      }),
    });
    expect(hh1Res.status).toBe(201);
    const hh1 = (await hh1Res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh1Id = hh1.household.id;
    hh1AdultId = hh1.guests[0]!.id;
    hh1ChildId = hh1.guests[1]!.id;

    const hh2Res = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Bellini Solo', salutation: 'Nora', tags: ['friends'] },
        plusOneAllowed: false,
        guests: [{ firstName: 'Nora', lastName: 'Bellini', email: 'nora.p6a@example.test', ageGroup: 'adult', rsvpStatus: 'pending' }],
      }),
    });
    expect(hh2Res.status).toBe(201);
    const hh2 = (await hh2Res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    hh2Id = hh2.household.id;
    hh2AdultId = hh2.guests[0]!.id;

    // Issue invitations & verify guest sessions
    const issueGuest = async (hhId: string) => {
      const invCreate = await fetch(`${worker.baseUrl}/api/v1/invitations`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ householdId: hhId }),
      });
      const invId = ((await invCreate.json()) as { invitation: { id: string } }).invitation.id;
      const linkRes = await fetch(`${worker.baseUrl}/api/v1/invitations/${invId}/link`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      });
      const token = ((await linkRes.json()) as { url: string }).url.split('/invite/')[1]!;
      const ver = await fetch(`${worker.baseUrl}/api/v1/guest/invitations/verify`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const cookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(ver, DEV_GUEST_SESSION_COOKIE_NAME)!}`;
      const csrf = ((await ver.json()) as { guestCsrfToken: string }).guestCsrfToken;
      return { invId, cookie, csrf };
    };

    const g1 = await issueGuest(hh1Id);
    inv1Id = g1.invId;
    guest1Cookie = g1.cookie;
    guest1Csrf = g1.csrf;

    const g2 = await issueGuest(hh2Id);
    inv2Id = g2.invId;
    guest2Cookie = g2.cookie;
    guest2Csrf = g2.csrf;
    expect(inv1Id).toBeTruthy();
    expect(inv2Id).toBeTruthy();

    // Guest 1 sees Owner A's newly configured active meal options via GET /guest/rsvp
    const guestRsvpGet = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      headers: { Origin: ORIGIN, Cookie: guest1Cookie },
    });
    expect(guestRsvpGet.status).toBe(200);
    const guestRsvpBody = (await guestRsvpGet.json()) as { wedding: { meals: Array<{ id: string }> } };
    expect(guestRsvpBody.wedding.meals.map((m) => m.id)).toEqual([vegMealId, fishMealId, kidsMealId]);

    // Guest 1 submits RSVP with adult meal, kids meal, authorized plus-one meal & dietary notes
    const subRes = await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: guest1Cookie,
        'X-Guest-CSRF-Token': guest1Csrf,
        'Idempotency-Key': `p6a-rsvp-${randomBytes(4).toString('hex')}`,
      },
      body: JSON.stringify({
        responses: [
          { guestId: hh1AdultId, attending: true, mealOptionId: fishMealId, dietaryRestrictions: 'Coeliac private note' },
          { guestId: hh1ChildId, attending: true, mealOptionId: kidsMealId },
        ],
        plusOne: { fullName: 'Lucia Bianchi', mealOptionId: vegMealId, dietaryRestrictions: 'Tree nut allergy private' },
        song: null,
        message: '',
        confirmed: true,
        expectedRevision: 0,
      }),
    });
    expect(subRes.status).toBe(200);

    // Verify authoritative catering summary (GET /api/v1/meals/summary)
    const sumRes = await fetch(`${worker.baseUrl}/api/v1/meals/summary`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(sumRes.status).toBe(200);
    expect(sumRes.headers.get('cache-control')).toContain('no-store');
    const summaryText = await sumRes.text();
    // Privacy: catering summary contains ZERO guest emails
    expect(summaryText).not.toContain('clara.p6a@example.test');
    expect(summaryText).not.toContain('nora.p6a@example.test');

    const summary = JSON.parse(summaryText) as {
      confirmedAttendees: number;
      attendingWithMeal: number;
      missingSelections: number;
      confirmedPlusOnes: number;
      pendingGuests: number;
      declinedGuests: number;
      totals: Array<{ category: string; count: number }>;
      dietary: Array<{ guestName: string; restriction: string; mealLabel?: string }>;
    };
    expect(summary.confirmedAttendees).toBe(3); // Clara + Leo + Lucia (plus-one)
    expect(summary.attendingWithMeal).toBe(3);
    expect(summary.missingSelections).toBe(0);
    expect(summary.confirmedPlusOnes).toBe(1);
    expect(summary.pendingGuests).toBe(1); // Nora (excluded from confirmed!)
    expect(summary.declinedGuests).toBe(0);
    expect(summary.totals.find((t) => t.category === 'fish')?.count).toBe(1);
    expect(summary.totals.find((t) => t.category === 'vegetarian')?.count).toBe(1);
    expect(summary.totals.find((t) => t.category === 'kids')?.count).toBe(1);
    expect(summary.dietary).toHaveLength(2);

    // Unauthorized guest session & cross-tenant owner B cannot read Wedding A dietary summary
    expect(
      (await fetch(`${worker.baseUrl}/api/v1/meals/summary`, { headers: { Origin: ORIGIN, Cookie: guest1Cookie } })).status,
    ).toBe(401);
    const sumB = (await (
      await fetch(`${worker.baseUrl}/api/v1/meals/summary`, { headers: { Origin: ORIGIN, Cookie: ownerBCookie } })
    ).json()) as { dietary: unknown[] };
    expect(sumB.dietary).toHaveLength(0);

    // Coordinator A CAN update a guest's meal (rsvps.manage) while Viewer A is denied (403)
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guests/${hh1ChildId}/response`, {
          method: 'PATCH',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
          body: JSON.stringify({ mealOptionId: vegMealId }),
        })
      ).status,
    ).toBe(403);

    const coordEdit = await fetch(`${worker.baseUrl}/api/v1/guests/${hh1ChildId}/response`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: coordinatorACookie, 'X-CSRF-Token': coordinatorACsrf },
      body: JSON.stringify({ mealOptionId: kidsMealId, dietaryRestrictions: 'No sesame' }),
    });
    expect(coordEdit.status).toBe(200);
  }, 30_000);

  it('3. Preserves historical selections on rename/archive, blocks archived new selections, enforces safe delete/reassignment & updates counts on decline', async () => {
    // 1. Rename fish option -> preserves existing selection and bumps version to 2
    const renameRes = await fetch(`${worker.baseUrl}/api/v1/meal-options/${fishMealId}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ label: 'Grilled Tuscan Sea Bass', expectedVersion: 2 }), // version was bumped to 2 by reorder
    });
    expect(renameRes.status).toBe(200);
    const renamed = (await renameRes.json()) as { version: number; label: string };
    expect(renamed.label).toBe('Grilled Tuscan Sea Bass');

    // 2. Deactivate (archive) fish option -> preserves Clara's historical selection
    const deactRes = await fetch(`${worker.baseUrl}/api/v1/meal-options/${fishMealId}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ active: false, expectedVersion: renamed.version }),
    });
    expect(deactRes.status).toBe(200);
    const deactivated = (await deactRes.json()) as { active: boolean; archivedAt: string | null };
    expect(deactivated.active).toBe(false);
    expect(deactivated.archivedAt).toBeTruthy();

    // Summary keeps archived option count = 1 & flags archivedSelectionsCount = 1
    const sumAfterDeact = (await (
      await fetch(`${worker.baseUrl}/api/v1/meals/summary`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as { archivedSelectionsCount: number; byOption: Array<{ optionId: string; active: boolean; count: number }> };
    expect(sumAfterDeact.archivedSelectionsCount).toBe(1);
    expect(sumAfterDeact.byOption.find((o) => o.optionId === fishMealId)).toMatchObject({ active: false, count: 1 });

    // New guest (Household 2) CANNOT select the archived option (400)
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
          method: 'PUT',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: guest2Cookie, 'X-Guest-CSRF-Token': guest2Csrf },
          body: JSON.stringify({
            responses: [{ guestId: hh2AdultId, attending: true, mealOptionId: fishMealId }],
            plusOne: null,
            song: null,
            message: '',
            confirmed: true,
          }),
        })
      ).status,
    ).toBe(400);

    // Returning guest (Household 1) STILL sees their chosen archived option in GET /guest/rsvp
    const g1AfterDeact = (await (
      await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, { headers: { Origin: ORIGIN, Cookie: guest1Cookie } })
    ).json()) as { wedding: { meals: Array<{ id: string }> } };
    expect(g1AfterDeact.wedding.meals.some((m) => m.id === fishMealId)).toBe(true);

    // 3. Safe delete without reassignTo rejected with 409 CONFLICT
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options/${fishMealId}`, {
          method: 'DELETE',
          headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        })
      ).status,
    ).toBe(409);

    // Safe delete trying to reassign adult guest onto children-only option rejected (400)
    expect(
      (
        await fetch(`${worker.baseUrl}/api/v1/meal-options/${fishMealId}?reassignTo=${kidsMealId}`, {
          method: 'DELETE',
          headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        })
      ).status,
    ).toBe(400);

    // Safe delete with valid active reassignment to vegMealId succeeds atomically
    const delReassign = await fetch(`${worker.baseUrl}/api/v1/meal-options/${fishMealId}?reassignTo=${vegMealId}`, {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(delReassign.status).toBe(200);

    // Clear Leo's meal -> missingSelections becomes 1; then mark Leo declined -> missingSelections drops to 0 & confirmedAttendees drops to 2
    const clearMeal = await fetch(`${worker.baseUrl}/api/v1/guests/${hh1ChildId}/response`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ mealOptionId: null }),
    });
    expect(clearMeal.status).toBe(200);

    const sumMissing = (await (
      await fetch(`${worker.baseUrl}/api/v1/meals/summary`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as { missingSelections: number; confirmedAttendees: number };
    expect(sumMissing.missingSelections).toBe(1);
    expect(sumMissing.confirmedAttendees).toBe(3);

    const declineLeo = await fetch(`${worker.baseUrl}/api/v1/guests/${hh1ChildId}/response`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ rsvpStatus: 'declined' }),
    });
    expect(declineLeo.status).toBe(200);

    const sumDeclined = (await (
      await fetch(`${worker.baseUrl}/api/v1/meals/summary`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as { missingSelections: number; confirmedAttendees: number; declinedGuests: number };
    expect(sumDeclined.missingSelections).toBe(0);
    expect(sumDeclined.confirmedAttendees).toBe(2); // Clara + Lucia (plus-one)
    expect(sumDeclined.declinedGuests).toBe(1); // Leo
  }, 30_000);

  it('4. Enforces optimistic concurrency on simultaneous admin menu edits, stale reorder & concurrent guest/admin meal changes', async () => {
    // Fetch current version of vegMealId
    const opts = (await (
      await fetch(`${worker.baseUrl}/api/v1/meal-options`, { headers: { Origin: ORIGIN, Cookie: ownerACookie } })
    ).json()) as Array<{ id: string; version: number }>;
    const currentVeg = opts.find((o) => o.id === vegMealId)!;

    // Two concurrent PATCH edits against the same expectedVersion -> exactly one 200 and one 409
    const [editA, editB] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/meal-options/${vegMealId}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ description: 'Edit A description', expectedVersion: currentVeg.version }),
      }),
      fetch(`${worker.baseUrl}/api/v1/meal-options/${vegMealId}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ description: 'Edit B description', expectedVersion: currentVeg.version }),
      }),
    ]);
    expect([editA.status, editB.status].sort((a, b) => a - b)).toEqual([200, 409]);

    // Stale reorder missing one option -> 409 CONFLICT
    const staleReorder = await fetch(`${worker.baseUrl}/api/v1/meal-options/order`, {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ ids: [vegMealId] }),
    });
    expect(staleReorder.status).toBe(409);

    // Concurrent guest RSVP edit & admin meal override on Household 1 against current revision -> [200, 409]
    const g1State = (await (
      await fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, { headers: { Origin: ORIGIN, Cookie: guest1Cookie } })
    ).json()) as { invitation: { rsvp: { revision: number } } };
    const rev = g1State.invitation.rsvp.revision;

    const [guestEdit, adminEdit] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/guest/rsvp`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          Cookie: guest1Cookie,
          'X-Guest-CSRF-Token': guest1Csrf,
          'Idempotency-Key': `p6a-conc-${randomBytes(4).toString('hex')}`,
        },
        body: JSON.stringify({
          responses: [
            { guestId: hh1AdultId, attending: true, mealOptionId: vegMealId },
            { guestId: hh1ChildId, attending: false },
          ],
          plusOne: { fullName: 'Lucia Bianchi', mealOptionId: vegMealId },
          song: null,
          message: 'Guest concurrent save',
          confirmed: true,
          expectedRevision: rev,
        }),
      }),
      fetch(`${worker.baseUrl}/api/v1/guests/${hh1AdultId}/response`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ mealOptionId: vegMealId, dietaryRestrictions: 'Admin concurrent save', expectedRevision: rev }),
      }),
    ]);
    expect([guestEdit.status, adminEdit.status].sort((a, b) => a - b)).toEqual([200, 409]);
  }, 30_000);
});
