/**
 * AES-256-GCM authenticated token encryption, CSPRNG opaque session identifiers,
 * and SHA-256 hashing built strictly on the Web Crypto API (Cloudflare Worker native).
 *
 * Security invariants:
 * - No hardcoded fallback keys and no ephemeral per-request keys.
 * - Every encryption uses a fresh CSPRNG 96-bit (12-byte) nonce.
 * - Additional Authenticated Data (AAD) binds ciphertext to immutable session
 *   context (`userId`, token `purpose`, and `keyVersion`) so ciphertexts cannot
 *   be transplanted across users or swapped between access and refresh slots.
 * - Strictly separate key ring (`SESSION_ENCRYPTION_KEYS`) from future Phase 4
 *   invitation-token encryption keys.
 */

export type TokenPurpose = 'access' | 'refresh';

export interface SessionKeyRing {
  readonly currentVersion: number;
  readonly keys: ReadonlyMap<number, Uint8Array>;
}

export interface EncryptedTokenEnvelope {
  readonly ciphertextB64: string;
  readonly nonceB64: string;
  readonly keyVersion: number;
}

export interface TokenCryptoContext {
  readonly userId: string;
  readonly purpose: TokenPurpose;
}

export type SessionCryptoErrorCode =
  | 'INVALID_KEY_CONFIG'
  | 'UNSUPPORTED_KEY_VERSION'
  | 'INVALID_ENVELOPE'
  | 'DECRYPTION_FAILED';

export class SessionCryptoError extends Error {
  readonly code: SessionCryptoErrorCode;

  constructor(code: SessionCryptoErrorCode, message: string) {
    super(message);
    this.name = 'SessionCryptoError';
    this.code = code;
  }
}

const OPAQUE_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PLACEHOLDER_PATTERN = /^(replace|your[-_]|changeme|example|todo|xxx)/i;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  // PostgreSQL `encode(bytea, 'base64')` wraps output at 76 chars with `\n` per RFC 2045.
  const normalized = b64.replace(/[\r\n]/g, '').trim();
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new SessionCryptoError('INVALID_ENVELOPE', 'Malformed base64 input.');
  }
  const binary = atob(normalized);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Generates a 256-bit (32-byte) CSPRNG opaque session identifier encoded as 43-char base64url.
 */
export function generateOpaqueSessionId(): string {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  return bytesToBase64Url(random);
}

