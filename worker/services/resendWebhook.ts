import { Errors } from '../errors/apiError';

/**
 * Phase 7A Resend / Svix Webhook Signature Verification (Web Crypto Native).
 *
 * Implements the official Svix Standard Webhooks specification used by Resend:
 * - Required headers: `svix-id`, `svix-timestamp`, `svix-signature`.
 * - Secret format: `whsec_<base64-key>`.
 * - Signed payload: `${svixId}.${svixTimestamp}.${rawBody}` (strictly the
 *   exact unparsed raw request body!).
 * - Replay protection: rejects timestamps older/newer than `toleranceSeconds`
 *   (default 300 seconds = 5 minutes).
 * - Constant-time signature verification across space-delimited `v1,<base64>`
 *   entries to support zero-downtime webhook secret rotation.
 */

export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;
export const MAX_WEBHOOK_BODY_BYTES = 65_536;

export interface VerifiedWebhookHeaders {
  readonly svixId: string;
  readonly svixTimestamp: number;
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export async function signSvixWebhookPayload(params: {
  secret: string;
  svixId: string;
  svixTimestamp: number;
  rawBody: string;
}): Promise<string> {
  const rawKeyB64 = params.secret.startsWith('whsec_') ? params.secret.slice(6) : params.secret;
  const keyBytes = decodeBase64Bytes(rawKeyB64);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signedContent = `${params.svixId}.${params.svixTimestamp}.${params.rawBody}`;
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(signedContent)));
  return `v1,${encodeBase64Bytes(mac)}`;
}

export async function verifySvixWebhookSignature(params: {
  secret: string;
  rawBody: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  nowEpochSeconds?: number;
  toleranceSeconds?: number;
}): Promise<VerifiedWebhookHeaders> {
  if (new TextEncoder().encode(params.rawBody).byteLength > MAX_WEBHOOK_BODY_BYTES) {
    throw Errors.payloadTooLarge('Webhook payload exceeds maximum allowed size.');
  }
  const svixId = (params.svixId ?? '').trim();
  const svixTimestampRaw = (params.svixTimestamp ?? '').trim();
  const svixSignature = (params.svixSignature ?? '').trim();

  if (!svixId || !svixTimestampRaw || !svixSignature) {
    throw Errors.unauthenticated('Missing required webhook signature headers.');
  }

  if (!/^\d{9,12}$/.test(svixTimestampRaw)) {
    throw Errors.unauthenticated('Malformed webhook timestamp header.');
  }

  const svixTimestamp = Number.parseInt(svixTimestampRaw, 10);
  const nowSec = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = params.toleranceSeconds ?? WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;

  if (Math.abs(nowSec - svixTimestamp) > tolerance) {
    throw Errors.unauthenticated('Webhook timestamp outside allowed tolerance window.');
  }

  const rawKeyB64 = params.secret.startsWith('whsec_') ? params.secret.slice(6) : params.secret;
  let keyBytes: Uint8Array;
  try {
    keyBytes = decodeBase64Bytes(rawKeyB64);
  } catch {
    throw Errors.notConfigured('Webhook signing secret is misconfigured.');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signedContent = `${svixId}.${svixTimestamp}.${params.rawBody}`;
  const expectedMac = new Uint8Array(
    await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(signedContent)),
  );

  // Header may contain multiple space-separated versioned signatures (`v1,<b64> v1,<b64>`)
  const entries = svixSignature.split(/\s+/).filter(Boolean);
  let matched = false;
  for (const entry of entries) {
    const [version, sigB64] = entry.split(',');
    if (version !== 'v1' || !sigB64) continue;
    try {
      const candidateBytes = decodeBase64Bytes(sigB64);
      if (constantTimeEqual(expectedMac, candidateBytes)) {
        matched = true;
        break;
      }
    } catch {
      // Ignore malformed signature token
    }
  }

  if (!matched) {
    throw Errors.unauthenticated('Invalid webhook signature.');
  }

  return { svixId, svixTimestamp };
}
