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
 * Real End-to-End Phase 4A Integration & Concurrency Tests:
 * Executes live HTTP requests through Cloudflare `workerd` -> Supabase GoTrue + PostgreSQL (RLS + RPCs):
 * - Wedding settings CRUD, timezone-aware dates, owner-only privacy/reply-to enforcement, public leakage checks, re-login persistence
 * - Guest creation (new & existing household), duplicate detection, search/filter/pagination, edit, soft-archive/restore, audit history
 * - Household CRUD, plus-one toggling, primary-contact assignment, guest movement, split-to-new-household, and concurrent opposite-direction moves
 * - Strict multi-tenant isolation across two independent weddings and role-based denial for viewers/planners/AAL1/unauthenticated callers
 */
describe('Real Phase 4A Wedding Settings, Guests & Households Integration (workerd + Supabase)', () => {
  let worker: RunningWorker;
  let supabase: LocalSupabaseStatus;
  let adminClient: ReturnType<typeof createClient>;
  const cleanupWeddingIds: string[] = [];
  const cleanupUserIds: string[] = [];

  let weddingAId = '';
  let weddingASlug = '';
  let weddingBId = '';

  let ownerAEmail = '';
  let ownerAPassword = '';
  let ownerATotpSecret = '';
  let ownerAFactorId = '';
  let ownerACookie = '';
  let ownerACsrf = '';

  let plannerACookie = '';
  let plannerACsrf = '';
  let viewerACookie = '';
  let viewerACsrf = '';
  let ownerBCookie = '';
  let ownerBCsrf = '';
  let aal1Cookie = '';

  // Cross-test shared state created in Wedding A
  let household1Id = '';
  let household2Id = '';
  let guest1Id = '';
  let guest2Id = '';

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
      body: JSON.stringify({ friendlyName: 'Phase 4A Test TOTP' }),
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
    return {
      userId: actBody.user.id,
      cookie: aal2Cookie,
      csrf: vBody.csrfToken,
      secret: enrollBody.secret,
      factorId: enrollBody.factorId,
    };
  }

  async function inviteAndActivateRole(email: string, fullName: string, role: 'planner' | 'viewer') {
    const inviteRes = await fetch(`${worker.baseUrl}/api/v1/team/invitations`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ email, name: fullName, role }),
    });
    expect(inviteRes.status).toBe(201);
    const mail = await waitForMailpitMessage(supabase.MAILPIT_URL, email, 'invited');
    const inviteToken = extractQueryParamFromEmail(mail, 'invite')!;
    const tokenHash = extractQueryParamFromEmail(mail, 'token_hash')!;
    const activated = await activateAndEnrollMfa(
      inviteToken,
      tokenHash,
      fullName,
      'Phase4A!TeamPass#2027',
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

    worker = await startLocalWorker(8797, {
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
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '40',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });

    const tag = randomBytes(4).toString('hex');
    ownerAEmail = `p4a-owner-a-${tag}@example.test`;
    ownerAPassword = 'Phase4A!OwnerPass#2027';
    weddingASlug = `p4a-wedding-a-${tag}`;
    const ownerBEmail = `p4a-owner-b-${tag}@example.test`;

    const provA = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: weddingASlug,
        partnerOneFirstName: 'Clara',
        partnerOneLastName: 'Moretti',
        partnerTwoFirstName: 'Julian',
        partnerTwoLastName: 'Vance',
        city: 'Florence',
        region: 'Tuscany',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-05-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-05-15T23:59:00+02:00',
        ownerEmail: ownerAEmail,
        ownerName: 'Clara Moretti',
        siteOrigin: ORIGIN,
        idempotencyKey: `p4a-a-${tag}`,
      },
    );
    weddingAId = provA.weddingId;
    cleanupWeddingIds.push(weddingAId);
    const mailA = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerAEmail, 'invited');
    const ownerA = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailA, 'invite')!,
      extractQueryParamFromEmail(mailA, 'token_hash')!,
      'Clara Moretti',
      ownerAPassword,
    );
    ownerACookie = ownerA.cookie;
    ownerACsrf = ownerA.csrf;
    ownerATotpSecret = ownerA.secret;
    ownerAFactorId = ownerA.factorId;
    cleanupUserIds.push(ownerA.userId);

    // Create a second AAL1-only session for Owner A to verify AAL1 denial on Phase 4A endpoints
    const preAal1 = await getPreLoginCsrf();
    const loginAal1 = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: preAal1.cookieHeader, 'X-CSRF-Token': preAal1.csrfToken },
      body: JSON.stringify({ email: ownerAEmail, password: ownerAPassword }),
    });
    expect(loginAal1.status).toBe(200);
    aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(loginAal1, DEV_SESSION_COOKIE_NAME)!}`;

    // Provision Planner A and Viewer A on Wedding A
    const plannerA = await inviteAndActivateRole(`p4a-planner-${tag}@example.test`, 'Elena Rossi', 'planner');
    plannerACookie = plannerA.cookie;
    plannerACsrf = plannerA.csrf;

    const viewerA = await inviteAndActivateRole(`p4a-viewer-${tag}@example.test`, 'Marco Conti', 'viewer');
    viewerACookie = viewerA.cookie;
    viewerACsrf = viewerA.csrf;

    // Provision isolated Wedding B + Owner B
    const provB = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug: `p4a-wedding-b-${tag}`,
        partnerOneFirstName: 'Noah',
        partnerOneLastName: 'Lin',
        partnerTwoFirstName: 'Maya',
        partnerTwoLastName: 'Patel',
        city: 'Chicago',
        region: 'Illinois',
        country: 'USA',
        timeZone: 'America/Chicago',
        timeZoneLabel: 'CDT',
        rsvpDeadlineIso: '2027-08-01T23:59:00-05:00',
        rsvpEditableUntilIso: '2027-08-15T23:59:00-05:00',
        ownerEmail: ownerBEmail,
        ownerName: 'Noah Lin',
        siteOrigin: ORIGIN,
        idempotencyKey: `p4a-b-${tag}`,
      },
    );
    weddingBId = provB.weddingId;
    cleanupWeddingIds.push(weddingBId);
    const mailB = await waitForMailpitMessage(supabase.MAILPIT_URL, ownerBEmail, 'invited');
    const ownerB = await activateAndEnrollMfa(
      extractQueryParamFromEmail(mailB, 'invite')!,
      extractQueryParamFromEmail(mailB, 'token_hash')!,
      'Noah Lin',
      'Phase4A!OwnerB#2027',
    );
    ownerBCookie = ownerB.cookie;
    ownerBCsrf = ownerB.csrf;
    cleanupUserIds.push(ownerB.userId);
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

  it('enforces auth/AAL2/RBAC on wedding settings, persists updates across re-login, and never exposes private settings publicly', async () => {
    // 1. Unauthenticated and AAL1 callers fail closed
    const anonWedding = await fetch(`${worker.baseUrl}/api/v1/wedding`, { headers: { Origin: ORIGIN } });
    expect(anonWedding.status).toBe(401);

    const aal1Wedding = await fetch(`${worker.baseUrl}/api/v1/wedding`, {
      headers: { Origin: ORIGIN, Cookie: aal1Cookie },
    });
    expect(aal1Wedding.status).toBe(403);

    // 2. Private wedding returns 404 on public route before Owner enables isPublic
    const privPubRes = await fetch(`${worker.baseUrl}/api/v1/public/weddings/${weddingASlug}`, { headers: { Origin: ORIGIN } });
    expect(privPubRes.status).toBe(404);

    // 3. Viewer can read authenticated wedding settings, cannot modify them
    const viewerGet = await fetch(`${worker.baseUrl}/api/v1/wedding`, {
      headers: { Origin: ORIGIN, Cookie: viewerACookie },
    });
    expect(viewerGet.status).toBe(200);
    const initialWedding = (await viewerGet.json()) as {
      id: string;
      location: { city: string };
      settings: { isPublic: boolean; guestCapacity: number | null; replyToEmail: string | null };
    };
    expect(initialWedding.id).toBe(weddingAId);
    expect(initialWedding.location.city).toBe('Florence');
    expect(initialWedding.settings.isPublic).toBe(false);

    const viewerPatch = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
      body: JSON.stringify({ city: 'Rome' }),
    });
    expect(viewerPatch.status).toBe(403);

    // 4. Planner can update general settings (city, guestCapacity), but CANNOT toggle owner-only isPublic or replyToEmail
    const plannerOk = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerACookie, 'X-CSRF-Token': plannerACsrf },
      body: JSON.stringify({ city: 'Siena', guestCapacity: 140 }),
    });
    expect(plannerOk.status).toBe(200);
    const plannerBody = (await plannerOk.json()) as { wedding: { location: { city: string }; settings: { guestCapacity: number } } };
    expect(plannerBody.wedding.location.city).toBe('Siena');
    expect(plannerBody.wedding.settings.guestCapacity).toBe(140);

    const plannerPrivacyDenied = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerACookie, 'X-CSRF-Token': plannerACsrf },
      body: JSON.stringify({ isPublic: true }),
    });
    expect(plannerPrivacyDenied.status).toBe(403);

    const plannerReplyToDenied = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: plannerACookie, 'X-CSRF-Token': plannerACsrf },
      body: JSON.stringify({ replyToEmail: 'hijack@example.test' }),
    });
    expect(plannerReplyToDenied.status).toBe(403);

    // 5. Invalid validation rejected with 400
    const badCap = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ guestCapacity: 0 }),
    });
    expect(badCap.status).toBe(400);

    const badTz = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ timeZone: 'Invalid/Zone' }),
    });
    expect(badTz.status).toBe(400);

    // 6. Owner updates owner-only isPublic + replyToEmail + capacity + timezone
    const ownerUpdate = await fetch(`${worker.baseUrl}/api/v1/wedding/settings`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        city: 'Lucca',
        guestCapacity: 165,
        isPublic: true,
        replyToEmail: 'rsvp-private@example.test',
      }),
    });
    expect(ownerUpdate.status).toBe(200);
    const ownerUpdated = (await ownerUpdate.json()) as {
      wedding: { location: { city: string }; settings: { isPublic: boolean; guestCapacity: number; replyToEmail: string } };
    };
    expect(ownerUpdated.wedding.location.city).toBe('Lucca');
    expect(ownerUpdated.wedding.settings.isPublic).toBe(true);
    expect(ownerUpdated.wedding.settings.guestCapacity).toBe(165);
    expect(ownerUpdated.wedding.settings.replyToEmail).toBe('rsvp-private@example.test');

    // 7. Public endpoint now returns 200 with safe public fields ONLY — ZERO private settings leaked!
    const pubRes = await fetch(`${worker.baseUrl}/api/v1/public/weddings/${weddingASlug}`, { headers: { Origin: ORIGIN } });
    expect(pubRes.status).toBe(200);
    const pubText = await pubRes.text();
    expect(pubText).toContain('Lucca');
    expect(pubText).not.toContain('rsvp-private@example.test');
    expect(pubText).not.toContain('guestCapacity');
    expect(pubText).not.toContain('replyToEmail');
    expect(pubText).not.toContain('retentionDaysAfterWedding');

    // 8. Verify persistence across a brand-new Owner login + MFA cycle
    const pre = await getPreLoginCsrf();
    const freshLogin = await fetch(`${worker.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: pre.cookieHeader, 'X-CSRF-Token': pre.csrfToken },
      body: JSON.stringify({ email: ownerAEmail, password: ownerAPassword }),
    });
    expect(freshLogin.status).toBe(200);
    const flBody = (await freshLogin.json()) as { csrfToken: string };
    const flCookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(freshLogin, DEV_SESSION_COOKIE_NAME)!}`;

    const chalRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/challenge`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: flCookie, 'X-CSRF-Token': flBody.csrfToken },
      body: JSON.stringify({ factorId: ownerAFactorId }),
    });
    const chalBody = (await chalRes.json()) as { challengeId: string };
    const verifyRes = await fetch(`${worker.baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: flCookie, 'X-CSRF-Token': flBody.csrfToken },
      body: JSON.stringify({
        factorId: ownerAFactorId,
        challengeId: chalBody.challengeId,
        code: generateTotpCode(ownerATotpSecret),
      }),
    });
    expect(verifyRes.status).toBe(200);
    const freshAal2Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME)!}`;

    const persistedRes = await fetch(`${worker.baseUrl}/api/v1/wedding`, {
      headers: { Origin: ORIGIN, Cookie: freshAal2Cookie },
    });
    expect(persistedRes.status).toBe(200);
    const persisted = (await persistedRes.json()) as { location: { city: string }; settings: { guestCapacity: number } };
    expect(persisted.location.city).toBe('Lucca');
    expect(persisted.settings.guestCapacity).toBe(165);
  });

  it('supports guest creation, duplicate detection, search/filter/pagination, edits, soft-archive/restore, and audit history', async () => {
    // 1. Create a household with two guests atomically
    const createRes = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Bellini Family', salutation: 'Sofia & Matteo', tags: ['family', 'milan'] },
        plusOneAllowed: false,
        guests: [
          { firstName: 'Sofia', lastName: 'Bellini', email: 'sofia@example.test', ageGroup: 'adult', dietaryNotes: 'Nut allergy' },
          { firstName: 'Matteo', lastName: 'Bellini', email: 'matteo@example.test', ageGroup: 'adult', notes: 'Arriving Friday' },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      household: { id: string; seatsAllocated: number; tags: string[] };
      guests: Array<{ id: string; firstName: string; isPrimary: boolean; dietaryNotes?: string }>;
    };
    household1Id = created.household.id;
    guest1Id = created.guests[0]!.id;
    guest2Id = created.guests[1]!.id;
    expect(created.household.seatsAllocated).toBe(2);
    expect(created.household.tags).toEqual(['family', 'milan']);
    expect(created.guests[0]!.isPrimary).toBe(true);
    expect(created.guests[1]!.isPrimary).toBe(false);

    // 2. Duplicate detection returns 409 CONFLICT with fieldErrors
    const dupeRes = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Bellini Duplicate' },
        plusOneAllowed: false,
        guests: [{ firstName: 'Sofia', lastName: 'Bellini', ageGroup: 'adult' }],
      }),
    });
    expect(dupeRes.status).toBe(409);
    const dupeBody = (await dupeRes.json()) as { code: string; fieldErrors?: Record<string, string> };
    expect(dupeBody.code).toBe('CONFLICT');
    expect(dupeBody.fieldErrors?.['guest.0']).toBeTruthy();

    // 3. Edit guest details + dietary notes
    const editRes = await fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ phone: '+39 055 555 0101', dietaryNotes: 'Severe tree nut allergy' }),
    });
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as { phone?: string; dietaryNotes?: string };
    expect(edited.phone).toBe('+39 055 555 0101');
    expect(edited.dietaryNotes).toBe('Severe tree nut allergy');

    // 4. Search, tag filter & pagination headers
    const searchRes = await fetch(`${worker.baseUrl}/api/v1/guests?q=Sofia&tag=milan&page=1&pageSize=1`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(searchRes.status).toBe(200);
    expect(searchRes.headers.get('X-Total-Count')).toBe('1');
    const searchRows = (await searchRes.json()) as Array<{
      guest: { id: string; dietaryNotes?: string };
      invitation: { token: string };
    }>;
    expect(searchRows).toHaveLength(1);
    expect(searchRows[0]!.guest.id).toBe(guest1Id);
    expect(searchRows[0]!.guest.dietaryNotes).toBe('Severe tree nut allergy');
    // Invitation credential columns are never returned in Phase 4A
    expect(searchRows[0]!.invitation.token).toBe('');

    // 5. Viewer can read guests, but is denied mutations (403)
    const viewerList = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      headers: { Origin: ORIGIN, Cookie: viewerACookie },
    });
    expect(viewerList.status).toBe(200);

    const viewerEdit = await fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: viewerACookie, 'X-CSRF-Token': viewerACsrf },
      body: JSON.stringify({ firstName: 'Tampered' }),
    });
    expect(viewerEdit.status).toBe(403);

    // 6. Soft-archive guest 1 -> guest 2 auto-promoted to primary, then restore guest 1
    const archRes = await fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}/archive`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(archRes.status).toBe(200);

    const activeAfterArch = await fetch(`${worker.baseUrl}/api/v1/guests?archived=false`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    const activeRows = (await activeAfterArch.json()) as Array<{ guest: { id: string; isPrimary: boolean } }>;
    expect(activeRows.map((r) => r.guest.id)).toEqual([guest2Id]);
    expect(activeRows[0]!.guest.isPrimary).toBe(true);

    const restRes = await fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}/restore`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
    });
    expect(restRes.status).toBe(200);

    // 7. Audit history records create, update, archive, restore
    const histRes = await fetch(`${worker.baseUrl}/api/v1/households/${household1Id}/history`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(histRes.status).toBe(200);
    const events = (await histRes.json()) as Array<{ type: string }>;
    const types = events.map((e) => e.type);
    expect(types).toContain('guest.created');
    expect(types).toContain('guest.updated');
    expect(types).toContain('guest.archived');
    expect(types).toContain('guest.restored');
  });

  it('supports household CRUD, guest moves, split-to-new-household, and concurrent opposite-direction moves without deadlocks', async () => {
    // 1. Create a standalone household
    const hhRes = await fetch(`${worker.baseUrl}/api/v1/households`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ name: 'Conti Household', salutation: 'Friends from Rome', plusOneAllowed: true, tags: ['friends'] }),
    });
    expect(hhRes.status).toBe(201);
    const hh2 = (await hhRes.json()) as { id: string; plusOneAllowed: boolean; seatsAllocated: number };
    household2Id = hh2.id;
    expect(hh2.plusOneAllowed).toBe(true);

    // 2. Add a guest directly to Household 2
    const addToHh2 = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        household: { kind: 'existing', householdId: household2Id },
        plusOneAllowed: true,
        guests: [{ firstName: 'Giulia', lastName: 'Conti', ageGroup: 'adult' }],
      }),
    });
    expect(addToHh2.status).toBe(201);
    const addedHh2 = (await addToHh2.json()) as { guests: Array<{ id: string }> };
    const guest3Id = addedHh2.guests[0]!.id;

    // 3. Edit household metadata + toggle plus-one via PUT /plus-one
    const patchHh = await fetch(`${worker.baseUrl}/api/v1/households/${household2Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ salutation: 'Giulia & Guest', tags: ['friends', 'vip'] }),
    });
    expect(patchHh.status).toBe(200);

    const togglePlusOne = await fetch(`${worker.baseUrl}/api/v1/households/${household2Id}/plus-one`, {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({ allowed: false }),
    });
    expect(togglePlusOne.status).toBe(200);
    const toggledHh = (await togglePlusOne.json()) as { plusOneAllowed: boolean; seatsAllocated: number };
    expect(toggledHh.plusOneAllowed).toBe(false);
    expect(toggledHh.seatsAllocated).toBe(1);

    // 4. Concurrent opposite-direction moves:
    //    Move guest1 (Household 1 -> Household 2) AND guest3 (Household 2 -> Household 1) in parallel!
    //    Deterministic UUID lock ordering in `move_guest_to_household` prevents PostgreSQL deadlocks.
    const [move1, move2] = await Promise.all([
      fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}/household`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ targetHouseholdId: household2Id }),
      }),
      fetch(`${worker.baseUrl}/api/v1/guests/${guest3Id}/household`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
        body: JSON.stringify({ targetHouseholdId: household1Id }),
      }),
    ]);
    expect(move1.status).toBe(200);
    expect(move2.status).toBe(200);

    // Verify exact final seat counts & memberships after concurrent swaps
    const householdsRes = await fetch(`${worker.baseUrl}/api/v1/households`, {
      headers: { Origin: ORIGIN, Cookie: ownerACookie },
    });
    expect(householdsRes.status).toBe(200);
    const households = (await householdsRes.json()) as Array<{ id: string; activeGuestCount: number; seatsAllocated: number }>;
    const finalH1 = households.find((h) => h.id === household1Id)!;
    const finalH2 = households.find((h) => h.id === household2Id)!;
    // Household 1 now has guest2 + guest3 (2 guests, 2 seats); Household 2 has guest1 (1 guest, 1 seat)
    expect(finalH1.activeGuestCount).toBe(2);
    expect(finalH1.seatsAllocated).toBe(2);
    expect(finalH2.activeGuestCount).toBe(1);
    expect(finalH2.seatsAllocated).toBe(1);

    // 5. Split guest3 out of Household 1 into a brand-new standalone household
    const splitRes = await fetch(`${worker.baseUrl}/api/v1/guests/${guest3Id}/household`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerACookie, 'X-CSRF-Token': ownerACsrf },
      body: JSON.stringify({
        splitToNewHousehold: { name: 'Giulia Solo Household', salutation: 'Giulia', tags: ['solo'] },
      }),
    });
    expect(splitRes.status).toBe(200);
    const splitBody = (await splitRes.json()) as {
      guest: { householdId: string; isPrimary: boolean };
      targetHousehold: { name: string; seatsAllocated: number };
    };
    expect(splitBody.targetHousehold.name).toBe('Giulia Solo Household');
    expect(splitBody.targetHousehold.seatsAllocated).toBe(1);
    expect(splitBody.guest.isPrimary).toBe(true);
  });

  it('strictly isolates Wedding B from Wedding A across all guest, household, and settings endpoints', async () => {
    // Owner B's wedding returns Wedding B only
    const wedBRes = await fetch(`${worker.baseUrl}/api/v1/wedding`, {
      headers: { Origin: ORIGIN, Cookie: ownerBCookie },
    });
    expect(wedBRes.status).toBe(200);
    const wedB = (await wedBRes.json()) as { id: string; location: { city: string } };
    expect(wedB.id).toBe(weddingBId);
    expect(wedB.location.city).toBe('Chicago');

    // Owner B sees 0 guests and 0 households from Wedding A
    const guestsBRes = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      headers: { Origin: ORIGIN, Cookie: ownerBCookie },
    });
    expect(guestsBRes.status).toBe(200);
    expect(await guestsBRes.json()).toEqual([]);

    const hhBRes = await fetch(`${worker.baseUrl}/api/v1/households`, {
      headers: { Origin: ORIGIN, Cookie: ownerBCookie },
    });
    expect(hhBRes.status).toBe(200);
    expect(await hhBRes.json()).toEqual([]);

    // Owner B cannot mutate or read Wedding A's guest or household IDs
    const crossEditGuest = await fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
      body: JSON.stringify({ firstName: 'CrossTenant' }),
    });
    expect([403, 404]).toContain(crossEditGuest.status);

    const crossArchiveGuest = await fetch(`${worker.baseUrl}/api/v1/guests/${guest1Id}/archive`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
    });
    expect([403, 404]).toContain(crossArchiveGuest.status);

    const crossPatchHh = await fetch(`${worker.baseUrl}/api/v1/households/${household1Id}`, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect([403, 404]).toContain(crossPatchHh.status);

    const crossHistory = await fetch(`${worker.baseUrl}/api/v1/households/${household1Id}/history`, {
      headers: { Origin: ORIGIN, Cookie: ownerBCookie },
    });
    expect([403, 404]).toContain(crossHistory.status);

    // Owner B creates a guest in Wedding B, then tries to move it into Wedding A's household -> denied!
    const createB = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
      body: JSON.stringify({
        household: { kind: 'new', name: 'Patel Family' },
        plusOneAllowed: false,
        guests: [{ firstName: 'Priya', lastName: 'Patel', ageGroup: 'adult' }],
      }),
    });
    expect(createB.status).toBe(201);
    const createdB = (await createB.json()) as { guests: Array<{ id: string }> };

    const crossMove = await fetch(`${worker.baseUrl}/api/v1/guests/${createdB.guests[0]!.id}/household`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: ownerBCookie, 'X-CSRF-Token': ownerBCsrf },
      body: JSON.stringify({ targetHouseholdId: household1Id }),
    });
    expect([403, 404]).toContain(crossMove.status);
  });
});