export function isValidOpaqueSessionId(value: string | null | undefined): value is string {
  return typeof value === 'string' && OPAQUE_SESSION_ID_PATTERN.test(value);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Parses `SESSION_ENCRYPTION_KEYS` (`1:<base64-32-bytes>,2:<base64-32-bytes>`).
 * Every key MUST decode to exactly 32 bytes (256 bits).
 */
export function parseSessionKeyRing(
  rawKeys: string | undefined,
  rawCurrentVersion?: string,
): SessionKeyRing {
  const value = (rawKeys ?? '').trim();
  if (!value || PLACEHOLDER_PATTERN.test(value)) {
    throw new SessionCryptoError('INVALID_KEY_CONFIG', 'SESSION_ENCRYPTION_KEYS is missing or contains a placeholder.');
  }

  const keys = new Map<number, Uint8Array>();
  for (const rawEntry of value.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const sep = entry.indexOf(':');
    if (sep <= 0) {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', 'SESSION_ENCRYPTION_KEYS entries must follow "<version>:<base64Key>".');
    }
    const verStr = entry.slice(0, sep).trim();
    const keyB64 = entry.slice(sep + 1).trim();
    if (!/^\d+$/.test(verStr)) {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', 'Key version must be a positive integer.');
    }
    const version = Number.parseInt(verStr, 10);
    if (!Number.isSafeInteger(version) || version < 1 || version > 32767) {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', 'Key version must be between 1 and 32767.');
    }
    if (keys.has(version)) {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', `Duplicate encryption key version ${version}.`);
    }
    if (PLACEHOLDER_PATTERN.test(keyB64)) {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', 'Encryption key contains an unreplaced placeholder.');
    }
    let decoded: Uint8Array;
    try {
      decoded = base64ToBytes(keyB64);
    } catch {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', `Encryption key v${version} is not valid base64.`);
    }
    if (decoded.byteLength !== 32) {
      throw new SessionCryptoError(
        'INVALID_KEY_CONFIG',
        `Encryption key v${version} must be exactly 32 bytes (256 bits); got ${decoded.byteLength}.`,
      );
    }
    keys.set(version, decoded);
  }

  if (keys.size === 0) {
    throw new SessionCryptoError('INVALID_KEY_CONFIG', 'SESSION_ENCRYPTION_KEYS must define at least one 256-bit key.');
  }

  let currentVersion: number;
  if (rawCurrentVersion && rawCurrentVersion.trim() !== '') {
    if (!/^\d+$/.test(rawCurrentVersion.trim())) {
      throw new SessionCryptoError('INVALID_KEY_CONFIG', 'SESSION_ENCRYPTION_CURRENT_KEY_VERSION must be a positive integer.');
    }
    currentVersion = Number.parseInt(rawCurrentVersion.trim(), 10);
    if (!keys.has(currentVersion)) {
      throw new SessionCryptoError(
        'INVALID_KEY_CONFIG',
        `SESSION_ENCRYPTION_CURRENT_KEY_VERSION (${currentVersion}) is not present in SESSION_ENCRYPTION_KEYS.`,
      );
    }
  } else {
    currentVersion = Math.max(...keys.keys());
  }

  return Object.freeze({ currentVersion, keys });
}

function buildAad(context: TokenCryptoContext, keyVersion: number): Uint8Array {
  return new TextEncoder().encode(
    `bff-session:v1|user:${context.userId}|purpose:${context.purpose}|kv:${keyVersion}`,
  );
}

async function importAesKey(rawKey: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const copy = new Uint8Array(rawKey.byteLength);
  copy.set(rawKey);
  return crypto.subtle.importKey('raw', copy.buffer, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

export async function encryptSessionToken(
  plaintext: string,
  keyRing: SessionKeyRing,
  context: TokenCryptoContext,
): Promise<EncryptedTokenEnvelope> {
  const keyVersion = keyRing.currentVersion;
  const rawKey = keyRing.keys.get(keyVersion);
  if (!rawKey) {
    throw new SessionCryptoError('UNSUPPORTED_KEY_VERSION', `Key version ${keyVersion} is unavailable.`);
  }

  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);

  const cryptoKey = await importAesKey(rawKey, 'encrypt');
  const aad = buildAad(context, keyVersion);
  const plainBytes = new TextEncoder().encode(plaintext);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aad as BufferSource, tagLength: 128 },
    cryptoKey,
    plainBytes,
  );

  return {
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    nonceB64: bytesToBase64(nonce),
    keyVersion,
  };
}

export async function decryptSessionToken(
  envelope: EncryptedTokenEnvelope,
  keyRing: SessionKeyRing,
  context: TokenCryptoContext,
): Promise<string> {
  const rawKey = keyRing.keys.get(envelope.keyVersion);
  if (!rawKey) {
    throw new SessionCryptoError('UNSUPPORTED_KEY_VERSION', `Encryption key version ${envelope.keyVersion} is not supported.`);
  }

  let ciphertext: Uint8Array;
  let nonce: Uint8Array;
  try {
    ciphertext = base64ToBytes(envelope.ciphertextB64);
    nonce = base64ToBytes(envelope.nonceB64);
  } catch {
    throw new SessionCryptoError('INVALID_ENVELOPE', 'Encrypted token envelope is malformed.');
  }

  if (nonce.byteLength !== 12 || ciphertext.byteLength < 17) {
    throw new SessionCryptoError('INVALID_ENVELOPE', 'Encrypted token nonce or ciphertext length is invalid.');
  }

  const cryptoKey = await importAesKey(rawKey, 'decrypt');
  const aad = buildAad(context, envelope.keyVersion);

  const ivCopy = new Uint8Array(nonce.byteLength);
  ivCopy.set(nonce);
  const ctCopy = new Uint8Array(ciphertext.byteLength);
  ctCopy.set(ciphertext);

  try {
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivCopy, additionalData: aad as BufferSource, tagLength: 128 },
      cryptoKey,
      ctCopy,
    );
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(new Uint8Array(plainBuf));
  } catch {
    throw new SessionCryptoError('DECRYPTION_FAILED', 'Unable to decrypt or authenticate session token.');
  }
}
