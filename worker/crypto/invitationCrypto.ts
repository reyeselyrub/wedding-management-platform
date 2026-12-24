import {
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Url,
  sha256Hex,
  type SessionKeyRing,
} from './sessionCrypto';

/**
 * Phase 4B Invitation Token Cryptography & Canonical URL Construction.
 *
 * Security invariants:
 * - Tokens carry 256 bits (32 bytes) of CSPRNG entropy encoded as 43-character
 *   URL-safe base64url — zero wedding slugs, household IDs, guest names, or
 *   predictable sequences.
 * - Verification uses SHA-256 hex digest (`token_hash`).
 * - Authorized stable-link retrieval uses AES-256-GCM authenticated encryption
 *   with a fresh CSPRNG 96-bit (12-byte) nonce per encryption and structured
 *   Additional Authenticated Data (AAD) binding:
 *     `v1|invitation|<weddingId>|<householdId>|<invitationId>|k<keyVersion>`
 * - Uses a dedicated `INVITATION_ENCRYPTION_KEYS` key ring strictly disjoint
 *   from administrative `SESSION_ENCRYPTION_KEYS`.
 * - Missing, malformed, placeholder, or overlapping keys fail closed with zero
 *   hardcoded fallbacks.
 */

export interface InvitationKeyRing {
  readonly currentVersion: number;
  readonly keys: ReadonlyMap<number, Uint8Array>;
}

export interface InvitationCryptoContext {
  readonly weddingId: string;
  readonly householdId: string;
  readonly invitationId: string;
}

export interface EncryptedInvitationToken {
  readonly tokenHashHex: string;
  readonly tokenCiphertextB64: string;
  readonly tokenNonceB64: string;
  readonly keyVersion: number;
}

export type InvitationCryptoErrorCode =
  | 'INVALID_KEY_CONFIG'
  | 'KEY_SEPARATION_VIOLATION'
  | 'UNSUPPORTED_KEY_VERSION'
  | 'INVALID_TOKEN_FORMAT'
  | 'INVALID_ENVELOPE'
  | 'DECRYPTION_FAILED'
  | 'INVALID_APP_ORIGIN';

export class InvitationCryptoError extends Error {
  readonly code: InvitationCryptoErrorCode;

  constructor(code: InvitationCryptoErrorCode, message: string) {
    super(message);
    this.name = 'InvitationCryptoError';
    this.code = code;
  }
}

// 32 CSPRNG bytes -> 43 URL-safe base64url chars (256 bits of entropy).
const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PLACEHOLDER_PATTERN = /^(replace|your[-_]|changeme|example|todo|xxx)/i;

/**
 * Generates a cryptographically secure random 256-bit invitation token (43-char base64url).
 */
export function generateInvitationToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Validates that a candidate token matches the exact 256-bit URL-safe base64url format.
 */
export function isValidInvitationTokenFormat(value: unknown): value is string {
  return typeof value === 'string' && INVITATION_TOKEN_PATTERN.test(value);
}

/**
 * Computes the 64-char hex SHA-256 verification digest of an invitation token.
 */
export async function hashInvitationTokenHex(token: string): Promise<string> {
  if (!isValidInvitationTokenFormat(token)) {
    throw new InvitationCryptoError('INVALID_TOKEN_FORMAT', 'Invitation token format is invalid.');
  }
  return sha256Hex(token);
}

/**
 * Parses `INVITATION_ENCRYPTION_KEYS` (`1:<base64-32-bytes>[,2:<base64-32-bytes>]`).
 * Every key MUST decode to exactly 32 bytes (256 bits). Fails closed on placeholders.
 */
