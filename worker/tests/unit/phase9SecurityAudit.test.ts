import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { redactSensitiveData, REDACTED } from '../../logging/logger';
import { LocalMemoryRateLimiter } from '../../middleware/rateLimit';
import { updateWeddingPayloadSchema } from '../../schemas/weddingSettings';
import { MAX_WEBHOOK_BODY_BYTES } from '../../services/resendWebhook';
// @ts-expect-error ESM helper script without .d.ts
import { assertLoopbackHttpUrl, assertValidLocalPort, parseJsonc } from '../../../scripts/local-supabase-config.mjs';

const BASE_ENV = {
  APP_ENV: 'local',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.local-test-sig',
  TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
  RATE_LIMIT_MAX_REQUESTS: '500',
  RATE_LIMIT_WINDOW_MS: '60000',
  RESEND_WEBHOOK_SECRET: 'whsec_dGVzdF9zZWNyZXRfMTIzNDU2Nzg5MDEyMzQ1Njc4OTA=',
  LOG_LEVEL: 'error',
};

function buildMinimalValidWeddingPayload(overrides: Record<string, unknown> = {}) {
  return {
    couple: {
      partnerOne: { firstName: 'Alexander', lastName: 'Hartley' },
      partnerTwo: { firstName: 'Isabelle', lastName: 'Moreau' },
    },
    timeZone: 'Europe/Rome',
    timeZoneLabel: 'CEST',
    location: { city: 'Montalcino', region: 'Tuscany', country: 'Italy' },
    hero: { kicker: 'Together with their families', statement: 'Join us in Tuscany' },
    letter: { opening: ['Dearest friends'], hostLine: 'With love' },
    venues: [
      {
        id: 'v-1',
        name: 'Villa Aurelia',
        city: 'Montalcino',
        country: 'Italy',
        mapLinks: {
          google: 'https://maps.google.com/?q=Montalcino',
          apple: 'https://maps.apple.com/?q=Montalcino',
        },
      },
    ],
    ceremony: {
      id: 'ceremony',
      kind: 'ceremony',
      title: 'The Ceremony',
      venueId: 'v-1',
      start: '2027-06-19T15:00:00.000Z',
      end: '2027-06-19T16:00:00.000Z',
    },
    reception: {
      id: 'reception',
      kind: 'reception',
      title: 'The Reception',
      venueId: 'v-1',
      start: '2027-06-19T17:00:00.000Z',
      end: '2027-06-19T23:00:00.000Z',
    },
    contact: { name: 'Elena', role: 'Planner', email: 'planner@example.test' },
    rsvp: {
      deadline: '2027-05-01T23:59:59.000Z',
      editableUntil: '2027-05-15T23:59:59.000Z',
    },
    ...overrides,
  };
}

