import type { WorkerConfig } from '../config/env';

/**
 * Local-only SMTP transport targeting the loopback Supabase Mailpit container
 * (`127.0.0.1:54325`) for non-GoTrue transactional notifications during Phase 3B
 * local development and integration testing (e.g. existing-user wedding invitations
 * and studio MFA recovery security notifications).
 *
 * Security invariants:
 * - Strictly restricted to loopback `127.0.0.1` in `local`/`development` modes.
 * - NEVER contacts external SMTP hosts, real email recipients, or Resend.
 * - Production transactional email delivery remains Phase 7.
 */

export interface LocalNotificationEmail {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody?: string;
}

export interface LocalEmailDeliveryAdapter {
  sendLocalEmail(config: WorkerConfig, message: LocalNotificationEmail): Promise<{ delivered: boolean; mode: 'local_mailpit' | 'skipped' }>;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function buildSmtpDataPayload(message: LocalNotificationEmail): string {
  const to = sanitizeHeaderValue(message.to);
  const subject = sanitizeHeaderValue(message.subject);
  const from = 'Wedding Studio <no-reply@local.wedding-studio.test>';
  const date = new Date().toUTCString();
  const body = (message.htmlBody ?? message.textBody).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
  const contentType = message.htmlBody ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8';

  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${date}`,
    'MIME-Version: 1.0',
    `Content-Type: ${contentType}`,
    '',
    body,
    '.',
    '',
  ].join('\r\n');
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

async function sendViaCloudflareSocket(
  message: LocalNotificationEmail,
  host: string,
  port: number,
): Promise<boolean> {
  if (!LOOPBACK_HOSTS.has(host.toLowerCase()) || !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    return false;
  }

  // Dynamic import keeps Vitest (Node) and Cloudflare Workers (`workerd`) both compatible.
  const modName = 'cloudflare:sockets';
  const mod = (await import(/* @vite-ignore */ modName)) as {
    connect: (addr: { hostname: string; port: number }) => {
      readable: ReadableStream<Uint8Array>;
      writable: WritableStream<Uint8Array>;
      close: () => Promise<void>;
    };
  };

  const socket = mod.connect({ hostname: host, port });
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
    await sendLine('MAIL FROM:<no-reply@local.wedding-studio.test>');
    await sendLine(`RCPT TO:<${sanitizeHeaderValue(message.to)}>`);
    await sendLine('DATA');
    await writer.write(encoder.encode(buildSmtpDataPayload(message)));
    const dataReply = await readReply();
    await sendLine('QUIT');
    return dataReply.startsWith('250') || dataReply.includes('250 ');
  } finally {
    try {
      reader.releaseLock();
      writer.releaseLock();
      await socket.close();
    } catch {
      // Ignore socket teardown errors after QUIT
    }
  }
}

export const defaultLocalEmailAdapter: LocalEmailDeliveryAdapter = {
  async sendLocalEmail(config, message) {
    // Strictly forbid loopback Mailpit in production (Phase 7 connects Resend).
    if (config.appEnv === 'production') {
      return { delivered: false, mode: 'skipped' };
    }

    try {
      const ok = await sendViaCloudflareSocket(
        message,
        config.mailpitSmtpHost || '127.0.0.1',
        config.mailpitSmtpPort || 54325,
      );
      return { delivered: ok, mode: ok ? 'local_mailpit' : 'skipped' };
    } catch {
      // Non-fatal in unit/runtime tests without Mailpit running; real integration tests verify delivery.
      return { delivered: false, mode: 'skipped' };
    }
  },
};