export function parseInvitationKeyRing(
  rawKeys: string | undefined,
  rawCurrentVersion?: string,
): InvitationKeyRing {
  const value = (rawKeys ?? '').trim();
  if (!value || PLACEHOLDER_PATTERN.test(value)) {
    throw new InvitationCryptoError(
      'INVALID_KEY_CONFIG',
      'INVITATION_ENCRYPTION_KEYS is missing or contains a placeholder.',
    );
  }

  const keys = new Map<number, Uint8Array>();
  for (const rawEntry of value.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const sep = entry.indexOf(':');
    if (sep <= 0) {
      throw new InvitationCryptoError(
        'INVALID_KEY_CONFIG',
        'INVITATION_ENCRYPTION_KEYS entries must follow "<version>:<base64Key>".',
      );
    }
    const verStr = entry.slice(0, sep).trim();
    const keyB64 = entry.slice(sep + 1).trim();
    if (!/^\d+$/.test(verStr)) {
      throw new InvitationCryptoError('INVALID_KEY_CONFIG', 'Invitation key version must be a positive integer.');
    }
    const version = Number.parseInt(verStr, 10);
    if (!Number.isSafeInteger(version) || version < 1 || version > 32767) {
      throw new InvitationCryptoError('INVALID_KEY_CONFIG', 'Invitation key version must be between 1 and 32767.');
    }
    if (keys.has(version)) {
      throw new InvitationCryptoError('INVALID_KEY_CONFIG', `Duplicate invitation key version ${version}.`);
    }
    if (PLACEHOLDER_PATTERN.test(keyB64)) {
      throw new InvitationCryptoError(
        'INVALID_KEY_CONFIG',
        'Invitation encryption key contains an unreplaced placeholder.',
      );
    }
    let decoded: Uint8Array;
    try {
      decoded = base64ToBytes(keyB64);
    } catch {
      throw new InvitationCryptoError('INVALID_KEY_CONFIG', `Invitation key v${version} is not valid base64.`);
    }
    if (decoded.byteLength !== 32) {
      throw new InvitationCryptoError(
        'INVALID_KEY_CONFIG',
        `Invitation key v${version} must be exactly 32 bytes (256 bits); got ${decoded.byteLength}.`,
      );
    }
    keys.set(version, decoded);
  }

  if (keys.size === 0) {
    throw new InvitationCryptoError(
      'INVALID_KEY_CONFIG',
      'INVITATION_ENCRYPTION_KEYS must define at least one 256-bit key.',
    );
  }

  let currentVersion: number;
  if (rawCurrentVersion && rawCurrentVersion.trim() !== '') {
    if (!/^\d+$/.test(rawCurrentVersion.trim())) {
      throw new InvitationCryptoError(
        'INVALID_KEY_CONFIG',
        'INVITATION_ENCRYPTION_CURRENT_KEY_VERSION must be a positive integer.',
      );
    }
    currentVersion = Number.parseInt(rawCurrentVersion.trim(), 10);
    if (!keys.has(currentVersion)) {
      throw new InvitationCryptoError(
        'INVALID_KEY_CONFIG',
        `INVITATION_ENCRYPTION_CURRENT_KEY_VERSION (${currentVersion}) is not present in INVITATION_ENCRYPTION_KEYS.`,
      );
    }
  } else {
    currentVersion = Math.max(...keys.keys());
  }

  return { currentVersion, keys };
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Enforces strict cryptographic key separation: invitation encryption keys MUST
 * NEVER reuse any key from administrative `SESSION_ENCRYPTION_KEYS`.
 */
export function assertDisjointKeyRings(
  sessionKeyRing: SessionKeyRing | null,
  invitationKeyRing: InvitationKeyRing | null,
): void {
  if (!sessionKeyRing || !invitationKeyRing) return;
  for (const [, sessionKey] of sessionKeyRing.keys) {
    for (const [, invKey] of invitationKeyRing.keys) {
      if (constantTimeBytesEqual(sessionKey, invKey)) {
        throw new InvitationCryptoError(
          'KEY_SEPARATION_VIOLATION',
          'INVITATION_ENCRYPTION_KEYS must be completely separate from SESSION_ENCRYPTION_KEYS.',
        );
      }
    }
  }
}

function buildInvitationAad(ctx: InvitationCryptoContext, keyVersion: number): Uint8Array {
  return new TextEncoder().encode(
    `v1|invitation|${ctx.weddingId}|${ctx.householdId}|${ctx.invitationId}|k${keyVersion}`,
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function importAesGcmKey(rawKey: Uint8Array, usages: Array<'encrypt' | 'decrypt'>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', toArrayBuffer(rawKey), { name: 'AES-GCM', length: 256 }, false, usages);
}

/**
 * Encrypts a freshly generated invitation token with AES-256-GCM + unique 96-bit nonce
 * and structured AAD binding, alongside its SHA-256 verification digest.
 */
export async function encryptInvitationToken(
  token: string,
  keyRing: InvitationKeyRing,
  ctx: InvitationCryptoContext,
): Promise<EncryptedInvitationToken> {
  if (!isValidInvitationTokenFormat(token)) {
    throw new InvitationCryptoError('INVALID_TOKEN_FORMAT', 'Cannot encrypt a malformed invitation token.');
  }
  const keyVersion = keyRing.currentVersion;
  const rawKey = keyRing.keys.get(keyVersion);
  if (!rawKey) {
    throw new InvitationCryptoError('UNSUPPORTED_KEY_VERSION', `Invitation key version ${keyVersion} is unavailable.`);
  }

  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);

  const cryptoKey = await importAesGcmKey(rawKey, ['encrypt']);
  const aad = buildInvitationAad(ctx, keyVersion);
  const plaintext = new TextEncoder().encode(token);

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 },
    cryptoKey,
    toArrayBuffer(plaintext),
  );

  const tokenHashHex = await hashInvitationTokenHex(token);
  return {
    tokenHashHex,
    tokenCiphertextB64: bytesToBase64(new Uint8Array(encrypted)),
    tokenNonceB64: bytesToBase64(nonce),
    keyVersion,
  };
}