describe('Phase 9 security audit & local portability regressions', () => {
  it('emits strict API CSP, Referrer-Policy: no-referrer, and COOP headers on success and error responses, plus ships static public/_headers', async () => {
    const app = createApp();

    const okRes = await app.request('http://127.0.0.1/api/v1/health/live', {}, BASE_ENV);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(okRes.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(okRes.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(okRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(okRes.headers.get('X-Frame-Options')).toBe('DENY');
    expect(okRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');

    const errRes = await app.request('http://127.0.0.1/api/v1/does-not-exist', {}, BASE_ENV);
    expect(errRes.status).toBe(404);
    expect(errRes.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(errRes.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(errRes.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');

    const staticHeaders = readFileSync(join(process.cwd(), 'public', '_headers'), 'utf8');
    const cspLine = staticHeaders.split(/\r?\n/).find((l) => l.trim().startsWith('Content-Security-Policy:')) ?? '';
    expect(cspLine).toContain('Content-Security-Policy:');
    expect(cspLine).toContain("frame-ancestors 'none'");
    expect(cspLine).not.toContain('unsafe-eval');
    expect(staticHeaders).toContain('X-Frame-Options: DENY');
    expect(staticHeaders).toContain('Referrer-Policy: no-referrer');
  });

  it('rejects Origin: null, untrusted origins, and cross-site mutations without reflecting Access-Control-Allow-Origin', async () => {
    const app = createApp();

    const nullOriginRes = await app.request(
      'http://127.0.0.1/api/v1/health/live',
      { headers: { Origin: 'null' } },
      BASE_ENV,
    );
    expect(nullOriginRes.status).toBe(403);
    expect(nullOriginRes.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const evilOriginRes = await app.request(
      'http://127.0.0.1/api/v1/health/live',
      { headers: { Origin: 'https://attacker.example' } },
      BASE_ENV,
    );
    expect(evilOriginRes.status).toBe(403);
    expect(evilOriginRes.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const crossSitePost = await app.request(
      'http://127.0.0.1/api/v1/guest/invitations/verify',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ token: 'invalid' }),
      },
      BASE_ENV,
    );
    expect(crossSitePost.status).toBe(403);
  });

  it('enforces dedicated rate limiting on public guest invitation verification and guest RSVP submission', async () => {
    const app = createApp({
      rateLimiter: new LocalMemoryRateLimiter(),
      loginRateLimiter: new LocalMemoryRateLimiter(),
    });

    // 30 allowed verification attempts, 31st must fail with 429 RATE_LIMITED
    for (let i = 0; i < 30; i += 1) {
      const res = await app.request(
        'http://127.0.0.1/api/v1/guest/invitations/verify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'bad-token' }),
        },
        BASE_ENV,
      );
      expect(res.status).toBe(404);
    }

    const throttledVerify = await app.request(
      'http://127.0.0.1/api/v1/guest/invitations/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'bad-token' }),
      },
      BASE_ENV,
    );
    expect(throttledVerify.status).toBe(429);

    // 30 allowed RSVP submit attempts, 31st must fail with 429 RATE_LIMITED
    for (let i = 0; i < 30; i += 1) {
      const res = await app.request(
        'http://127.0.0.1/api/v1/guest/rsvp',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
        BASE_ENV,
      );
      expect(res.status).toBe(400);
    }

    const throttledRsvp = await app.request(
      'http://127.0.0.1/api/v1/guest/rsvp',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      BASE_ENV,
    );
    expect(throttledRsvp.status).toBe(429);
  });

  it('rejects javascript:, data:, and vbscript: URLs in wedding registry and accommodation schemas', () => {
    const valid = updateWeddingPayloadSchema.safeParse(
      buildMinimalValidWeddingPayload({
        accommodations: [{ id: 'h1', name: 'Hotel', bookingUrl: 'https://hotel.example/book' }],
        registry: [{ id: 'r1', title: 'Honeymoon Fund', url: 'https://registry.example/fund' }],
      }),
    );
    expect(valid.success).toBe(true);

    const xssRegistry = updateWeddingPayloadSchema.safeParse(
      buildMinimalValidWeddingPayload({
        registry: [{ id: 'r1', title: 'Bad Link', url: 'javascript:alert(1)' }],
      }),
    );
    expect(xssRegistry.success).toBe(false);

    const xssHotel = updateWeddingPayloadSchema.safeParse(
      buildMinimalValidWeddingPayload({
        accommodations: [{ id: 'h1', name: 'Bad Hotel', bookingUrl: 'data:text/html,<script>alert(1)</script>' }],
      }),
    );
    expect(xssHotel.success).toBe(false);

    const vbscriptRegistry = updateWeddingPayloadSchema.safeParse(
      buildMinimalValidWeddingPayload({
        registry: [{ id: 'r1', title: 'Bad Link', url: 'vbscript:msgbox(1)' }],
      }),
    );
    expect(vbscriptRegistry.success).toBe(false);
  });

  it('rejects oversized webhook Content-Length before reading payload and redacts MFA QR / otpauth / email body secrets in logs', async () => {
    const app = createApp();
    const oversized = await app.request(
      'http://127.0.0.1/api/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_WEBHOOK_BODY_BYTES + 1024),
        },
        body: '{}',
      },
      BASE_ENV,
    );
    expect(oversized.status).toBe(413);

    const redacted = redactSensitiveData({
      qrCode: 'data:image/svg+xml;base64,SECRET',
      uri: 'otpauth://totp/Wedding:owner@example.test?secret=JBSWY3DPEHPK3PXP&issuer=Wedding',
      recoveryCode: 'RC-9999',
      webhookSecret: 'whsec_123456',
      svixSignature: 'v1,abc123',
      bodyHtml: '<p>Private invitation link</p>',
      messageBody: 'Private congratulations note',
      safeField: 'wedding-ok',
    }) as Record<string, unknown>;

    expect(redacted.qrCode).toBe(REDACTED);
    expect(redacted.uri).toBe(REDACTED);
    expect(redacted.recoveryCode).toBe(REDACTED);
    expect(redacted.webhookSecret).toBe(REDACTED);
    expect(redacted.svixSignature).toBe(REDACTED);
    expect(redacted.bodyHtml).toBe(REDACTED);
    expect(redacted.messageBody).toBe(REDACTED);
    expect(redacted.safeField).toBe('wedding-ok');
  });

  it('validates dynamic local Supabase port discovery and strictly rejects non-loopback or malformed endpoints', () => {
    expect(assertLoopbackHttpUrl('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321');
    expect(assertLoopbackHttpUrl('http://localhost:55321/rest/v1')).toBe('http://localhost:55321');
    expect(() => assertLoopbackHttpUrl('https://evil.example.com:54321')).toThrow(/non-loopback/i);
    expect(() => assertLoopbackHttpUrl('http://192.168.1.50:54321')).toThrow(/non-loopback/i);
    expect(() => assertLoopbackHttpUrl('http://user:pass@127.0.0.1:54321')).toThrow(/credentials/i);
    expect(() => assertLoopbackHttpUrl('javascript:alert(1)')).toThrow(/protocol/i);

    expect(assertValidLocalPort(54325, 'mailpit')).toBe(54325);
    expect(assertValidLocalPort('55325', 'mailpit')).toBe(55325);
    expect(() => assertValidLocalPort(80, 'mailpit')).toThrow(/1024-65535/);
    expect(() => assertValidLocalPort(70000, 'mailpit')).toThrow(/1024-65535/);

    const parsed = parseJsonc(`{
      // Comment with URL http://127.0.0.1:54321
      "api": { "port": 55321, },
      /* block comment */
      "local_smtp": { "port": 55324, "smtp_port": 55325, },
    }`);
    expect(parsed.api.port).toBe(55321);
    expect(parsed.local_smtp.smtp_port).toBe(55325);
  });
});
