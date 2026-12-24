import { describe, expect, it } from 'vitest';
import { resolveWorkerConfig, WorkerConfigError } from '../../config/env';
import {
  buildResendSendPayload,
  computeRetryBackoffSeconds,
  RESEND_IDEMPOTENCY_WINDOW_MS,
  ResendEmailProvider,
  type EmailDispatchMessage,
} from '../../services/emailProvider';
import {
  renderBrandedEmail,
  sanitizeEmailHeader,
} from '../../services/emailTemplates';
import {
  MAX_WEBHOOK_BODY_BYTES,
  signSvixWebhookPayload,
  verifySvixWebhookSignature,
} from '../../services/resendWebhook';

const VALID_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-test-anon-key-payload.sig';
const VALID_DISPATCH_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-email-dispatch-role.sig';
const TEST_WEBHOOK_SECRET = `whsec_${Buffer.from('phase7a-test-webhook-signing-key-32b!').toString('base64')}`;

const SAMPLE_MESSAGE: EmailDispatchMessage = {
  deliveryId: '11111111-1111-4111-8111-111111111111',
  idempotencyKey: 'batch-1:hh-1:invitation',
  fromDisplayName: 'Alexander & Isabelle',
  fromAddress: 'invitations@alexanderandisabelle.example',
  to: 'clara.vance@example.test',
  replyTo: 'concierge@alexanderandisabelle.example',
  subject: 'You are warmly invited',
  textBody: 'Dear Clara, you are invited.',
  htmlBody: '<p>Dear Clara, you are invited.</p>',
  weddingId: '22222222-2222-4222-8222-222222222222',
  kind: 'invitation',
};

