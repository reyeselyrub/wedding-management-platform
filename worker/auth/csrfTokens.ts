import { bytesToBase64Url } from '../crypto/sessionCrypto';
import { constantTimeEqual } from '../middleware/csrf';

/**
 * Cryptographically bound synchronizer CSRF tokens (Web Crypto HMAC-SHA256).
 *
 * 1. Session-bound CSRF tokens: `HMAC-SHA256(CSRF_SIGNING_SECRET, "session:<sessionIdHashHex>:<version>")`
 *    - Never exposes raw opaque session ID.
 *    - Automatically bound to a single session AND invalidated on session/version rotation.
 *    - SHA-256 hash stored in `app_security.bff_sessions.csrf_token_hash` for DB verification.
 * 2. Pre-login CSRF tokens (`POST /api/v1/auth/login` before a session exists):
 *    - Random 256-bit nonce returned in JSON + `<nonce>.<HMAC(nonce)>` stored in an HttpOnly
 *      `SameSite=Strict` cookie. Login verifies both the HMAC signature and constant-time equality
 *      with `X-CSRF-Token`.
 */

async function hmacSha256Base64Url(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function deriveSessionCsrfToken(
  signingSecret: string,
  sessionIdHashHex: string,
  version: number,
): Promise<string> {
  return hmacSha256Base64Url(signingSecret, `bff-csrf:v1|sid:${sessionIdHashHex}|ver:${version}`);
}

export interface PreLoginCsrfPair {
  readonly token: string;
  readonly cookieValue: string;
}

export async function issuePreLoginCsrfToken(signingSecret: string): Promise<PreLoginCsrfPair> {
  const raw = new Uint8Array(24);
  crypto.getRandomValues(raw);
  const nonce = bytesToBase64Url(raw);
  const sig = await hmacSha256Base64Url(signingSecret, `bff-pre-csrf:v1|${nonce}`);
  return {
    token: nonce,
    cookieValue: `${nonce}.${sig}`,
  };
}

export async function verifyPreLoginCsrfToken(
  signingSecret: string,
  cookieValue: string | null,
  presentedHeaderToken: string | undefined,
): Promise<boolean> {
  if (!cookieValue || !presentedHeaderToken) return false;
  const dot = cookieValue.indexOf('.');
  if (dot <= 0 || dot === cookieValue.length - 1) return false;
  const nonce = cookieValue.slice(0, dot);
  const presentedSig = cookieValue.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{32}$/.test(nonce)) return false;

  const expectedSig = await hmacSha256Base64Url(signingSecret, `bff-pre-csrf:v1|${nonce}`);
  return constantTimeEqual(presentedSig, expectedSig) && constantTimeEqual(nonce, presentedHeaderToken.trim());
}
