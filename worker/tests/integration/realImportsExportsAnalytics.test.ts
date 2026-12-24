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
 * Real End-to-End Phase 6D Guest Imports, Secure Data Exports, Dashboard
 * Analytics & Concurrency Suite (real Cloudflare `workerd` + local Supabase).
 */
describe('Real Phase 6D Guest Imports, Secure Data Exports, Analytics & Concurrency (workerd + Supabase)', () => {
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
  let guestSessionCookie = '';

  let existingHouseholdAId = '';
  let existingHouseholdBId = '';
  let mealOptionId = '';
  let tableAId = '';

  async function api(
    path: string,
    opts: {
      method?: string;
      cookie?: string;
      csrf?: string;
      extraHeaders?: Record<string, string>;
      body?: unknown;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Origin: ORIGIN,
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.csrf ? { 'X-CSRF-Token': opts.csrf } : {}),
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.extraHeaders ?? {}),
    };
    return fetch(`${worker.baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  }

  async function enrollAndLoginAal2(email: string, password: string): Promise<{ cookie: string; csrf: string }> {
    const csrfRes = await api('/api/v1/auth/csrf');
    const preCookie = extractSetCookieValue(csrfRes, DEV_PRE_CSRF_COOKIE_NAME)!;
    const preCsrf = ((await csrfRes.json()) as { csrfToken: string }).csrfToken;

    const loginRes = await api('/api/v1/auth/login', {
      method: 'POST',
      cookie: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie}`,
      csrf: preCsrf,
      body: { email, password },
    });
    expect(loginRes.status).toBe(200);
    const aal1SessCookie = extractSetCookieValue(loginRes, DEV_SESSION_COOKIE_NAME)!;
    const loginJson = (await loginRes.json()) as { csrfToken: string };

    const enrollRes = await api('/api/v1/auth/mfa/enroll', {
      method: 'POST',
      cookie: `${DEV_SESSION_COOKIE_NAME}=${aal1SessCookie}`,
      csrf: loginJson.csrfToken,
      body: { friendlyName: 'Phase6D TOTP' },
    });
    expect([200, 201]).toContain(enrollRes.status);
    const enrollJson = (await enrollRes.json()) as { factorId: string; secret: string };

    const challengeRes = await api('/api/v1/auth/mfa/challenge', {
      method: 'POST',
      cookie: `${DEV_SESSION_COOKIE_NAME}=${aal1SessCookie}`,
      csrf: loginJson.csrfToken,
      body: { factorId: enrollJson.factorId },
    });
    expect(challengeRes.status).toBe(200);
    const challengeJson = (await challengeRes.json()) as { challengeId: string };

    const verifyRes = await api('/api/v1/auth/mfa/verify', {
      method: 'POST',
      cookie: `${DEV_SESSION_COOKIE_NAME}=${aal1SessCookie}`,
      csrf: loginJson.csrfToken,
      body: {
        factorId: enrollJson.factorId,
        challengeId: challengeJson.challengeId,
        code: generateTotpCode(enrollJson.secret),
      },
    });
    expect(verifyRes.status).toBe(200);
    const aal2SessCookie = extractSetCookieValue(verifyRes, DEV_SESSION_COOKIE_NAME)!;
    const verifyJson = (await verifyRes.json()) as { csrfToken: string };
    return {
      cookie: `${DEV_SESSION_COOKIE_NAME}=${aal2SessCookie}`,
      csrf: verifyJson.csrfToken,
    };
  }

  async function provisionOwnerAndActivate(
    email: string,
    password: string,
    name: string,
    slug: string,
  ): Promise<{ weddingId: string; userId: string; cookie: string; csrf: string }> {
    const prov = await provisionWeddingOwner(
      { supabaseUrl: supabase.API_URL, serviceRoleKey: supabase.SERVICE_ROLE_KEY },
      {
        slug,
        partnerOneFirstName: 'Alex',
        partnerOneLastName: 'One',
        partnerTwoFirstName: 'Isa',
        partnerTwoLastName: 'Two',
        city: 'Siena',
        region: 'Tuscany',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-06-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-06-15T23:59:00+02:00',
        ownerEmail: email,
        ownerName: name,
        siteOrigin: ORIGIN,
        idempotencyKey: `p6d-${slug}-${Date.now()}`,
      },
    );
    cleanupWeddingIds.push(prov.weddingId);
    cleanupUserIds.push(prov.ownerUserId);

    const mail = await waitForMailpitMessage(supabase.MAILPIT_URL, email, 'invited');
    const inviteToken = extractQueryParamFromEmail(mail, 'invite')!;
    const tokenHash = extractQueryParamFromEmail(mail, 'token_hash')!;

    const csrfRes = await api('/api/v1/auth/csrf');
    const preCookie = extractSetCookieValue(csrfRes, DEV_PRE_CSRF_COOKIE_NAME)!;
    const preCsrf = ((await csrfRes.json()) as { csrfToken: string }).csrfToken;

    const actRes = await api('/api/v1/auth/activate', {
      method: 'POST',
      cookie: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie}`,
      csrf: preCsrf,
      body: { inviteToken, tokenHash, fullName: name, password, accept: true },
    });
    expect(actRes.status).toBe(200);

    const aal2 = await enrollAndLoginAal2(email, password);
    return { weddingId: prov.weddingId, userId: prov.ownerUserId, ...aal2 };
  }

  async function createRoleMember(
    weddingId: string,
    email: string,
    password: string,
    fullName: string,
    role: 'coordinator' | 'viewer',
  ): Promise<{ cookie: string; csrf: string; userId: string }> {
    const { data, error } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (error || !data.user) throw new Error(`Failed creating ${role}: ${error?.message}`);
    cleanupUserIds.push(data.user.id);

    const { error: memErr } = await adminClient.from('wedding_members').insert({
      wedding_id: weddingId,
      user_id: data.user.id,
      role,
      status: 'active',
    });
    if (memErr) throw new Error(`Failed adding ${role} membership: ${memErr.message}`);

    const aal2 = await enrollAndLoginAal2(email, password);
    return { ...aal2, userId: data.user.id };
  }

  beforeAll(async () => {
    supabase = readLocalSupabaseStatus();
    adminClient = createClient(supabase.API_URL, supabase.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    worker = await startLocalWorker(8803, {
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
      MAX_BODY_BYTES: '131072',
      INVITATION_DEFAULT_VALIDITY_DAYS: '180',
      GUEST_SESSION_TTL_SECONDS: '86400',
      SESSION_IDLE_TIMEOUT_SECONDS: '1800',
      SESSION_ABSOLUTE_LIFETIME_SECONDS: '43200',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '40',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });
    await clearMailpitMessages(supabase.MAILPIT_URL);

    const nonce = randomBytes(3).toString('hex');
    const ownerA = await provisionOwnerAndActivate(
      `p6d.ownera.${nonce}@example.test`,
      'Phase6DOwnerA!2027',
      'Elena Owner',
      `p6d-a-${nonce}`,
    );
    weddingAId = ownerA.weddingId;
    ownerACookie = ownerA.cookie;
    ownerACsrf = ownerA.csrf;

    const ownerB = await provisionOwnerAndActivate(
      `p6d.ownerb.${nonce}@example.test`,
      'Phase6DOwnerB!2027',
      'Lucas Owner B',
      `p6d-b-${nonce}`,
    );
    weddingBId = ownerB.weddingId;
    ownerBCookie = ownerB.cookie;
    ownerBCsrf = ownerB.csrf;

    // Extend Wedding A RSVP deadlines & ensure a primary reception event exists
    await adminClient
      .from('wedding_settings')
      .update({
        rsvp_deadline: '2027-06-01T23:59:00+02:00',
        rsvp_editable_until: '2027-06-15T23:59:00+02:00',
      })
      .eq('wedding_id', weddingAId);
    const { data: evsA } = await adminClient.from('events').select('id').eq('wedding_id', weddingAId);
    if (!evsA || evsA.length === 0) {
      await adminClient.from('events').insert([
        {
          wedding_id: weddingAId,
          kind: 'reception',
          title: 'Dinner & Dancing',
          description: 'Reception',
          venue_ref: 'venue-main',
          starts_at: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          ends_at: new Date(Date.now() + 90 * 86_400_000 + 18_000_000).toISOString(),
          sort_order: 1,
        },
      ]);
    }

    const coord = await createRoleMember(
      weddingAId,
      `p6d.coord.${nonce}@example.test`,
      'Phase6DCoord!2027',
      'Marco Coordinator',
      'coordinator',
    );
    coordinatorACookie = coord.cookie;
    coordinatorACsrf = coord.csrf;

    const viewer = await createRoleMember(
      weddingAId,
      `p6d.viewer.${nonce}@example.test`,
      'Phase6DViewer!2027',
      'Giulia Viewer',
      'viewer',
    );
    viewerACookie = viewer.cookie;
    viewerACsrf = viewer.csrf;

    // AAL1 session (no MFA completion)
    const csrfRes = await api('/api/v1/auth/csrf');
    const preCookie = extractSetCookieValue(csrfRes, DEV_PRE_CSRF_COOKIE_NAME)!;
    const preCsrf = ((await csrfRes.json()) as { csrfToken: string }).csrfToken;
    const loginRes = await api('/api/v1/auth/login', {
      method: 'POST',
      cookie: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie}`,
      csrf: preCsrf,
      body: { email: `p6d.ownera.${nonce}@example.test`, password: 'Phase6DOwnerA!2027' },
    });
    aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(loginRes, DEV_SESSION_COOKIE_NAME)!}`;
    aal1Csrf = ((await loginRes.json()) as { csrfToken: string }).csrfToken;

    // Seed one existing household + meal + table on Wedding A and one household on Wedding B
    const createHhA = await api('/api/v1/guests', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        household: { kind: 'new', name: 'Existing Vance Family', tags: ['family'] },
        plusOneAllowed: true,
        guests: [
          {
            firstName: 'Eliza',
            lastName: 'Vance',
            email: 'eliza.vance@example.test',
            phone: '+44 7700 900111',
            ageGroup: 'adult',
            notes: '=1+1 formula note',
            rsvpStatus: 'pending',
          },
        ],
      },
    });
    expect(createHhA.status).toBe(201);
    const createdA = (await createHhA.json()) as { household: { id: string }; guests: Array<{ id: string }> };
    existingHouseholdAId = createdA.household.id;

    const createMeal = await api('/api/v1/meal-options', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { label: 'Tuscan Herb Chicken', description: 'Roasted', category: 'chicken', childrenOnly: false },
    });
    expect(createMeal.status).toBe(201);
    mealOptionId = ((await createMeal.json()) as { id: string }).id;

    const createTable = await api('/api/v1/tables', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { name: 'Cypress Table', capacity: 8, shape: 'round' },
    });
    expect(createTable.status).toBe(201);
    tableAId = ((await createTable.json()) as { id: string }).id;

    // Generate invitation, verify guest session, submit RSVP with song, private message & formula dietary note, and seat guest
    const invRes = await api('/api/v1/invitations', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { householdId: existingHouseholdAId },
    });
    expect(invRes.status).toBe(201);
    const invId = ((await invRes.json()) as { invitation: { id: string } }).invitation.id;
    const linkRes = await api(`/api/v1/invitations/${invId}/link`, {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
    });
    expect(linkRes.status).toBe(200);
    const inviteToken = new URL(((await linkRes.json()) as { url: string }).url).pathname.split('/').pop()!;

    const verifyGuest = await api('/api/v1/guest/invitations/verify', {
      method: 'POST',
      body: { token: inviteToken },
    });
    expect(verifyGuest.status).toBe(200);
    guestSessionCookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${extractSetCookieValue(verifyGuest, DEV_GUEST_SESSION_COOKIE_NAME)!}`;
    const guestCsrf = ((await verifyGuest.json()) as { guestCsrfToken: string }).guestCsrfToken;

    const rsvpRes = await api('/api/v1/guest/rsvp', {
      method: 'PUT',
      cookie: guestSessionCookie,
      extraHeaders: { 'X-Guest-CSRF-Token': guestCsrf, 'Idempotency-Key': `p6d-rsvp-${nonce}` },
      body: {
        responses: [
          {
            guestId: createdA.guests[0]!.id,
            attending: true,
            mealOptionId,
            dietaryRestrictions: "+CMD|'/C calc'!A0 Nut allergy",
          },
        ],
        plusOne: { fullName: 'Julian Guest', mealOptionId },
        song: { title: 'Volare', artist: 'Domenico Modugno' },
        message: 'Private Wedding A Message Only! =SUM(1,2)',
        confirmed: true,
      },
    });
    expect(rsvpRes.status).toBe(200);

    // Approve song & assign seat so DJ playlist and seating exports are populated
    const songsList = (await (await api('/api/v1/songs', { cookie: ownerACookie })).json()) as Array<{ id: string }>;
    await api(`/api/v1/songs/${songsList[0]!.id}`, {
      method: 'PATCH',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { moderationStatus: 'approved' },
    });
    await api(`/api/v1/seats/${createdA.guests[0]!.id}`, {
      method: 'PUT',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { tableId: tableAId },
    });

    // Wedding B household for cross-tenant testing
    const createHhB = await api('/api/v1/guests', {
      method: 'POST',
      cookie: ownerBCookie,
      csrf: ownerBCsrf,
      body: {
        household: { kind: 'new', name: 'Wedding B Private Family' },
        plusOneAllowed: false,
        guests: [{ firstName: 'Sofia', lastName: 'Rossi', ageGroup: 'adult', rsvpStatus: 'pending' }],
      },
    });
    expect(createHhB.status).toBe(201);
    existingHouseholdBId = ((await createHhB.json()) as { household: { id: string } }).household.id;
  }, 60_000);

  afterAll(async () => {
    if (worker) await worker.stop();
    if (adminClient) {
      for (const wid of cleanupWeddingIds) {
        await adminClient.from('import_jobs').delete().eq('wedding_id', wid);
        await adminClient.from('audit_logs').delete().eq('wedding_id', wid);
        await adminClient.from('seating_assignments').delete().eq('wedding_id', wid);
        await adminClient.from('seating_tables').delete().eq('wedding_id', wid);
        await adminClient.from('song_requests').delete().eq('wedding_id', wid);
        await adminClient.from('guest_messages').delete().eq('wedding_id', wid);
        await adminClient.from('meal_selections').delete().eq('wedding_id', wid);
        await adminClient.from('rsvps').delete().eq('wedding_id', wid);
        await adminClient.from('invitations').delete().eq('wedding_id', wid);
        await adminClient.from('guests').delete().eq('wedding_id', wid);
        await adminClient.from('households').delete().eq('wedding_id', wid);
        await adminClient.from('meal_options').delete().eq('wedding_id', wid);
        await adminClient.from('events').delete().eq('wedding_id', wid);
        await adminClient.from('wedding_settings').delete().eq('wedding_id', wid);
        await adminClient.from('website_content').delete().eq('wedding_id', wid);
        await adminClient.from('wedding_members').delete().eq('wedding_id', wid);
        await adminClient.from('weddings').delete().eq('id', wid);
      }
      for (const uid of cleanupUserIds) {
        await adminClient.auth.admin.deleteUser(uid);
      }
    }
  });

  it('1. Previews CSV without mutating DB, catches invalid/formula/duplicate rows, commits atomically & replays idempotently', async () => {
    // Template download
    const tplRes = await api('/api/v1/guests/import/template', { cookie: ownerACookie });
    expect(tplRes.status).toBe(200);
    expect(tplRes.headers.get('content-type')).toContain('text/csv');
    expect(tplRes.headers.get('cache-control')).toContain('no-store');
    const tplText = await tplRes.text();
    expect(tplText).toContain('Household,First name,Last name,Email,Phone,Child,Plus one,Tags,Notes');

    const beforeGuests = (await (await api('/api/v1/guests', { cookie: ownerACookie })).json()) as unknown[];
    const beforeInvs = (await (await api('/api/v1/invitations', { cookie: ownerACookie })).json()) as unknown[];

    const csvText = [
      'Household,First name,Last name,Email,Phone,Child,Plus one,Tags',
      'Delacroix Family,Mathilde,Delacroix,delacroix.home@example.test,+33 6 12 34 56 78,no,no,family; paris',
      'Delacroix Family,Léonie,Delacroix,delacroix.home@example.test,,yes,no,kids',
      'Existing Vance Family,Thomas,Vance,eliza.vance@example.test,,no,no,family',
      'Bad Formula HH,=CMD|calc,Inject,,,,,',
      'Bad Email HH,Nils,Ibsen,not-an-email,,,,',
    ].join('\r\n');

    const prevRes = await api('/api/v1/guests/import/preview', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { fileName: 'spring-list.csv', csvText },
    });
    if (prevRes.status !== 200) {
      throw new Error(`Preview failed ${prevRes.status}: ${await prevRes.text()}`);
    }
    expect(prevRes.status).toBe(200);
    const preview = (await prevRes.json()) as {
      previewId: string;
      snapshotFingerprint: string;
      summary: {
        totalRows: number;
        validRows: number;
        invalidRows: number;
        newHouseholds: number;
        existingHouseholdsMatched: number;
      };
      valid: Array<{ line: number; row: Record<string, unknown> }>;
      invalid: Array<{ line: number; errors: string[] }>;
      duplicates: Array<{ line: number; kind: string; severity: string }>;
    };

    expect(preview.summary.totalRows).toBe(5);
    expect(preview.summary.validRows).toBe(3);
    expect(preview.summary.invalidRows).toBe(2);
    expect(preview.summary.newHouseholds).toBe(1);
    expect(preview.summary.existingHouseholdsMatched).toBe(1);
    // Shared email in Existing Vance Family flagged as info (allowed!)
    expect(preview.duplicates.some((d) => d.kind === 'shared_email' && d.severity === 'info')).toBe(true);

    // Preview MUST NOT create any guests or invitations
    const afterPrevGuests = (await (await api('/api/v1/guests', { cookie: ownerACookie })).json()) as unknown[];
    expect(afterPrevGuests.length).toBe(beforeGuests.length);

    // Commit valid rows with Idempotency-Key
    const idemKey = `p6d-commit-${randomBytes(6).toString('hex')}`;
    const commitRes = await api('/api/v1/guests/import/commit', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      extraHeaders: { 'Idempotency-Key': idemKey },
      body: {
        fileName: 'spring-list.csv',
        previewId: preview.previewId,
        expectedSnapshotFingerprint: preview.snapshotFingerprint,
        rows: preview.valid.map((v) => v.row),
        totalRows: 5,
        skippedRows: 0,
        failedRows: 2,
      },
    });
    expect(commitRes.status).toBe(201);
    const commitJson = (await commitRes.json()) as {
      importId: string;
      idempotentReplay: boolean;
      guestsCreated: number;
      householdsCreated: number;
      householdsReused: number;
    };
    expect(commitJson.idempotentReplay).toBe(false);
    expect(commitJson.guestsCreated).toBe(3);
    expect(commitJson.householdsCreated).toBe(1);
    expect(commitJson.householdsReused).toBe(1);

    // Verify guests persisted & ZERO new invitations auto-generated
    const afterCommitGuests = (await (await api('/api/v1/guests', { cookie: ownerACookie })).json()) as Array<{
      guest: { firstName: string; phone?: string };
    }>;
    expect(afterCommitGuests.length).toBe(beforeGuests.length + 3);
    expect(afterCommitGuests.some((g) => g.guest.firstName === 'Léonie')).toBe(true);
    expect(afterCommitGuests.some((g) => g.guest.phone === '+33 6 12 34 56 78')).toBe(true);
    const afterCommitInvs = (await (await api('/api/v1/invitations', { cookie: ownerACookie })).json()) as unknown[];
    expect(afterCommitInvs.length).toBe(beforeInvs.length);

    // Exact idempotent retry must return original outcome without duplicating guests
    const replayRes = await api('/api/v1/guests/import/commit', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      extraHeaders: { 'Idempotency-Key': idemKey },
      body: {
        fileName: 'spring-list.csv',
        previewId: preview.previewId,
        expectedSnapshotFingerprint: preview.snapshotFingerprint,
        rows: preview.valid.map((v) => v.row),
        totalRows: 5,
        skippedRows: 0,
        failedRows: 2,
      },
    });
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as { idempotentReplay: boolean; guestsCreated: number };
    expect(replayJson.idempotentReplay).toBe(true);
    expect(replayJson.guestsCreated).toBe(3);

    const afterReplayGuests = (await (await api('/api/v1/guests', { cookie: ownerACookie })).json()) as unknown[];
    expect(afterReplayGuests.length).toBe(beforeGuests.length + 3);

    // Import history endpoint reflects the run
    const histRes = await api('/api/v1/guests/imports', { cookie: ownerACookie });
    expect(histRes.status).toBe(200);
    const hist = (await histRes.json()) as Array<{ id: string; guestsCreated: number }>;
    expect(hist.some((h) => h.id === commitJson.importId && h.guestsCreated === 3)).toBe(true);
  });

  it('2. Generates formula-safe purpose-specific exports, enforces strict RBAC/tenant/guest-session boundaries & audits safely', async () => {
    // Owner downloads Guests CSV -> verifies UTF-8 BOM, headers, and formula neutralization
    const guestsCsvRes = await api('/api/v1/exports/guests?format=csv', { cookie: ownerACookie });
    expect(guestsCsvRes.status).toBe(200);
    expect(guestsCsvRes.headers.get('content-type')).toContain('text/csv');
    expect(guestsCsvRes.headers.get('content-disposition')).toContain('attachment; filename="');
    expect(guestsCsvRes.headers.get('cache-control')).toContain('no-store');
    const guestsCsvBytes = new Uint8Array(await guestsCsvRes.arrayBuffer());
    // UTF-8 BOM (0xEF 0xBB 0xBF) verified at byte level
    expect(Array.from(guestsCsvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const guestsCsv = new TextDecoder('utf-8').decode(guestsCsvBytes);
    expect(guestsCsv).toContain("'=1+1 formula note");
    expect(guestsCsv).toContain("'+CMD|'/C calc'!A0 Nut allergy");
    expect(guestsCsv).not.toContain('Wedding B Private Family');

    // Invitations CSV -> ZERO raw tokens or URLs
    const invCsv = await (await api('/api/v1/exports/invitations?format=csv', { cookie: ownerACookie })).text();
    expect(invCsv).toContain('Existing Vance Family');
    expect(invCsv).not.toContain('/invite/');

    // DJ Playlist CSV -> ZERO guest PII (no Eliza Vance or email)
    const djCsv = await (await api('/api/v1/exports/dj_playlist?format=csv', { cookie: ownerACookie })).text();
    expect(djCsv).toContain('Volare,Domenico Modugno,1');
    expect(djCsv).not.toContain('Eliza');
    expect(djCsv).not.toContain('eliza.vance@example.test');

    // Private Messages CSV -> Owner allowed, formula neutralized, ZERO body leaked into audit_logs
    const msgCsvRes = await api('/api/v1/exports/messages?format=csv', { cookie: ownerACookie });
    expect(msgCsvRes.status).toBe(200);
    const msgCsv = await msgCsvRes.text();
    expect(msgCsv).toContain('Private Wedding A Message Only!');

    // Check audit_logs recorded data.exported WITHOUT message body
    const { data: exportAudits } = await adminClient
      .from('audit_logs')
      .select('event_type, summary, metadata')
      .eq('wedding_id', weddingAId)
      .eq('event_type', 'data.exported');
    expect((exportAudits ?? []).length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(exportAudits)).not.toContain('Private Wedding A Message Only!');

    // Coordinator: allowed meals/seating/dj_playlist, DENIED messages, guests, invitations & imports!
    expect((await api('/api/v1/exports/meals?format=csv', { cookie: coordinatorACookie })).status).toBe(200);
    expect((await api('/api/v1/exports/seating?format=csv', { cookie: coordinatorACookie })).status).toBe(200);
    expect((await api('/api/v1/exports/dj_playlist?format=csv', { cookie: coordinatorACookie })).status).toBe(200);
    expect((await api('/api/v1/exports/messages?format=csv', { cookie: coordinatorACookie })).status).toBe(403);
    expect((await api('/api/v1/exports/guests?format=csv', { cookie: coordinatorACookie })).status).toBe(403);
    expect((await api('/api/v1/exports/invitations?format=csv', { cookie: coordinatorACookie })).status).toBe(403);
    expect(
      (
        await api('/api/v1/guests/import/preview', {
          method: 'POST',
          cookie: coordinatorACookie,
          csrf: coordinatorACsrf,
          body: { fileName: 'c.csv', csvText: 'Household,First name,Last name\nA,B,C' },
        })
      ).status,
    ).toBe(403);

    // Viewer: denied ALL exports & imports
    expect((await api('/api/v1/exports/catalog', { cookie: viewerACookie })).status).toBe(403);
    expect((await api('/api/v1/exports/summary?format=csv', { cookie: viewerACookie })).status).toBe(403);
    expect((await api('/api/v1/guests/imports', { cookie: viewerACookie })).status).toBe(403);

    // AAL1 & Guest session: denied admin reports
    expect((await api('/api/v1/exports/summary?format=csv', { cookie: aal1Cookie })).status).toBe(403);
    expect((await api('/api/v1/exports/summary?format=csv', { cookie: guestSessionCookie })).status).toBe(401);
    expect((await api('/api/v1/dashboard/overview', { cookie: guestSessionCookie })).status).toBe(401);

    // Cross-wedding isolation: Wedding B Owner export contains ONLY Wedding B, and cross-wedding householdId import fails!
    const wbGuestsCsv = await (await api('/api/v1/exports/guests?format=csv', { cookie: ownerBCookie })).text();
    expect(wbGuestsCsv).toContain('Sofia Rossi');
    expect(wbGuestsCsv).not.toContain('Eliza Vance');

    const crossHhImport = await api('/api/v1/guests/import/commit', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        rows: [{ householdId: existingHouseholdBId, householdName: 'Cross HH', firstName: 'Sneaky', lastName: 'Guest' }],
      },
    });
    expect(crossHhImport.status).toBe(403);
  });

  it('3. Serves mathematically consistent Dashboard Analytics matching module pages & permission-filtered Activity', async () => {
    const [ovRes, mealRes, seatRes, songRes] = await Promise.all([
      api('/api/v1/dashboard/overview', { cookie: ownerACookie }),
      api('/api/v1/meals/summary', { cookie: ownerACookie }),
      api('/api/v1/seating/plan', { cookie: ownerACookie }),
      api('/api/v1/songs/summary', { cookie: ownerACookie }),
    ]);

    expect(ovRes.status).toBe(200);
    const overview = (await ovRes.json()) as {
      stats: { attending: number; mealsSelected: number; responseRate: number };
      analytics: {
        timeZone: string;
        attendance: { attending: number; confirmedPlusOnes: number; responseRate: number; acceptanceRate: number };
        meals: { confirmedAttendees: number; selected: number; missingSelections: number };
        seating: { seatedAttendees: number; unassignedAttendees: number; tableCount: number };
        songsAndMessages: {
          totalSongRequests: number;
          approvedPlaylistCount: number;
          messageCount: number | null;
          privateMessagesAuthorized: boolean;
        };
        progress: { rsvpCompletionPct: number; mealsSelectedPct: number; seatingAssignedPct: number };
      };
    };
    const meals = (await mealRes.json()) as { confirmedAttendees: number; attendingWithMeal: number; missingSelections: number };
    const seating = (await seatRes.json()) as {
      statistics: { seatedAttendees: number; unassignedAttendees: number; tableCount: number };
    };
    const songs = (await songRes.json()) as { statistics: { totalRequests: number; approvedPlaylistCount: number } };

    // Exact cross-module consistency
    expect(overview.analytics.meals.confirmedAttendees).toBe(meals.confirmedAttendees);
    expect(overview.analytics.meals.selected).toBe(meals.attendingWithMeal);
    expect(overview.analytics.meals.missingSelections).toBe(meals.missingSelections);
    expect(overview.analytics.seating.seatedAttendees).toBe(seating.statistics.seatedAttendees);
    expect(overview.analytics.seating.unassignedAttendees).toBe(seating.statistics.unassignedAttendees);
    expect(overview.analytics.seating.tableCount).toBe(seating.statistics.tableCount);
    expect(overview.analytics.songsAndMessages.totalSongRequests).toBe(songs.statistics.totalRequests);
    expect(overview.analytics.songsAndMessages.approvedPlaylistCount).toBe(songs.statistics.approvedPlaylistCount);
    expect(overview.analytics.songsAndMessages.privateMessagesAuthorized).toBe(true);
    expect(overview.analytics.songsAndMessages.messageCount).toBe(1);
    expect(Number.isFinite(overview.analytics.attendance.responseRate)).toBe(true);

    // Coordinator & Viewer overview MUST redact private message counts (`null`)
    const viewerOv = (await (await api('/api/v1/dashboard/overview', { cookie: viewerACookie })).json()) as {
      analytics: { songsAndMessages: { messageCount: number | null; privateMessagesAuthorized: boolean } };
    };
    expect(viewerOv.analytics.songsAndMessages.privateMessagesAuthorized).toBe(false);
    expect(viewerOv.analytics.songsAndMessages.messageCount).toBeNull();

    // Activity endpoint filters `data.exported` out for Viewer while showing planning events
    const viewerAct = (await (await api('/api/v1/dashboard/activity?limit=30', { cookie: viewerACookie })).json()) as Array<{
      type: string;
    }>;
    expect(viewerAct.some((e) => e.type === 'data.exported')).toBe(false);
    expect(viewerAct.some((e) => e.type.startsWith('message.'))).toBe(false);
    expect(viewerAct.some((e) => e.type.startsWith('mfa.'))).toBe(false);
  });

  it('4. Rejects stale previews after guest mutations and serializes real concurrent overlapping imports safely', async () => {
    // Step A: Stale preview rejection
    const prevRes = await api('/api/v1/guests/import/preview', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        fileName: 'stale-test.csv',
        rows: [{ householdName: 'Stale Check HH', firstName: 'Clara', lastName: 'Bianchi' }],
      },
    });
    if (prevRes.status !== 200) {
      throw new Error(`Preview failed ${prevRes.status}: ${await prevRes.text()}`);
    }
    expect(prevRes.status).toBe(200);
    const preview = (await prevRes.json()) as {
      previewId: string;
      snapshotFingerprint: string;
      valid: Array<{ row: Record<string, unknown> }>;
    };

    // Mutate guest list after preview
    const mutateRes = await api('/api/v1/guests', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        household: { kind: 'new', name: 'Intervening HH' },
        plusOneAllowed: false,
        guests: [{ firstName: 'Marco', lastName: 'Neri', ageGroup: 'adult', rsvpStatus: 'pending' }],
      },
    });
    expect(mutateRes.status).toBe(201);

    // Committing with stale preview MUST fail with 409 CONFLICT
    const staleCommit = await api('/api/v1/guests/import/commit', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        fileName: 'stale-test.csv',
        previewId: preview.previewId,
        expectedSnapshotFingerprint: preview.snapshotFingerprint,
        rows: preview.valid.map((v) => v.row),
      },
    });
    expect(staleCommit.status).toBe(409);

    // Step B: Real 4-way simultaneous overlapping import race (2 different idempotency keys targeting same guest/household!)
    const raceRow = { householdName: 'Concurrent Race HH', firstName: 'Bianca', lastName: 'Moretti' };
    const sharedIdemKey = `p6d-race-same-${randomBytes(5).toString('hex')}`;
    const otherIdemKey = `p6d-race-diff-${randomBytes(5).toString('hex')}`;

    const raceResults = await Promise.all([
      api('/api/v1/guests/import/commit', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        extraHeaders: { 'Idempotency-Key': sharedIdemKey },
        body: { fileName: 'race1.csv', rows: [raceRow] },
      }),
      api('/api/v1/guests/import/commit', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        extraHeaders: { 'Idempotency-Key': sharedIdemKey },
        body: { fileName: 'race1.csv', rows: [raceRow] },
      }),
      api('/api/v1/guests/import/commit', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        extraHeaders: { 'Idempotency-Key': otherIdemKey },
        body: { fileName: 'race2.csv', rows: [raceRow] },
      }),
    ]);

    const statuses = raceResults.map((r) => r.status).sort();
    // Shared key gets 1x 201 + 1x 200 (idempotent replay) OR 201 + 200 + 409; distinct overlapping key gets 409!
    expect(statuses.every((s) => [200, 201, 409].includes(s))).toBe(true);
    expect(statuses).toContain(409);

    // Exactly ONE "Bianca Moretti" exists in PostgreSQL (zero duplicates!)
    const { data: raceGuests } = await adminClient
      .from('guests')
      .select('id')
      .eq('wedding_id', weddingAId)
      .eq('first_name', 'Bianca')
      .eq('last_name', 'Moretti');
    expect((raceGuests ?? []).length).toBe(1);
  });
});
