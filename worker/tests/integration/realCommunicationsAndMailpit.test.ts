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
import { signSvixWebhookPayload } from '../../services/resendWebhook';
import {
  clearMailpitMessages,
  extractQueryParamFromEmail,
  generateTotpCode,
  waitForMailpitMessage,
} from '../helpers/totpAndMailpit';
import {
  resolveConfiguredLocalMailpitSmtpPort,
  startLocalWorker,
  type RunningWorker,
} from '../helpers/wranglerHarness';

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

async function listMailpitMessages(mailpitBaseUrl: string): Promise<Array<{ ID: string; Subject?: string; To?: Array<{ Address?: string }> }>> {
  const res = await fetch(`${mailpitBaseUrl}/api/v1/messages?limit=100`);
  if (!res.ok) return [];
  const data = (await res.json()) as { messages?: Array<{ ID: string; Subject?: string; To?: Array<{ Address?: string }> }> };
  return data.messages ?? [];
}

const ORIGIN = 'http://127.0.0.1:5173';
const LOCAL_WEBHOOK_SECRET = `whsec_${randomBytes(24).toString('base64')}`;

/**
 * Real End-to-End Phase 7A Transactional Email Outbox, Local Mailpit SMTP,
 * Signed Resend Webhooks, Scheduling, Suppression & Concurrent Dispatch Suite
 * (real Cloudflare `workerd` + local Supabase + real local Mailpit).
 */
