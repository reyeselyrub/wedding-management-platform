import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import type { WorkerBindings } from '../../config/env';
import type { TypedSupabaseClient } from '../../db/supabaseClient';
import { LocalMemoryRateLimiter } from '../../middleware/rateLimit';

const LOCAL_ENV: WorkerBindings = {
  APP_ENV: 'local',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-test-anon-key-payload.sig',
  TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
  MAX_BODY_BYTES: '1024',
  RATE_LIMIT_MAX_REQUESTS: '20',
  RATE_LIMIT_WINDOW_MS: '60000',
};

describe('Worker Hono pipeline edge cases (unit with controlled mocks)', () => {
  it('strips unexpected private fields from public wedding projection as defense in depth', async () => {
    const fakeClient = {
      rpc: vi.fn().mockResolvedValue({
        data: {
          wedding: {
            id: '11111111-1111-4111-8111-111111111111',
            slug: 'alexander-isabelle',
            partnerOneFirstName: 'Alexander',
            partnerOneLastName: 'Vance',
            partnerTwoFirstName: 'Isabelle',
            partnerTwoLastName: 'Laurent',
            monogramOne: 'A',
            monogramTwo: 'I',
            city: 'Lenno',
            region: 'Lake Como',
            country: 'Italy',
            timeZone: 'Europe/Rome',
            timeZoneLabel: 'CEST',
            version: 1,
            secretAdminFlag: true,
          },
          rsvpPolicy: {
            deadline: '2026-08-01T21:59:59Z',
            editableUntil: '2026-09-01T21:59:59Z',
            maxDietaryLength: 200,
            maxSongTitleLength: 80,
            maxSongArtistLength: 80,
            maxMessageLength: 600,
            maxPlusOneNameLength: 80,
            replyToEmail: 'private@example.invalid',
          },
          content: {},
          events: [],
          meals: [],
          guests: [{ email: 'leak@example.com' }],
          invitations: [{ token_hash: 'abc' }],
        },
        error: null,
      }),
    } as unknown as TypedSupabaseClient;

    const app = createApp({ publicClientFactory: () => fakeClient });
    const res = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/public/weddings/alexander-isabelle'), LOCAL_ENV);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('secretAdminFlag');
    expect(serialized).not.toContain('replyToEmail');
    expect(serialized).not.toContain('private@example.invalid');
    expect(serialized).not.toContain('leak@example.com');
    expect(serialized).not.toContain('token_hash');
  });

  it('returns controlled 503 DEPENDENCY_UNAVAILABLE without leaking SQL errors on database failure', async () => {
    const brokenClient = {
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: '08006', message: 'FATAL: password authentication failed for user "postgres" at 10.0.0.5' },
      }),
    } as unknown as TypedSupabaseClient;

    const app = createApp({ publicClientFactory: () => brokenClient });
    const res = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/health/ready'), LOCAL_ENV);
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { code: string; message: string; requestId: string };
    expect(body.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(body.message).not.toContain('postgres');
    expect(body.message).not.toContain('10.0.0.5');
    expect(body.requestId).toBeTruthy();
  });

  it('keeps liveness up and fails readiness/API closed with 503 NOT_CONFIGURED when env is missing', async () => {
    const app = createApp();

    const liveRes = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/health/live'), {});
    expect(liveRes.status).toBe(200);

    const readyRes = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/health/ready'), {});
    expect(readyRes.status).toBe(503);
    expect(((await readyRes.json()) as { code: string }).code).toBe('NOT_CONFIGURED');

    const pubRes = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/public/weddings/alexander-isabelle'), {});
    expect(pubRes.status).toBe(503);
    expect(((await pubRes.json()) as { code: string }).code).toBe('NOT_CONFIGURED');
  });

  it('enforces rate-limiting middleware and emits X-RateLimit headers', async () => {
    const app = createApp({ rateLimiter: new LocalMemoryRateLimiter() });
    const tightEnv: WorkerBindings = { ...LOCAL_ENV, RATE_LIMIT_MAX_REQUESTS: '2' };

    const r1 = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/health/live'), tightEnv);
    const r2 = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/health/live'), tightEnv);
    const r3 = await app.fetch(new Request('http://127.0.0.1:8787/api/v1/health/live'), tightEnv);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('X-RateLimit-Limit')).toBe('2');
    expect(r3.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(((await r3.json()) as { code: string }).code).toBe('RATE_LIMITED');
  });
});