describe('Phase 7A Email Infrastructure, Template Security, Resend Contract & Webhook Verification (unit)', () => {
  it('enforces environment isolation and fail-closed email config validation', () => {
    const localCfg = resolveWorkerConfig({
      APP_ENV: 'local',
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_ANON_KEY: VALID_ANON_KEY,
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
    });
    expect(localCfg.emailProvider).toBe('local_mailpit');

    const prodDisabled = resolveWorkerConfig({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://project-ref.supabase.co',
      SUPABASE_ANON_KEY: VALID_ANON_KEY,
      TRUSTED_ORIGINS: 'https://wedding.example.com',
    });
    expect(prodDisabled.emailProvider).toBe('disabled');

    // Local/dev must NEVER send live Resend requests
    expect(() =>
      resolveWorkerConfig({
        APP_ENV: 'local',
        SUPABASE_URL: 'http://127.0.0.1:54321',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_synthetic_contract_test_key_123456',
        RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
        EMAIL_FROM_ADDRESS: 'invitations@wedding.example.com',
        EMAIL_DISPATCH_DB_KEY: VALID_DISPATCH_KEY,
      }),
    ).toThrow(WorkerConfigError);

    // Production must reject local_mailpit
    expect(() =>
      resolveWorkerConfig({
        APP_ENV: 'production',
        SUPABASE_URL: 'https://project-ref.supabase.co',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'https://wedding.example.com',
        EMAIL_PROVIDER: 'local_mailpit',
      }),
    ).toThrow(WorkerConfigError);

    // Production with EMAIL_PROVIDER=resend fails closed without complete credentials
    expect(() =>
      resolveWorkerConfig({
        APP_ENV: 'production',
        SUPABASE_URL: 'https://project-ref.supabase.co',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'https://wedding.example.com',
        EMAIL_PROVIDER: 'resend',
      }),
    ).toThrow(WorkerConfigError);

    // Production rejects reserved/local sender domain even with full Resend config
    expect(() =>
      resolveWorkerConfig({
        APP_ENV: 'production',
        SUPABASE_URL: 'https://project-ref.supabase.co',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'https://wedding.example.com',
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_synthetic_contract_test_key_123456',
        RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
        EMAIL_FROM_ADDRESS: 'invitations@wedding.example.com',
        EMAIL_FROM_NAME: 'Alexander & Isabelle',
        EMAIL_DISPATCH_DB_KEY: VALID_DISPATCH_KEY,
      }),
    ).toThrow(WorkerConfigError);

    // Production with complete valid Resend config & real sender domain passes validation
    const prodReady = resolveWorkerConfig({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://project-ref.supabase.co',
      SUPABASE_ANON_KEY: VALID_ANON_KEY,
      TRUSTED_ORIGINS: 'https://wedding.example.com',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_synthetic_contract_test_key_123456',
      RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      EMAIL_FROM_ADDRESS: 'invitations@alexanderisabelle.wedding',
      EMAIL_FROM_NAME: 'Alexander & Isabelle',
      EMAIL_DISPATCH_DB_KEY: VALID_DISPATCH_KEY,
    });
    expect(prodReady.emailProvider).toBe('resend');
    expect(prodReady.emailFromAddress).toBe('invitations@alexanderisabelle.wedding');
  });

  it('escapes HTML/script payloads, strips CR/LF headers, and preserves Unicode in branded email templates', () => {
    const rendered = renderBrandedEmail({
      kind: 'invitation',
      customSubject: 'Invitation for {{salutation}}\r\nBcc: attacker@evil.example',
      localTestNotice: true,
      variables: {
        salutation: 'Dr. & Mrs. <script>alert(1)</script> Vance — café ✨',
        coupleNames: 'Alexander & Isabelle',
        weddingCity: 'Lake Como',
        weddingDate: 'September 18, 2027',
        rsvpDeadline: 'August 1, 2027',
        invitationLink: 'http://127.0.0.1:5173/invite/abc123token',
      },
    });

    expect(rendered.subject).not.toMatch(/[\r\n]/);
    expect(rendered.subject).toContain('Dr. & Mrs.');
    expect(rendered.htmlBody).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.htmlBody).not.toContain('<script>');
    expect(rendered.htmlBody).toContain('café ✨');
    expect(rendered.htmlBody).toContain('http://127.0.0.1:5173/invite/abc123token');
    expect(rendered.textBody).toContain('http://127.0.0.1:5173/invite/abc123token');
    expect(rendered.textBody).toContain('Captured locally via Mailpit for development testing');

    // Custom body omitting {{invitationLink}} still appends plain-text CTA URL to guarantee HTML/text parity
    const customNoLink = renderBrandedEmail({
      kind: 'invitation',
      customBody: 'Dear {{salutation}}, we hope to see you there!',
      variables: {
        salutation: 'Clara',
        coupleNames: 'Alexander & Isabelle',
        weddingCity: 'Lake Como',
        weddingDate: 'September 18, 2027',
        rsvpDeadline: 'August 1, 2027',
        invitationLink: 'http://127.0.0.1:5173/invite/parity-token',
      },
    });
    expect(customNoLink.htmlBody).toContain('http://127.0.0.1:5173/invite/parity-token');
    expect(customNoLink.textBody).toContain('Open Your Invitation: http://127.0.0.1:5173/invite/parity-token');
  });

  it('rejects unknown template variables, unsafe CTA URLs, and oversized template bodies', () => {
    expect(() =>
      renderBrandedEmail({
        kind: 'announcement',
        customBody: 'Hello {{salutation}}, here is {{unauthorized_secret}}.',
        variables: {
          salutation: 'Clara',
          coupleNames: 'Alexander & Isabelle',
          weddingCity: 'Lake Como',
          weddingDate: 'September 18, 2027',
          rsvpDeadline: 'August 1, 2027',
        },
      }),
    ).toThrow(/Unsupported template variable/);

    expect(() =>
      renderBrandedEmail({
        kind: 'invitation',
        variables: {
          salutation: 'Clara',
          coupleNames: 'Alexander & Isabelle',
          weddingCity: 'Lake Como',
          weddingDate: 'September 18, 2027',
          rsvpDeadline: 'August 1, 2027',
          invitationLink: 'javascript:alert(1)',
        },
      }),
    ).toThrow(/Email CTA link must use https/);

    expect(() =>
      renderBrandedEmail({
        kind: 'announcement',
        customBody: 'x'.repeat(33_000),
        variables: {
          salutation: 'Clara',
          coupleNames: 'Alexander & Isabelle',
          weddingCity: 'Lake Como',
          weddingDate: 'September 18, 2027',
          rsvpDeadline: 'August 1, 2027',
        },
      }),
    ).toThrow(/maximum allowed size/);

    expect(sanitizeEmailHeader('Hello\r\nBcc: spy@example.com')).toBe('Hello Bcc: spy@example.com');
  });

  it('constructs Resend API request contract accurately and classifies 200 accepted responses (mocked HTTP)', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ id: 're_msg_01HXYZ1234567890' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const payload = buildResendSendPayload(SAMPLE_MESSAGE);
    expect(payload.to).toEqual(['clara.vance@example.test']);
    expect(payload.reply_to).toBe('concierge@alexanderandisabelle.example');
    expect(payload.headers['X-Entity-Ref-ID']).toBe(SAMPLE_MESSAGE.deliveryId);

    const provider = new ResendEmailProvider({
      apiKey: 're_synthetic_contract_test_key_123456',
      fetchImpl: mockFetch,
    });

    const result = await provider.send(SAMPLE_MESSAGE);
    expect(capturedUrl).toBe('https://api.resend.com/emails');
    expect(capturedInit?.method).toBe('POST');
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_synthetic_contract_test_key_123456');
    expect(headers['Idempotency-Key']).toBe('batch-1:hh-1:invitation');
    expect(result).toEqual({
      outcome: 'accepted',
      providerMode: 'resend',
      providerMessageId: 're_msg_01HXYZ1234567890',
    });
  });

  it('classifies Resend 429, 5xx, 401/403, 422, and ambiguous network failures accurately (mocked HTTP)', async () => {
    const cases: Array<{
      name: string;
      fetchImpl: typeof fetch;
      expectedOutcome: 'temporary_failure' | 'permanent_failure' | 'unknown_outcome';
      expectedCode: string;
      expectedRetryAfter?: number;
    }> = [
      {
        name: '429 rate limit with Retry-After',
        fetchImpl: async () =>
          new Response(JSON.stringify({ message: 'Too many requests' }), {
            status: 429,
            headers: { 'Retry-After': '45' },
          }),
        expectedOutcome: 'temporary_failure',
        expectedCode: 'RATE_LIMITED',
        expectedRetryAfter: 45,
      },
      {
        name: '503 provider unavailable',
        fetchImpl: async () =>
          new Response(JSON.stringify({ message: 'Upstream maintenance' }), { status: 503 }),
        expectedOutcome: 'temporary_failure',
        expectedCode: 'PROVIDER_HTTP_503',
      },
      {
        name: '401 invalid API key',
        fetchImpl: async () =>
          new Response(JSON.stringify({ message: 'API key is invalid' }), { status: 401 }),
        expectedOutcome: 'permanent_failure',
        expectedCode: 'PROVIDER_AUTH_ERROR',
      },
      {
        name: '422 invalid recipient',
        fetchImpl: async () =>
          new Response(JSON.stringify({ message: 'Invalid recipient address' }), { status: 422 }),
        expectedOutcome: 'permanent_failure',
        expectedCode: 'INVALID_RECIPIENT',
      },
      {
        name: 'network abort -> unknown_outcome',
        fetchImpl: async () => {
          throw new TypeError('network reset after socket write');
        },
        expectedOutcome: 'unknown_outcome',
        expectedCode: 'NETWORK_AMBIGUOUS',
      },
    ];

    for (const c of cases) {
      const provider = new ResendEmailProvider({
        apiKey: 're_synthetic_contract_test_key_123456',
        fetchImpl: c.fetchImpl,
      });
      const out = await provider.send(SAMPLE_MESSAGE);
      expect(out.outcome, c.name).toBe(c.expectedOutcome);
      if ('failureCode' in out) {
        expect(out.failureCode, c.name).toBe(c.expectedCode);
      }
      if (c.expectedRetryAfter !== undefined && out.outcome === 'temporary_failure') {
        expect(out.retryAfterSeconds, c.name).toBe(c.expectedRetryAfter);
      }
    }

    expect(RESEND_IDEMPOTENCY_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    const b1 = computeRetryBackoffSeconds(1);
    const b2 = computeRetryBackoffSeconds(2);
    expect(b1).toBeGreaterThanOrEqual(30);
    expect(b1).toBeLessThanOrEqual(45);
    expect(b2).toBeGreaterThanOrEqual(120);
    expect(b2).toBeLessThanOrEqual(160);
    expect(computeRetryBackoffSeconds(1, 90)).toBeGreaterThanOrEqual(90);
    expect(computeRetryBackoffSeconds(10, 99999)).toBe(3600);
  });

  it('verifies valid Svix HMAC-SHA256 webhook signatures and rejects tampered, wrong-secret, expired, and oversized webhooks', async () => {
    const nowEpoch = 1_760_000_000;
    const svixId = 'msg_2pTestSvixId001';
    const rawBody = JSON.stringify({
      type: 'email.delivered',
      created_at: '2026-10-10T12:00:00.000Z',
      data: {
        email_id: 're_msg_01HXYZ1234567890',
        to: ['clara.vance@example.test'],
      },
    });

    const validSig = await signSvixWebhookPayload({
      secret: TEST_WEBHOOK_SECRET,
      svixId,
      svixTimestamp: nowEpoch,
      rawBody,
    });

    // Single valid signature passes
    const verified = await verifySvixWebhookSignature({
      secret: TEST_WEBHOOK_SECRET,
      rawBody,
      svixId,
      svixTimestamp: String(nowEpoch),
      svixSignature: validSig,
      nowEpochSeconds: nowEpoch + 10,
    });
    expect(verified).toEqual({ svixId, svixTimestamp: nowEpoch });

    // Multi-signature header during secret rotation passes when one matches
    const rotated = await verifySvixWebhookSignature({
      secret: TEST_WEBHOOK_SECRET,
      rawBody,
      svixId,
      svixTimestamp: String(nowEpoch),
      svixSignature: `v1,${Buffer.from('invalid-old-mac-signature-bytes!!').toString('base64')} ${validSig}`,
      nowEpochSeconds: nowEpoch + 5,
    });
    expect(rotated.svixId).toBe(svixId);

    // Tampered raw body (even single trailing space) MUST fail
    await expect(
      verifySvixWebhookSignature({
        secret: TEST_WEBHOOK_SECRET,
        rawBody: `${rawBody} `,
        svixId,
        svixTimestamp: String(nowEpoch),
        svixSignature: validSig,
        nowEpochSeconds: nowEpoch + 5,
      }),
    ).rejects.toMatchObject({ status: 401 });

    // Wrong secret MUST fail
    await expect(
      verifySvixWebhookSignature({
        secret: `whsec_${Buffer.from('completely-different-signing-key!!').toString('base64')}`,
        rawBody,
        svixId,
        svixTimestamp: String(nowEpoch),
        svixSignature: validSig,
        nowEpochSeconds: nowEpoch + 5,
      }),
    ).rejects.toMatchObject({ status: 401 });

    // Expired timestamp (>300s old) MUST fail (anti-replay)
    await expect(
      verifySvixWebhookSignature({
        secret: TEST_WEBHOOK_SECRET,
        rawBody,
        svixId,
        svixTimestamp: String(nowEpoch - 301),
        svixSignature: await signSvixWebhookPayload({
          secret: TEST_WEBHOOK_SECRET,
          svixId,
          svixTimestamp: nowEpoch - 301,
          rawBody,
        }),
        nowEpochSeconds: nowEpoch,
      }),
    ).rejects.toMatchObject({ status: 401 });

    // Missing headers MUST fail
    await expect(
      verifySvixWebhookSignature({
        secret: TEST_WEBHOOK_SECRET,
        rawBody,
        svixId: null,
        svixTimestamp: String(nowEpoch),
        svixSignature: validSig,
        nowEpochSeconds: nowEpoch,
      }),
    ).rejects.toMatchObject({ status: 401 });

    // Oversized body MUST fail with 413
    await expect(
      verifySvixWebhookSignature({
        secret: TEST_WEBHOOK_SECRET,
        rawBody: 'a'.repeat(MAX_WEBHOOK_BODY_BYTES + 10),
        svixId,
        svixTimestamp: String(nowEpoch),
        svixSignature: validSig,
        nowEpochSeconds: nowEpoch,
      }),
    ).rejects.toMatchObject({ status: 413 });
  });
});
