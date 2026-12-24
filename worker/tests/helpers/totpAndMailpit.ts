import { createHmac } from 'node:crypto';

/**
 * Pure RFC 6238 TOTP generator + Local Mailpit (`http://127.0.0.1:54324`) helper
 * used ONLY by local integration tests against real local Supabase GoTrue.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(encoded: string): Buffer {
  const clean = encoded.toUpperCase().replace(/=+$/g, '').replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpCode(base32Secret: string, timestampMs = Date.now(), stepSeconds = 30): string {
  const key = base32Decode(base32Secret);
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x1_0000_0000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);

  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export interface MailpitMessageDetail {
  readonly ID: string;
  readonly Subject: string;
  readonly Text: string;
  readonly HTML: string;
  readonly To: Array<{ Address: string }>;
  readonly Created: string;
}

export async function waitForMailpitMessage(
  mailpitBaseUrl: string,
  recipientEmail: string,
  subjectIncludes?: string,
  timeoutMs = 15_000,
): Promise<MailpitMessageDetail> {
  const deadline = Date.now() + timeoutMs;
  const targetEmail = recipientEmail.toLowerCase();

  while (Date.now() < deadline) {
    const listRes = await fetch(`${mailpitBaseUrl}/api/v1/messages?limit=50`);
    if (listRes.ok) {
      const list = (await listRes.json()) as {
        messages?: Array<{ ID: string; Subject?: string; To?: Array<{ Address?: string }> }>;
      };
      for (const msg of list.messages ?? []) {
        const toMatch = (msg.To ?? []).some((t) => t.Address?.toLowerCase() === targetEmail);
        const subjMatch = !subjectIncludes || (msg.Subject ?? '').toLowerCase().includes(subjectIncludes.toLowerCase());
        if (toMatch && subjMatch) {
          const detailRes = await fetch(`${mailpitBaseUrl}/api/v1/message/${encodeURIComponent(msg.ID)}`);
          if (detailRes.ok) {
            return (await detailRes.json()) as MailpitMessageDetail;
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  throw new Error(`Timed out waiting for local Mailpit email to ${recipientEmail} (${subjectIncludes ?? 'any subject'})`);
}

export async function clearMailpitMessages(mailpitBaseUrl: string): Promise<void> {
  await fetch(`${mailpitBaseUrl}/api/v1/messages`, { method: 'DELETE' }).catch(() => {});
}

export function extractQueryParamFromEmail(email: MailpitMessageDetail, paramName: string): string | null {
  const haystack = `${email.HTML ?? ''}\n${email.Text ?? ''}`.replace(/&amp;/g, '&');
  const re = new RegExp(`[?&]${paramName}=([A-Za-z0-9._~%-]+)`);
  const m = haystack.match(re);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}
