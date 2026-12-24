import type { WorkerConfig } from '../config/env';
import { formatSenderHeader, sanitizeEmailHeader } from './emailTemplates';

/**
 * Phase 7A Email Provider Abstraction:
 *   1. `LocalMailpitEmailProvider`: Real multipart/alternative (plain text +
 *      HTML) SMTP delivery strictly to isolated loopback Mailpit (`127.0.0.1:54325`)
 *      in `local`/`development` mode.
 *   2. `ResendEmailProvider`: Production-capable HTTP adapter targeting
 *      `POST https://api.resend.com/emails` with Bearer auth, 24-hour
 *      `Idempotency-Key` support, privacy defaults (no open/click link
 *      rewriting), and structured error classification.
 *
 * Security Invariants:
 * - Production mode fails closed if `EMAIL_PROVIDER` is `disabled` or missing
 *   validated Resend credentials; NEVER silently falls back to Mailpit or demo.
 * - Local/development mode NEVER sends live requests to `api.resend.com`.
 */

export interface EmailDispatchMessage {
  readonly deliveryId: string;
  readonly idempotencyKey: string;
  readonly fromDisplayName: string;
  readonly fromAddress: string;
  readonly to: string;
  readonly replyTo?: string;
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody: string;
  readonly weddingId: string;
  readonly kind: string;
}

export type ProviderDispatchOutcome =
  | {
      readonly outcome: 'accepted';
      readonly providerMode: 'local_mailpit' | 'resend';
      readonly providerMessageId: string;
    }
  | {
      readonly outcome: 'temporary_failure';
      readonly providerMode: 'local_mailpit' | 'resend';
      readonly failureCode: string;
      readonly errorReason: string;
      readonly retryAfterSeconds?: number;
    }
  | {
      readonly outcome: 'permanent_failure';
      readonly providerMode: 'local_mailpit' | 'resend';
      readonly failureCode: string;
      readonly errorReason: string;
    }
  | {
      readonly outcome: 'unknown_outcome';
      readonly providerMode: 'local_mailpit' | 'resend';
      readonly failureCode: string;
      readonly errorReason: string;
    };

export interface EmailProvider {
  readonly mode: 'local_mailpit' | 'resend';
  send(message: EmailDispatchMessage): Promise<ProviderDispatchOutcome>;
}

/**
 * Resend retains `Idempotency-Key` deduplication for 24 hours.
 * Retrying an ambiguous/timed-out send beyond 24 hours risks duplicate delivery
 * and MUST transition to `unknown_outcome` for manual reconciliation.
 */
export const RESEND_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Bounded exponential backoff schedule in seconds with deterministic jitter.
 */
export function computeRetryBackoffSeconds(attemptCount: number, retryAfterSeconds?: number): number {
  const baseSteps = [30, 120, 600, 1800, 3600];
  const idx = Math.max(0, Math.min(baseSteps.length - 1, attemptCount - 1));
  const base = baseSteps[idx]!;
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return Math.min(3600, Math.max(base, Math.ceil(retryAfterSeconds)));
  }
  // Bounded deterministic jitter (+0..15%)
  const jitter = Math.floor(base * 0.1 * ((attemptCount * 7) % 10) * 0.15);
  return Math.min(3600, base + jitter);
}

// =============================================================================
// 1. Local Mailpit Multipart SMTP Provider (Loopback Only)
// =============================================================================

function escapeDotStuffing(text: string): string {
  return text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

export function buildMultipartMimePayload(message: EmailDispatchMessage): string {
  const boundary = `----=_WeddingPart_${message.deliveryId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}`;
  const from = formatSenderHeader(message.fromDisplayName, message.fromAddress);
  const to = sanitizeEmailHeader(message.to, 254);
  const subject = sanitizeEmailHeader(message.subject, 240);
  const replyTo = message.replyTo ? sanitizeEmailHeader(message.replyTo, 254) : undefined;
  const date = new Date().toUTCString();

  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${subject}`,
    `Date: ${date}`,
    `Message-ID: <${message.deliveryId}@local.wedding-studio.test>`,
    `X-Entity-Ref-ID: ${sanitizeEmailHeader(message.deliveryId, 80)}`,
    `X-Wedding-Idempotency-Key: ${sanitizeEmailHeader(message.idempotencyKey, 160)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];

  return [
    ...headers,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    escapeDotStuffing(message.textBody),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    escapeDotStuffing(message.htmlBody),
    '',
    `--${boundary}--`,
    '.',
    '',
  ].join('\r\n');
}

export class LocalMailpitEmailProvider implements EmailProvider {
  readonly mode = 'local_mailpit' as const;
  private readonly host: string;
  private readonly port: number;

  constructor(host = '127.0.0.1', port = 54325) {
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host.toLowerCase())) {
      throw new Error('LocalMailpitEmailProvider strictly permits loopback hosts only.');
    }
    this.host = host;
    this.port = port;
  }

  async send(message: EmailDispatchMessage): Promise<ProviderDispatchOutcome> {
    try {
      const modName = 'cloudflare:sockets';
      const mod = (await import(/* @vite-ignore */ modName)) as {
        connect: (addr: { hostname: string; port: number }) => {
          readable: ReadableStream<Uint8Array>;
          writable: WritableStream<Uint8Array>;
          close: () => Promise<void>;
        };
      };

      const socket = mod.connect({ hostname: this.host, port: this.port });
      const writer = socket.writable.getWriter();
      const reader = socket.readable.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();

      const readReply = async (): Promise<string> => {
        const chunk = await reader.read();
        return chunk.value ? decoder.decode(chunk.value) : '';
      };

      const sendLine = async (line: string): Promise<string> => {
        await writer.write(encoder.encode(`${line}\r\n`));
        return readReply();
      };

      try {
        await readReply(); // 220 banner
        await sendLine('EHLO wedding-site.local');
        await sendLine(`MAIL FROM:<${sanitizeEmailHeader(message.fromAddress, 254)}>`);
        await sendLine(`RCPT TO:<${sanitizeEmailHeader(message.to, 254)}>`);
        await sendLine('DATA');
        await writer.write(encoder.encode(buildMultipartMimePayload(message)));
        const dataReply = await readReply();
        await sendLine('QUIT');

        if (dataReply.startsWith('250') || dataReply.includes('250 ')) {
          return {
            outcome: 'accepted',
            providerMode: 'local_mailpit',
            providerMessageId: `mailpit_${message.deliveryId}`,
          };
        }
        return {
          outcome: 'temporary_failure',
          providerMode: 'local_mailpit',
          failureCode: 'SMTP_REJECTED',
          errorReason: 'Local Mailpit rejected DATA payload.',
        };
      } finally {
        try {
          reader.releaseLock();
          writer.releaseLock();
          await socket.close();
        } catch {
          // Ignore teardown errors
        }
      }
    } catch {
      return {
        outcome: 'temporary_failure',
        providerMode: 'local_mailpit',
        failureCode: 'SMTP_UNREACHABLE',
        errorReason: 'Local Mailpit SMTP server is unreachable.',
      };
    }
  }
}

