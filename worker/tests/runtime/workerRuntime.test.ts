import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocalWorker, type RunningWorker } from '../helpers/wranglerHarness';

/**
 * Worker Runtime Tests executing real HTTP requests against the actual
 * local Cloudflare `workerd` runtime via `wrangler dev --local` (127.0.0.1).
 *
 * Uses an unreachable loopback DB port (59999) so request security, CORS,
 * fail-closed authorization, and controlled DB outage behavior are verified
 * inside `workerd` without requiring Docker/Supabase.
 */
describe('Cloudflare Worker runtime security & HTTP contract (real workerd)', () => {
  let worker: RunningWorker;

  beforeAll(async () => {
    worker = await startLocalWorker(8791, {
      APP_ENV: 'local',
      SUPABASE_URL: 'http://127.0.0.1:59999',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-runtime-test-anon-key.sig',
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
      MAX_BODY_BYTES: '2048',
      RATE_LIMIT_MAX_REQUESTS: '200',
      RATE_LIMIT_WINDOW_MS: '60000',
    });
  });

  afterAll(async () => {
    await worker?.stop();
  });

  it('GET /api/v1/health/live returns minimal liveness JSON and strict security headers', async () => {
    const res = await fetch(`${worker.baseUrl}/api/v1/health/live`);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Request-Id')).toBeTruthy();

    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['requestId', 'status']);
    expect(body.status).toBe('ok');
  });

  it('GET /api/v1/health/ready returns controlled 503 DEPENDENCY_UNAVAILABLE when DB is unreachable', async () => {
    const res = await fetch(`${worker.baseUrl}/api/v1/health/ready`);
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { code: string; message: string; requestId: string };
    expect(body.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(body.message).not.toContain('59999');
    expect(body.message).not.toContain('ECONNREFUSED');
    expect(body.requestId).toBeTruthy();
  });

  it('rejects malformed JSON, oversized bodies, invalid Content-Type, and unsupported HTTP methods', async () => {
    // Malformed JSON -> 400 VALIDATION
    const badJson = await fetch(`${worker.baseUrl}/api/v1/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email": "broken"',
    });
    expect(badJson.status).toBe(400);
    expect(((await badJson.json()) as { code: string }).code).toBe('VALIDATION');

    // Invalid Content-Type -> 415 UNSUPPORTED_MEDIA_TYPE
    const badType = await fetch(`${worker.baseUrl}/api/v1/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'hello',
    });
    expect(badType.status).toBe(415);
    expect(((await badType.json()) as { code: string }).code).toBe('UNSUPPORTED_MEDIA_TYPE');

    // Oversized body (> 2048 bytes) -> 413 PAYLOAD_TOO_LARGE
    const oversized = await fetch(`${worker.baseUrl}/api/v1/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ padding: 'x'.repeat(3000) }),
    });
    expect(oversized.status).toBe(413);
    expect(((await oversized.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');

    // Unsupported HTTP method -> 405 METHOD_NOT_ALLOWED + Allow header
    const badMethod = await fetch(`${worker.baseUrl}/api/v1/health/live`, { method: 'DELETE' });
    expect(badMethod.status).toBe(405);
    expect(badMethod.headers.get('Allow')).toContain('GET');
    expect(((await badMethod.json()) as { code: string }).code).toBe('METHOD_NOT_ALLOWED');
  });

  it('rejects invalid wedding slugs and arbitrary query parameters on public wedding route', async () => {
    const badSlug = await fetch(`${worker.baseUrl}/api/v1/public/weddings/INVALID_SLUG!`);
    expect(badSlug.status).toBe(400);
    expect(((await badSlug.json()) as { code: string }).code).toBe('VALIDATION');

    const arbitraryQuery = await fetch(`${worker.baseUrl}/api/v1/public/weddings/alexander-isabelle?select=*&filter=guests`);
    expect(arbitraryQuery.status).toBe(400);
    expect(((await arbitraryQuery.json()) as { code: string }).code).toBe('VALIDATION');
  });

  it('enforces trusted-origin validation, strict CORS allowlist, and cross-site blocks', async () => {
    // Untrusted origin on GET -> 403 FORBIDDEN without reflecting ACAO
    const untrustedGet = await fetch(`${worker.baseUrl}/api/v1/health/live`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(untrustedGet.status).toBe(403);
    expect(untrustedGet.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(((await untrustedGet.json()) as { code: string }).code).toBe('FORBIDDEN');

    // Untrusted origin on OPTIONS preflight -> 403
    const untrustedPreflight = await fetch(`${worker.baseUrl}/api/v1/health/live`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(untrustedPreflight.status).toBe(403);

    // Trusted origin on OPTIONS preflight -> 204 with exact origin + credentials
    const trustedPreflight = await fetch(`${worker.baseUrl}/api/v1/health/live`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    expect(trustedPreflight.status).toBe(204);
    expect(trustedPreflight.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:5173');
    expect(trustedPreflight.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(trustedPreflight.headers.get('Vary')).toContain('Origin');

    // Cross-site mutating request -> 403 FORBIDDEN
    const crossSitePost = await fetch(`${worker.baseUrl}/api/v1/auth/sign-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    expect(crossSitePost.status).toBe(403);
    expect(((await crossSitePost.json()) as { code: string }).code).toBe('FORBIDDEN');
  });

  it('fails closed on protected routes even with forged Authorization, role, MFA, and wedding headers', async () => {
    const forgedHeaders = {
      Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhYWFhMDAwMSIsImFhbCI6ImFhbDIifQ.forged',
      'X-User-Id': 'aaaa0001-0000-4000-8000-000000000001',
      'X-Wedding-Id': '22222222-2222-4222-8222-222222222222',
      'X-User-Role': 'owner',
      'X-MFA-AAL': 'aal2',
      'X-Forwarded-For': '127.0.0.1',
    };

    const meRes = await fetch(`${worker.baseUrl}/api/v1/dashboard/me`, { headers: forgedHeaders });
    expect(meRes.status).toBe(401);
    expect(meRes.headers.get('Cache-Control')).toBe('no-store');
    expect(((await meRes.json()) as { code: string }).code).toBe('UNAUTHENTICATED');

    const guestsRes = await fetch(`${worker.baseUrl}/api/v1/guests`, { headers: forgedHeaders });
    expect(guestsRes.status).toBe(401);
    expect(((await guestsRes.json()) as { code: string }).code).toBe('UNAUTHENTICATED');
  });

  it('returns controlled 501 NOT_IMPLEMENTED for unimplemented Phase 3A–5 endpoints and 404 for unknown routes', async () => {
    const signInRes = await fetch(`${worker.baseUrl}/api/v1/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'not-implemented-yet' }),
    });
    expect(signInRes.status).toBe(501);
    expect(((await signInRes.json()) as { code: string }).code).toBe('NOT_IMPLEMENTED');

    const invRes = await fetch(`${worker.baseUrl}/api/v1/invitations/some-opaque-token`);
    expect(invRes.status).toBe(501);
    expect(((await invRes.json()) as { code: string }).code).toBe('NOT_IMPLEMENTED');

    const unknownRes = await fetch(`${worker.baseUrl}/api/v1/nonexistent-endpoint`);
    expect(unknownRes.status).toBe(404);
    expect(((await unknownRes.json()) as { code: string }).code).toBe('NOT_FOUND');
  });
});