describe('Real Phase 7A Transactional Email Infrastructure, Mailpit Capture, Webhooks & Concurrency (workerd + Supabase)', () => {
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

  let hh1Id = '';
  let hh2Id = '';
  let hh3Id = '';
  let guest1Id = '';
  let inv1Id = '';
  let inv2Id = '';
  let mealOptionId = '';
  let guestSessionCookie = '';
  let guestCsrfToken = '';

  const hh1Email = 'p7a.household1@example.test';
  const hh2Email = 'p7a.household2@example.test';
  const hh3Email = 'p7a.household3@example.test';

  async function api(
    path: string,
    opts: {
      method?: string;
      cookie?: string;
      csrf?: string;
      origin?: string | null;
      extraHeaders?: Record<string, string>;
      body?: unknown;
      rawBody?: string;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      ...(opts.origin === null ? {} : { Origin: opts.origin ?? ORIGIN }),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.csrf ? { 'X-CSRF-Token': opts.csrf } : {}),
      ...(opts.body !== undefined || opts.rawBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.extraHeaders ?? {}),
    };
    return fetch(`${worker.baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.rawBody !== undefined ? opts.rawBody : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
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
      body: { friendlyName: 'Phase 7A Test TOTP' },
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

  async function provisionAndActivateOwner(
    slug: string,
    email: string,
    name: string,
    password: string,
  ): Promise<{ weddingId: string; userId: string; cookie: string; csrf: string }> {
    const prov = await provisionWeddingOwner(
      {
        supabaseUrl: supabase.API_URL,
        serviceRoleKey: supabase.SERVICE_ROLE_KEY,
        appEnv: 'local',
      },
      {
        slug,
        partnerOneFirstName: 'Alexander',
        partnerOneLastName: 'Bennett',
        partnerTwoFirstName: 'Isabelle',
        partnerTwoLastName: 'Laurent',
        city: 'Lake Como',
        region: 'Lombardy',
        country: 'Italy',
        timeZone: 'Europe/Rome',
        timeZoneLabel: 'CEST',
        rsvpDeadlineIso: '2027-08-01T23:59:00+02:00',
        rsvpEditableUntilIso: '2027-08-15T23:59:00+02:00',
        ownerEmail: email,
        ownerName: name,
        siteOrigin: ORIGIN,
        idempotencyKey: `p7a-${slug}-${Date.now()}`,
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

    worker = await startLocalWorker(8804, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: supabase.SERVICE_ROLE_KEY,
      TRUSTED_ORIGINS: ORIGIN,
      PUBLIC_APP_ORIGIN: ORIGIN,
      LOG_LEVEL: 'warn',
      RATE_LIMIT_MAX_REQUESTS: '500',
      LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '40',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      SESSION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
      SESSION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      INVITATION_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
      INVITATION_ENCRYPTION_CURRENT_KEY_VERSION: '1',
      CSRF_SIGNING_SECRET: randomBytes(32).toString('base64url'),
      BFF_SESSION_DB_KEY: signLocalRoleJwt('bff_session_manager', supabase.JWT_SECRET),
      GUEST_ACCESS_DB_KEY: signLocalRoleJwt('guest_access_manager', supabase.JWT_SECRET),
      EMAIL_DISPATCH_DB_KEY: signLocalRoleJwt('email_dispatch_manager', supabase.JWT_SECRET),
      EMAIL_PROVIDER: 'local_mailpit',
      EMAIL_FROM_ADDRESS: 'invitations@alexanderandisabelle.example',
      EMAIL_FROM_NAME: 'Alexander & Isabelle',
      EMAIL_REPLY_TO_POLICY: 'wedding_contact',
      RESEND_WEBHOOK_SECRET: LOCAL_WEBHOOK_SECRET,
      MAILPIT_SMTP_HOST: '127.0.0.1',
      MAILPIT_SMTP_PORT: String(resolveConfiguredLocalMailpitSmtpPort()),
    });

    await clearMailpitMessages(supabase.MAILPIT_URL);
    const suffix = randomBytes(4).toString('hex');

    const ownerA = await provisionAndActivateOwner(
      `p7a-comm-a-${suffix}`,
      `owner.p7a.a.${suffix}@example.test`,
      'Phase 7A Owner A',
      'Phase7A-OwnerA!2027',
    );
    weddingAId = ownerA.weddingId;
    ownerACookie = ownerA.cookie;
    ownerACsrf = ownerA.csrf;

    const ownerB = await provisionAndActivateOwner(
      `p7a-comm-b-${suffix}`,
      `owner.p7a.b.${suffix}@example.test`,
      'Phase 7A Owner B',
      'Phase7A-OwnerB!2027',
    );
    weddingBId = ownerB.weddingId;
    ownerBCookie = ownerB.cookie;
    ownerBCsrf = ownerB.csrf;

    const coordA = await createRoleMember(
      weddingAId,
      `coord.p7a.${suffix}@example.test`,
      'Phase7A-Coord!2027',
      'Phase 7A Coordinator',
      'coordinator',
    );
    coordinatorACookie = coordA.cookie;
    coordinatorACsrf = coordA.csrf;

    const viewerA = await createRoleMember(
      weddingAId,
      `viewer.p7a.${suffix}@example.test`,
      'Phase7A-Viewer!2027',
      'Phase 7A Viewer',
      'viewer',
    );
    viewerACookie = viewerA.cookie;
    viewerACsrf = viewerA.csrf;

    // AAL1-only user in Wedding A
    const aal1Email = `aal1.p7a.${suffix}@example.test`;
    const aal1Pass = 'Phase7A-Aal1!2027';
    const { data: aal1User } = await adminClient.auth.admin.createUser({
      email: aal1Email,
      password: aal1Pass,
      email_confirm: true,
      user_metadata: { full_name: 'Phase 7A AAL1' },
    });
    cleanupUserIds.push(aal1User.user.id);
    await adminClient.from('wedding_members').insert({
      wedding_id: weddingAId,
      user_id: aal1User.user.id,
      role: 'owner',
      status: 'active',
    });
    const csrfRes = await api('/api/v1/auth/csrf');
    const preCookie = extractSetCookieValue(csrfRes, DEV_PRE_CSRF_COOKIE_NAME)!;
    const preCsrf = ((await csrfRes.json()) as { csrfToken: string }).csrfToken;
    const loginRes = await api('/api/v1/auth/login', {
      method: 'POST',
      cookie: `${DEV_PRE_CSRF_COOKIE_NAME}=${preCookie}`,
      csrf: preCsrf,
      body: { email: aal1Email, password: aal1Pass },
    });
    aal1Cookie = `${DEV_SESSION_COOKIE_NAME}=${extractSetCookieValue(loginRes, DEV_SESSION_COOKIE_NAME)!}`;
    aal1Csrf = ((await loginRes.json()) as { csrfToken: string }).csrfToken;

    // Create wedding event + meal option + 3 households + active invitations in Wedding A
    await adminClient.from('events').insert({
      wedding_id: weddingAId,
      kind: 'reception',
      title: 'Wedding Ceremony & Reception',
      description: 'Ceremony and dinner',
      venue_ref: 'venue-main',
      starts_at: '2027-09-18T16:00:00+02:00',
      ends_at: '2027-09-18T23:30:00+02:00',
      sort_order: 1,
    });

    const mealRes = await api('/api/v1/meal-options', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { label: 'Wild Mushroom Risotto', description: 'Truffle & aged parmigiano', category: 'vegetarian', childrenOnly: false },
    });
    expect(mealRes.status).toBe(201);
    mealOptionId = ((await mealRes.json()) as { id: string }).id;

    const createHh = async (name: string, salutation: string, firstName: string, lastName: string, email: string) => {
      const res = await api('/api/v1/guests', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        body: {
          household: { kind: 'new', name, salutation, tags: ['Family'] },
          plusOneAllowed: false,
          guests: [{ firstName, lastName, email, ageGroup: 'adult', rsvpStatus: 'pending' }],
        },
      });
      expect(res.status).toBe(201);
      const data = (await res.json()) as { household: { id: string }; guests: Array<{ id: string }> };
      const invRes = await api('/api/v1/invitations', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        body: { householdId: data.household.id },
      });
      expect(invRes.status).toBe(201);
      const invData = (await invRes.json()) as { invitation: { id: string } };
      return { householdId: data.household.id, guestId: data.guests[0]!.id, invitationId: invData.invitation.id };
    };

    const h1 = await createHh('Vance Household', 'Dear Clara Vance', 'Clara', 'Vance', hh1Email);
    hh1Id = h1.householdId;
    guest1Id = h1.guestId;
    inv1Id = h1.invitationId;

    const h2 = await createHh('Moreau Household', 'Dear Julien Moreau', 'Julien', 'Moreau', hh2Email);
    hh2Id = h2.householdId;
    inv2Id = h2.invitationId;

    const h3 = await createHh('Bellini Household', 'Dear Sofia Bellini', 'Sofia', 'Bellini', hh3Email);
    hh3Id = h3.householdId;

    await clearMailpitMessages(supabase.MAILPIT_URL);
  }, 90_000);

  afterAll(async () => {
    if (worker) await worker.stop();
    for (const wid of cleanupWeddingIds) {
      await adminClient.from('weddings').delete().eq('id', wid);
    }
    for (const uid of cleanupUserIds) {
      await adminClient.auth.admin.deleteUser(uid);
    }
  }, 30_000);

  it('previews safely, delivers real invitation to Mailpit with valid link, and sends idempotent RSVP confirmation & update emails without dietary leaks', async () => {
    // 1. Config check
    const cfgRes = await api('/api/v1/emails/config', { cookie: ownerACookie });
    expect(cfgRes.status).toBe(200);
    const cfgJson = (await cfgRes.json()) as { providerMode: string; localCaptureOnly: boolean; deliveryConfigured: boolean };
    expect(cfgJson.providerMode).toBe('local_mailpit');
    expect(cfgJson.localCaptureOnly).toBe(true);
    expect(cfgJson.deliveryConfigured).toBe(true);

    // 2. Preview sends ZERO emails
    const prevRes = await api('/api/v1/emails/preview', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        kind: 'invitation',
        filter: { audience: 'selected', householdIds: [hh1Id] },
      },
    });
    expect(prevRes.status).toBe(200);
    const prevJson = (await prevRes.json()) as {
      recipients: Array<{ householdId: string; email: string }>;
      subject: string;
      body: string;
      htmlBody: string;
    };
    expect(prevJson.recipients.length).toBe(1);
    expect(prevJson.htmlBody).toContain('Alexander &amp; Isabelle');
    expect((await listMailpitMessages(supabase.MAILPIT_URL)).length).toBe(0);

    // 3. Send real personalized invitation to household 1 via Mailpit
    const sendRes = await api('/api/v1/emails/send', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      extraHeaders: { 'Idempotency-Key': `p7a-inv1-${Date.now()}` },
      body: {
        kind: 'invitation',
        filter: { audience: 'selected', householdIds: [hh1Id] },
      },
    });
    expect(sendRes.status).toBe(201);
    const sendJson = (await sendRes.json()) as {
      batch: { id: string; status: string; recipientCount: number; deliveries: Array<{ id: string }> };
      dispatch?: { acceptedCount: number };
    };
    expect(sendJson.batch.recipientCount).toBe(1);
    expect(sendJson.dispatch?.acceptedCount).toBe(1);

    // 4. Inspect ACTUAL captured Mailpit email (both HTML & Text + canonical link)
    const invMail = await waitForMailpitMessage(supabase.MAILPIT_URL, hh1Email);
    expect(invMail.HTML).toContain('Alexander &amp; Isabelle');
    expect(invMail.HTML).toContain('Dear Clara Vance');
    expect(invMail.Text).toContain('Dear Clara Vance');
    expect(invMail.Text).toContain('Captured locally via Mailpit for development testing');

    const linkMatch = invMail.Text.match(/http:\/\/127\.0\.0\.1:5173\/invite\/([A-Za-z0-9_-]+)/);
    expect(linkMatch?.[1]).toBeTruthy();
    const rawInviteToken = linkMatch![1]!;

    // 5. Verify captured link authorizes guest session cleanly (invitation token was NOT rotated)
    const verifyRes = await api('/api/v1/guest/invitations/verify', {
      method: 'POST',
      body: { token: rawInviteToken },
    });
    expect(verifyRes.status).toBe(200);
    const gCookie = extractSetCookieValue(verifyRes, DEV_GUEST_SESSION_COOKIE_NAME);
    expect(gCookie).toBeTruthy();
    guestSessionCookie = `${DEV_GUEST_SESSION_COOKIE_NAME}=${gCookie}`;
    const verifyJson = (await verifyRes.json()) as { guestCsrfToken: string };
    guestCsrfToken = verifyJson.guestCsrfToken;

    // 6. Submit real RSVP (with sensitive dietary note) -> triggers outbox confirmation email in Mailpit
    const rsvpIdemKey = `p7a-rsvp-1-${Date.now()}`;
    const rsvpPayload = {
      confirmed: true,
      responses: [
        {
          guestId: guest1Id,
          attending: true,
          mealOptionId,
          dietaryRestrictions: 'Severe anaphylactic peanut allergy',
        },
      ],
      message: 'Private family blessing note that must never appear in email.',
    };
    const rsvpRes = await api('/api/v1/guest/rsvp', {
      method: 'PUT',
      cookie: guestSessionCookie,
      extraHeaders: {
        'X-Guest-CSRF-Token': guestCsrfToken,
        'Idempotency-Key': rsvpIdemKey,
      },
      body: rsvpPayload,
    });
    expect(rsvpRes.status).toBe(200);
    const rsvpJson = (await rsvpRes.json()) as {
      revision: number;
      confirmationEmail: { mode: string; delivered: boolean };
    };
    expect(rsvpJson.confirmationEmail.mode).toBe('local_mailpit');
    expect(rsvpJson.confirmationEmail.delivered).toBe(true);

    const confMail = await waitForMailpitMessage(supabase.MAILPIT_URL, hh1Email, 'received your RSVP');
    expect(confMail.HTML).toContain('1 attending');
    expect(confMail.Text).toContain('1 attending');
    expect(confMail.HTML.toLowerCase()).not.toContain('peanut');
    expect(confMail.Text.toLowerCase()).not.toContain('peanut');
    expect(confMail.HTML.toLowerCase()).not.toContain('private family blessing');

    const countBeforeReplay = (await listMailpitMessages(supabase.MAILPIT_URL)).length;

    // 7. Replay exact same RSVP Idempotency-Key -> ZERO duplicate confirmation email
    const replayRes = await api('/api/v1/guest/rsvp', {
      method: 'PUT',
      cookie: guestSessionCookie,
      extraHeaders: {
        'X-Guest-CSRF-Token': guestCsrfToken,
        'Idempotency-Key': rsvpIdemKey,
      },
      body: rsvpPayload,
    });
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as { idempotentReplay: boolean };
    expect(replayJson.idempotentReplay).toBe(true);
    expect((await listMailpitMessages(supabase.MAILPIT_URL)).length).toBe(countBeforeReplay);

    // 8. Edit RSVP -> sends update confirmation email
    const editRes = await api('/api/v1/guest/rsvp', {
      method: 'PUT',
      cookie: guestSessionCookie,
      extraHeaders: {
        'X-Guest-CSRF-Token': guestCsrfToken,
        'Idempotency-Key': `p7a-rsvp-edit-${Date.now()}`,
      },
      body: {
        confirmed: true,
        expectedRevision: rsvpJson.revision,
        responses: [{ guestId: guest1Id, attending: false }],
      },
    });
    expect(editRes.status).toBe(200);
    const updMail = await waitForMailpitMessage(supabase.MAILPIT_URL, hh1Email, 'updated');
    expect(updMail.Text).toContain('Unable to attend');
  }, 60_000);

  it('enforces scheduled reminder filtering, cancellation, templates, local test email policy, and RBAC/AAL1/cross-tenant isolation', async () => {
    await clearMailpitMessages(supabase.MAILPIT_URL);

    // 1. Schedule future pending-RSVP reminder -> excludes responded hh1, includes pending hh2 & hh3
    const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const schedRes = await api('/api/v1/emails/send', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        kind: 'rsvp_deadline',
        filter: { audience: 'pending' },
        scheduledFor: futureIso,
      },
    });
    expect(schedRes.status).toBe(201);
    const schedJson = (await schedRes.json()) as {
      batch: { id: string; status: string; recipientCount: number; deliveries: Array<{ id: string }> };
    };
    expect(schedJson.batch.status).toBe('scheduled');
    expect(schedJson.batch.recipientCount).toBe(2); // hh2 & hh3 only; hh1 already responded!

    // 2. Dispatching now claims 0 jobs (future scheduled jobs are NOT sent prematurely)
    const dispEarly = await api('/api/v1/emails/dispatch', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {},
    });
    expect(dispEarly.status).toBe(200);
    expect(((await dispEarly.json()) as { claimedCount: number }).claimedCount).toBe(0);
    expect((await listMailpitMessages(supabase.MAILPIT_URL)).length).toBe(0);

    // 3. Cancel scheduled batch -> transitions to cancelled, never delivered
    const cancelRes = await api(`/api/v1/emails/${schedJson.batch.id}/cancel`, {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as { cancelledCount: number }).cancelledCount).toBe(2);

    // 4. Custom template update & unknown placeholder rejection
    const badTpl = await api('/api/v1/emails/templates/announcement', {
      method: 'PUT',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        subjectTemplate: 'Note for {{salutation}}',
        bodyTemplate: 'Leaking {{secret_env_var}}',
      },
    });
    expect(badTpl.status).toBe(400);

    const goodTpl = await api('/api/v1/emails/templates/announcement', {
      method: 'PUT',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        subjectTemplate: 'Weekend Note — {{coupleNames}}',
        bodyTemplate: 'Dear {{salutation}},\n\nWelcome to {{weddingCity}}!\n\n{{announcementNote}}',
      },
    });
    expect(goodTpl.status).toBe(200);
    const tplJson = (await goodTpl.json()) as { version: number; customized: boolean };
    expect(tplJson.version).toBeGreaterThanOrEqual(1);
    expect(tplJson.customized).toBe(true);

    // 5. Local test email: reserved domain succeeds in Mailpit; external domain rejected
    const badTestEmail = await api('/api/v1/emails/test', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { kind: 'announcement', toEmail: 'realperson@gmail.com' },
    });
    expect(badTestEmail.status).toBe(400);

    const okTestEmail = await api('/api/v1/emails/test', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        kind: 'announcement',
        toEmail: 'preview.local@example.test',
        announcementNote: 'Shuttle boards at 3:15 PM sharp.',
      },
    });
    expect(okTestEmail.status).toBe(201);
    const testMail = await waitForMailpitMessage(supabase.MAILPIT_URL, 'preview.local@example.test');
    expect(testMail.Subject).toContain('[Test]');
    expect(testMail.Subject).not.toContain('[Test] [Test]');
    expect(testMail.HTML).toContain('Shuttle boards at 3:15 PM sharp.');

    // 6. RBAC, AAL1, Guest Session & Cross-Tenant Isolation
    expect((await api('/api/v1/emails', { cookie: coordinatorACookie })).status).toBe(200);
    expect((await api('/api/v1/emails', { cookie: viewerACookie })).status).toBe(200);
    expect(
      (
        await api('/api/v1/emails/send', {
          method: 'POST',
          cookie: coordinatorACookie,
          csrf: coordinatorACsrf,
          body: { kind: 'announcement', filter: { audience: 'all' } },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api('/api/v1/emails/send', {
          method: 'POST',
          cookie: viewerACookie,
          csrf: viewerACsrf,
          body: { kind: 'announcement', filter: { audience: 'all' } },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api('/api/v1/emails/suppressions', {
          cookie: viewerACookie,
        })
      ).status,
    ).toBe(403);
    expect((await api('/api/v1/emails', { cookie: aal1Cookie })).status).toBe(403);
    expect((await api('/api/v1/emails', { cookie: guestSessionCookie })).status).toBe(401);

    // Cross-tenant isolation: Wedding B sees ZERO of Wedding A's deliveries
    const ownerBList = await api('/api/v1/emails', { cookie: ownerBCookie });
    expect(ownerBList.status).toBe(200);
    const ownerBJson = (await ownerBList.json()) as unknown[];
    expect(ownerBJson.length).toBe(0);

    const crossCancel = await api(`/api/v1/emails/${schedJson.batch.id}/cancel`, {
      method: 'POST',
      cookie: ownerBCookie,
      csrf: ownerBCsrf,
    });
    expect(crossCancel.status).toBe(404);
  }, 60_000);

  it('verifies signed Svix webhooks, rejects bad/expired signatures, enforces monotonic status + bounce suppression, and guards unknown_outcome retries', async () => {
    // 1. Send an invitation to hh2 so we have a real accepted delivery with providerMessageId
    const sendRes = await api('/api/v1/emails/send', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: {
        kind: 'invitation',
        filter: { audience: 'selected', householdIds: [hh2Id] },
      },
    });
    expect(sendRes.status).toBe(201);
    const sendData = (await sendRes.json()) as { batch: { deliveries: Array<{ id: string }> } };
    const delId = sendData.batch.deliveries[0]!.id;

    const { data: delRow } = await adminClient
      .from('email_deliveries')
      .select('id, provider_message_id, status')
      .eq('id', delId)
      .single();
    expect(delRow?.provider_message_id).toBeTruthy();
    expect(delRow?.status).toBe('accepted');
    const providerMsgId = delRow.provider_message_id as string;

    // 2. Reject invalid signature and expired timestamp (401)
    const nowEpoch = Math.floor(Date.now() / 1000);
    const deliveredPayload = JSON.stringify({
      type: 'email.delivered',
      created_at: new Date().toISOString(),
      data: { email_id: providerMsgId, to: [hh2Email] },
    });

    const badSigRes = await api('/api/v1/webhooks/resend', {
      method: 'POST',
      origin: null,
      rawBody: deliveredPayload,
      extraHeaders: {
        'svix-id': 'msg_bad_sig_001',
        'svix-timestamp': String(nowEpoch),
        'svix-signature': 'v1,aW52YWxpZHNpZ25hdHVyZQ==',
      },
    });
    expect(badSigRes.status).toBe(401);

    const oldEpoch = nowEpoch - 400;
    const oldSig = await signSvixWebhookPayload({
      secret: LOCAL_WEBHOOK_SECRET,
      svixId: 'msg_expired_001',
      svixTimestamp: oldEpoch,
      rawBody: deliveredPayload,
    });
    const expiredRes = await api('/api/v1/webhooks/resend', {
      method: 'POST',
      origin: null,
      rawBody: deliveredPayload,
      extraHeaders: {
        'svix-id': 'msg_expired_001',
        'svix-timestamp': String(oldEpoch),
        'svix-signature': oldSig,
      },
    });
    expect(expiredRes.status).toBe(401);

    // 3. Valid signed `email.delivered` webhook transitions status -> `delivered`
    const svixDeliveredId = `msg_deliv_${randomBytes(4).toString('hex')}`;
    const validDelivSig = await signSvixWebhookPayload({
      secret: LOCAL_WEBHOOK_SECRET,
      svixId: svixDeliveredId,
      svixTimestamp: nowEpoch,
      rawBody: deliveredPayload,
    });
    const delivRes = await api('/api/v1/webhooks/resend', {
      method: 'POST',
      origin: null,
      rawBody: deliveredPayload,
      extraHeaders: {
        'svix-id': svixDeliveredId,
        'svix-timestamp': String(nowEpoch),
        'svix-signature': validDelivSig,
      },
    });
    expect(delivRes.status).toBe(200);
    expect(((await delivRes.json()) as { outcome: string }).outcome).toBe('applied');

    // 4. Duplicate replay with same svix-id is deduplicated cleanly
    const dupRes = await api('/api/v1/webhooks/resend', {
      method: 'POST',
      origin: null,
      rawBody: deliveredPayload,
      extraHeaders: {
        'svix-id': svixDeliveredId,
        'svix-timestamp': String(nowEpoch),
        'svix-signature': validDelivSig,
      },
    });
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { outcome: string }).outcome).toBe('ignored_duplicate');

    // 5. Out-of-order `email.sent` does NOT regress `delivered`
    const sentPayload = JSON.stringify({
      type: 'email.sent',
      created_at: new Date().toISOString(),
      data: { email_id: providerMsgId },
    });
    const svixSentId = `msg_sent_${randomBytes(4).toString('hex')}`;
    const sentRes = await api('/api/v1/webhooks/resend', {
      method: 'POST',
      origin: null,
      rawBody: sentPayload,
      extraHeaders: {
        'svix-id': svixSentId,
        'svix-timestamp': String(nowEpoch),
        'svix-signature': await signSvixWebhookPayload({
          secret: LOCAL_WEBHOOK_SECRET,
          svixId: svixSentId,
          svixTimestamp: nowEpoch,
          rawBody: sentPayload,
        }),
      },
    });
    expect(sentRes.status).toBe(200);
    const { data: afterOutOfOrder } = await adminClient
      .from('email_deliveries')
      .select('status')
      .eq('id', delId)
      .single();
    expect(afterOutOfOrder?.status).toBe('delivered');

    // 6. Signed `email.bounced` webhook marks bounced, marks invitation `delivery_failed`, and suppresses future sends
    const bouncePayload = JSON.stringify({
      type: 'email.bounced',
      created_at: new Date().toISOString(),
      data: { email_id: providerMsgId, bounce: { message: '550 5.1.1 Mailbox does not exist' } },
    });
    const svixBounceId = `msg_bounce_${randomBytes(4).toString('hex')}`;
    const bounceRes = await api('/api/v1/webhooks/resend', {
      method: 'POST',
      origin: null,
      rawBody: bouncePayload,
      extraHeaders: {
        'svix-id': svixBounceId,
        'svix-timestamp': String(nowEpoch),
        'svix-signature': await signSvixWebhookPayload({
          secret: LOCAL_WEBHOOK_SECRET,
          svixId: svixBounceId,
          svixTimestamp: nowEpoch,
          rawBody: bouncePayload,
        }),
      },
    });
    expect(bounceRes.status).toBe(200);

    const { data: invAfterBounce } = await adminClient
      .from('invitations')
      .select('status')
      .eq('id', inv2Id)
      .single();
    expect(invAfterBounce?.status).toBe('delivery_failed');

    const suppListRes = await api('/api/v1/emails/suppressions', { cookie: ownerACookie });
    expect(suppListRes.status).toBe(200);
    const suppList = (await suppListRes.json()) as Array<{ email: string; reason: string }>;
    expect(suppList.some((s) => s.email === hh2Email && s.reason === 'hard_bounce')).toBe(true);

    // Preview skips suppressed recipient
    const prevAfterBounce = await api('/api/v1/emails/preview', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { kind: 'announcement', filter: { audience: 'selected', householdIds: [hh2Id] } },
    });
    const prevAfterBounceJson = (await prevAfterBounce.json()) as { recipients: unknown[]; suppressedCount: number };
    expect(prevAfterBounceJson.recipients.length).toBe(0);
    expect(prevAfterBounceJson.suppressedCount).toBe(1);

    // Lift suppression -> recipient becomes eligible again
    const liftRes = await api('/api/v1/emails/suppressions/lift', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { email: hh2Email },
    });
    expect(liftRes.status).toBe(200);
    const prevAfterLift = await api('/api/v1/emails/preview', {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
      body: { kind: 'announcement', filter: { audience: 'selected', householdIds: [hh2Id] } },
    });
    expect(((await prevAfterLift.json()) as { recipients: unknown[] }).recipients.length).toBe(1);

    // 7. Ambiguous `unknown_outcome` delivery refuses blind manual retry (409)
    await adminClient.from('email_deliveries').update({ status: 'unknown_outcome' }).eq('id', delId);
    const retryUnknown = await api(`/api/v1/emails/${delId}/retry`, {
      method: 'POST',
      cookie: ownerACookie,
      csrf: ownerACsrf,
    });
    expect(retryUnknown.status).toBe(409);
  }, 60_000);

  it('prevents duplicate sends under simultaneous double-click idempotency and 3-way concurrent outbox dispatch', async () => {
    await clearMailpitMessages(supabase.MAILPIT_URL);

    // 1. Concurrent double-click send with identical Idempotency-Key & processImmediately: false
    const doubleClickKey = `p7a-conc-batch-${Date.now()}`;
    const sendBody = {
      kind: 'announcement',
      filter: { audience: 'all' },
      announcementNote: 'Concurrent dispatch integrity verification.',
      processImmediately: false,
    };

    const [s1, s2] = await Promise.all([
      api('/api/v1/emails/send', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        extraHeaders: { 'Idempotency-Key': doubleClickKey },
        body: sendBody,
      }),
      api('/api/v1/emails/send', {
        method: 'POST',
        cookie: ownerACookie,
        csrf: ownerACsrf,
        extraHeaders: { 'Idempotency-Key': doubleClickKey },
        body: sendBody,
      }),
    ]);

    expect([200, 201]).toContain(s1.status);
    expect([200, 201]).toContain(s2.status);
    const j1 = (await s1.json()) as { batch: { id: string; recipientCount: number } };
    const j2 = (await s2.json()) as { batch: { id: string; recipientCount: number } };
    expect(j1.batch.id).toBe(j2.batch.id);
    expect(j1.batch.recipientCount).toBe(3);

    // 2. Fire 3 simultaneous dispatch workers against the 3 queued jobs -> each delivered EXACTLY once
    const [d1, d2, d3] = await Promise.all([
      api('/api/v1/emails/dispatch', { method: 'POST', cookie: ownerACookie, csrf: ownerACsrf, body: { batchSize: 10 } }),
      api('/api/v1/emails/dispatch', { method: 'POST', cookie: ownerACookie, csrf: ownerACsrf, body: { batchSize: 10 } }),
      api('/api/v1/emails/dispatch', { method: 'POST', cookie: ownerACookie, csrf: ownerACsrf, body: { batchSize: 10 } }),
    ]);

    expect(d1.status).toBe(200);
    expect(d2.status).toBe(200);
    expect(d3.status).toBe(200);

    const summaries = (await Promise.all([d1.json(), d2.json(), d3.json()])) as Array<{
      claimedCount: number;
      acceptedCount: number;
    }>;
    const totalClaimed = summaries.reduce((acc, s) => acc + s.claimedCount, 0);
    const totalAccepted = summaries.reduce((acc, s) => acc + s.acceptedCount, 0);
    expect(totalClaimed).toBe(3);
    expect(totalAccepted).toBe(3);

    // Confirm Mailpit received EXACTLY 3 messages (1 per household, 0 duplicates)
    await waitForMailpitMessage(supabase.MAILPIT_URL, hh3Email);
    const allCaptured = await listMailpitMessages(supabase.MAILPIT_URL);
    expect(allCaptured.length).toBe(3);
    const recipients = allCaptured.map((m) => m.To?.[0]?.Address?.toLowerCase()).sort();
    expect(recipients).toEqual([hh1Email, hh2Email, hh3Email].sort());
  }, 60_000);
});
