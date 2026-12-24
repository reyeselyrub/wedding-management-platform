import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocalWorker, type RunningWorker } from '../helpers/wranglerHarness';

interface LocalSupabaseStatus {
  API_URL: string;
  ANON_KEY: string;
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

  const jsonStart = stdout.indexOf('{');
  if (jsonStart === -1) {
    throw new Error('Could not parse local Supabase status JSON. Is local Supabase running (`npm run db:start`)?');
  }
  const parsed = JSON.parse(stdout.slice(jsonStart)) as Partial<LocalSupabaseStatus>;
  if (!parsed.API_URL || !parsed.ANON_KEY) {
    throw new Error('Local Supabase status did not return API_URL and ANON_KEY. Run `npm run db:start` first.');
  }
  return {
    API_URL: parsed.API_URL,
    ANON_KEY: parsed.ANON_KEY,
  };
}

/**
 * Real Database Integration Tests:
 * Executes real HTTP requests through the actual Cloudflare Worker runtime (`workerd`)
 * connected to the live local Supabase PostgreSQL 17.12 database (`127.0.0.1:54321`).
 *
 * Tests both Phase 2B seeded fictional weddings:
 * - Wedding A (`alexander-isabelle`): explicitly public (`is_public = true`)
 * - Wedding B (`clara-matteo`): private by default (`is_public = false`)
 */
describe('Worker -> Local Supabase PostgreSQL real integration', () => {
  let worker: RunningWorker;

  beforeAll(async () => {
    const supabase = readLocalSupabaseStatus();
    worker = await startLocalWorker(8792, {
      APP_ENV: 'local',
      SUPABASE_URL: supabase.API_URL,
      SUPABASE_ANON_KEY: supabase.ANON_KEY,
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
      MAX_BODY_BYTES: '131072',
      RATE_LIMIT_MAX_REQUESTS: '200',
      RATE_LIMIT_WINDOW_MS: '60000',
    });
  });

  afterAll(async () => {
    await worker?.stop();
  });

  it('GET /api/v1/health/live and /health/ready confirm live local Supabase connectivity', async () => {
    const liveRes = await fetch(`${worker.baseUrl}/api/v1/health/live`);
    expect(liveRes.status).toBe(200);
    expect(((await liveRes.json()) as { status: string }).status).toBe('ok');

    const readyRes = await fetch(`${worker.baseUrl}/api/v1/health/ready`);
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get('Cache-Control')).toBe('no-store');
    const readyBody = (await readyRes.json()) as {
      status: string;
      checks: { config: string; database: string };
      requestId: string;
    };
    expect(readyBody.status).toBe('ready');
    expect(readyBody.checks).toEqual({ config: 'ok', database: 'ok' });
    expect(readyBody.requestId).toBeTruthy();
  });

  it('GET /api/v1/public/weddings/alexander-isabelle returns strictly public Wedding A fields with zero PII', async () => {
    const res = await fetch(`${worker.baseUrl}/api/v1/public/weddings/alexander-isabelle`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60, stale-while-revalidate=30');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive');

    const body = (await res.json()) as {
      data: {
        wedding: { slug: string; partnerOneFirstName: string; partnerTwoFirstName: string; city: string };
        rsvpPolicy: Record<string, unknown>;
        events: Array<{ title: string }>;
        meals: Array<{ label: string }>;
      };
      requestId: string;
    };

    expect(body.requestId).toBeTruthy();
    expect(body.data.wedding.slug).toBe('alexander-isabelle');
    expect(body.data.wedding.partnerOneFirstName).toBe('Alexander');
    expect(body.data.wedding.partnerTwoFirstName).toBe('Isabelle');
    expect(body.data.wedding.city).toBe('Lenno');
    expect(body.data.events).toHaveLength(3);
    // Only active meals returned (excludes deactivated Seasonal Truffle Ravioli)
    expect(body.data.meals).toHaveLength(4);
    expect(body.data.meals.some((m) => m.label.includes('Truffle Ravioli'))).toBe(false);

    // Strictly zero private guest, household, invitation, email, dietary, or admin leakage
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('@example.com');
    expect(serialized).not.toContain('@example.invalid');
    expect(serialized).not.toContain('replyToEmail');
    expect(serialized).not.toContain('Richard');
    expect(serialized).not.toContain('Eleanor');
    expect(serialized).not.toContain('Gluten-free');
    expect(serialized).not.toContain('token_hash');
    expect(serialized).not.toContain('token_ciphertext');
    expect(serialized).not.toContain('Clara');
    expect(serialized).not.toContain('Matteo');
  });

  it('GET /api/v1/public/weddings/clara-matteo denies private Wedding B identically to unknown slugs', async () => {
    const privateRes = await fetch(`${worker.baseUrl}/api/v1/public/weddings/clara-matteo`);
    const unknownRes = await fetch(`${worker.baseUrl}/api/v1/public/weddings/definitely-not-a-wedding`);

    expect(privateRes.status).toBe(404);
    expect(unknownRes.status).toBe(404);
    expect(privateRes.headers.get('Cache-Control')).toBe('no-store');
    expect(unknownRes.headers.get('Cache-Control')).toBe('no-store');

    const privateBody = (await privateRes.json()) as { code: string; message: string };
    const unknownBody = (await unknownRes.json()) as { code: string; message: string };

    // Identical error code & message prevents enumerating whether a private wedding exists
    expect(privateBody.code).toBe('NOT_FOUND');
    expect(unknownBody.code).toBe('NOT_FOUND');
    expect(privateBody.message).toBe(unknownBody.message);
    expect(JSON.stringify(privateBody)).not.toContain('Clara');
    expect(JSON.stringify(privateBody)).not.toContain('Fiesole');
  });

  it('fails closed on protected routes and unimplemented business routes against live DB stack', async () => {
    const protectedRes = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, {
      headers: {
        Authorization: 'Bearer forged-token',
        'X-Wedding-Id': '11111111-1111-4111-8111-111111111111',
        'X-User-Role': 'owner',
        'X-MFA-AAL': 'aal2',
      },
    });
    expect(protectedRes.status).toBe(401);
    expect(((await protectedRes.json()) as { code: string }).code).toBe('UNAUTHENTICATED');

    const createGuestRes = await fetch(`${worker.baseUrl}/api/v1/guests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Unauthorized' }),
    });
    expect(createGuestRes.status).toBe(401);
    expect(((await createGuestRes.json()) as { code: string }).code).toBe('UNAUTHENTICATED');

    const rsvpRes = await fetch(`${worker.baseUrl}/api/v1/invitations/dev-synthetic-a1-active/rsvp`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ responses: [] }),
    });
    expect(rsvpRes.status).toBe(501);
    expect(((await rsvpRes.json()) as { code: string }).code).toBe('NOT_IMPLEMENTED');
  });
});