// =============================================================================
// 2. Production-Capable Resend HTTP Adapter (`POST https://api.resend.com/emails`)
// =============================================================================

export interface ResendSendPayload {
  readonly from: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly reply_to?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly tags: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

export function buildResendSendPayload(message: EmailDispatchMessage): ResendSendPayload {
  const from = formatSenderHeader(message.fromDisplayName, message.fromAddress);
  const to = sanitizeEmailHeader(message.to, 254);
  const subject = sanitizeEmailHeader(message.subject, 240);
  const replyTo = message.replyTo ? sanitizeEmailHeader(message.replyTo, 254) : undefined;

  return {
    from,
    to: [to],
    subject,
    html: message.htmlBody,
    text: message.textBody,
    ...(replyTo ? { reply_to: replyTo } : {}),
    headers: {
      'X-Entity-Ref-ID': sanitizeEmailHeader(message.deliveryId, 80),
    },
    tags: [
      { name: 'category', value: message.kind.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) },
    ],
  };
}

export class ResendEmailProvider implements EmailProvider {
  readonly mode = 'resend' as const;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: { apiKey: string; fetchImpl?: typeof fetch; endpoint?: string }) {
    if (!options.apiKey || !options.apiKey.startsWith('re_')) {
      throw new Error('ResendEmailProvider requires a valid server-side Resend API key.');
    }
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? 'https://api.resend.com/emails';
  }

  async send(message: EmailDispatchMessage): Promise<ProviderDispatchOutcome> {
    const payload = buildResendSendPayload(message);
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': sanitizeEmailHeader(message.idempotencyKey, 256),
        },
        body: JSON.stringify(payload),
      });
    } catch {
      // Network interruption after transmission has an ambiguous outcome; caller
      // retries safely within Resend's 24h idempotency window or marks unknown_outcome.
      return {
        outcome: 'unknown_outcome',
        providerMode: 'resend',
        failureCode: 'NETWORK_AMBIGUOUS',
        errorReason: 'Network interruption while communicating with Resend; provider acceptance uncertain.',
      };
    }

    const body = (await response.json().catch(() => null)) as { id?: string; name?: string; message?: string } | null;

    if (response.ok && body?.id) {
      return {
        outcome: 'accepted',
        providerMode: 'resend',
        providerMessageId: String(body.id),
      };
    }

    if (response.status === 429) {
      const retryAfterRaw = response.headers.get('retry-after');
      const retryAfterSeconds = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : undefined;
      return {
        outcome: 'temporary_failure',
        providerMode: 'resend',
        failureCode: 'RATE_LIMITED',
        errorReason: 'Resend API rate limit reached; retry scheduled with backoff.',
        ...(Number.isFinite(retryAfterSeconds) ? { retryAfterSeconds } : {}),
      };
    }

    if (response.status >= 500) {
      return {
        outcome: 'temporary_failure',
        providerMode: 'resend',
        failureCode: `PROVIDER_HTTP_${response.status}`,
        errorReason: 'Temporary Resend service error.',
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        outcome: 'permanent_failure',
        providerMode: 'resend',
        failureCode: 'PROVIDER_AUTH_ERROR',
        errorReason: 'Email provider authentication or verified domain authorization failed.',
      };
    }

    return {
      outcome: 'permanent_failure',
      providerMode: 'resend',
      failureCode: response.status === 422 ? 'INVALID_RECIPIENT' : `PROVIDER_HTTP_${response.status}`,
      errorReason: body?.message ? String(body.message).slice(0, 240) : 'Email rejected by provider validation.',
    };
  }
}

export function resolveEmailProvider(config: WorkerConfig): EmailProvider | null {
  if (config.emailProvider === 'disabled') {
    return null;
  }
  if (config.emailProvider === 'local_mailpit') {
    if (config.appEnv === 'production') {
      throw new Error('Local Mailpit provider is strictly forbidden in production.');
    }
    return new LocalMailpitEmailProvider(config.mailpitSmtpHost, config.mailpitSmtpPort);
  }
  if (config.emailProvider === 'resend') {
    if (config.appEnv !== 'production' || !config.resendApiKey) {
      throw new Error('Resend provider is restricted to properly configured production environments.');
    }
    return new ResendEmailProvider({ apiKey: config.resendApiKey });
  }
  return null;
}