/**
 * Decrypts a stored invitation ciphertext for authorized stable-link retrieval.
 * Verifies AES-256-GCM authentication tag and structured AAD binding (`weddingId`,
 * `householdId`, `invitationId`, `keyVersion`).
 */
export async function decryptInvitationToken(
  envelope: { readonly tokenCiphertextB64: string; readonly tokenNonceB64: string; readonly keyVersion: number },
  keyRing: InvitationKeyRing,
  ctx: InvitationCryptoContext,
): Promise<string> {
  const rawKey = keyRing.keys.get(envelope.keyVersion);
  if (!rawKey) {
    throw new InvitationCryptoError(
      'UNSUPPORTED_KEY_VERSION',
      `Invitation encryption key version ${envelope.keyVersion} is not loaded.`,
    );
  }

  let ciphertext: Uint8Array;
  let nonce: Uint8Array;
  try {
    ciphertext = base64ToBytes(envelope.tokenCiphertextB64);
    nonce = base64ToBytes(envelope.tokenNonceB64);
  } catch {
    throw new InvitationCryptoError('INVALID_ENVELOPE', 'Encrypted invitation envelope is malformed.');
  }

  if (nonce.byteLength !== 12) {
    throw new InvitationCryptoError('INVALID_ENVELOPE', 'Invitation encryption nonce must be 12 bytes (96 bits).');
  }
  if (ciphertext.byteLength < 24) {
    throw new InvitationCryptoError('INVALID_ENVELOPE', 'Encrypted invitation ciphertext is truncated.');
  }

  const cryptoKey = await importAesGcmKey(rawKey, ['decrypt']);
  const aad = buildInvitationAad(ctx, envelope.keyVersion);

  let decrypted: ArrayBuffer;
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 },
      cryptoKey,
      toArrayBuffer(ciphertext),
    );
  } catch {
    throw new InvitationCryptoError(
      'DECRYPTION_FAILED',
      'Unable to authenticate or decrypt the stored invitation credential.',
    );
  }

  const token = new TextDecoder().decode(decrypted);
  if (!isValidInvitationTokenFormat(token)) {
    throw new InvitationCryptoError('DECRYPTION_FAILED', 'Decrypted invitation credential failed format check.');
  }
  return token;
}

/**
 * Builds a canonical invitation URL from a trusted, pre-validated application origin.
 * Never derives origins from untrusted `Host` or `X-Forwarded-Host` headers.
 */
export function buildCanonicalInvitationUrl(publicAppOrigin: string, token: string): string {
  if (!isValidInvitationTokenFormat(token)) {
    throw new InvitationCryptoError('INVALID_TOKEN_FORMAT', 'Cannot construct link for invalid invitation token.');
  }
  let parsed: URL;
  try {
    parsed = new URL(publicAppOrigin);
  } catch {
    throw new InvitationCryptoError('INVALID_APP_ORIGIN', 'PUBLIC_APP_ORIGIN is not a valid URL.');
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
    throw new InvitationCryptoError('INVALID_APP_ORIGIN', 'PUBLIC_APP_ORIGIN must be an HTTP(S) origin without credentials.');
  }
  return `${parsed.origin}/invite/${token}`;
}
