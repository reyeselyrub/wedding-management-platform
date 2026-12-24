import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assertDisjointKeyRings,
  buildCanonicalInvitationUrl,
  decryptInvitationToken,
  encryptInvitationToken,
  generateInvitationToken,
  hashInvitationTokenHex,
  InvitationCryptoError,
  isValidInvitationTokenFormat,
  parseInvitationKeyRing,
} from '../../crypto/invitationCrypto';
import { parseSessionKeyRing } from '../../crypto/sessionCrypto';

const makeKey = () => randomBytes(32).toString('base64');

const CTX = {
  weddingId: '11111111-1111-4111-8111-111111111111',
  householdId: '33333333-3333-4333-8333-333333333331',
  invitationId: '44444444-4444-4444-8444-444444444441',
};

describe('Phase 4B Invitation Token Cryptography (AES-256-GCM + SHA-256 + Key Separation)', () => {
  it('generates unique 256-bit URL-safe tokens and validates token formats strictly', async () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 64; i += 1) {
      const t = generateInvitationToken();
      expect(isValidInvitationTokenFormat(t)).toBe(true);
      expect(t).toHaveLength(43);
      tokens.add(t);
    }
    expect(tokens.size).toBe(64);

    // Reject predictable, short, padded, or malformed formats
    expect(isValidInvitationTokenFormat('')).toBe(false);
    expect(isValidInvitationTokenFormat('demo-sophia')).toBe(false);
    expect(isValidInvitationTokenFormat('11111111-1111-4111-8111-111111111111')).toBe(false);
    expect(isValidInvitationTokenFormat(`${generateInvitationToken()}extra`)).toBe(false);
    expect(isValidInvitationTokenFormat('a'.repeat(42) + '/')).toBe(false);

    const sample = generateInvitationToken();
    const h1 = await hashInvitationTokenHex(sample);
    const h2 = await hashInvitationTokenHex(sample);
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(sample);
  });

  it('encrypts with unique 96-bit nonces and decrypts stably for authorized retrieval', async () => {
    const ring = parseInvitationKeyRing(`1:${makeKey()}`, '1');
    const token = generateInvitationToken();

    const enc1 = await encryptInvitationToken(token, ring, CTX);
    const enc2 = await encryptInvitationToken(token, ring, CTX);

    // Unique nonce & distinct ciphertext on every encryption, identical SHA-256 hash
    expect(enc1.tokenNonceB64).not.toBe(enc2.tokenNonceB64);
    expect(enc1.tokenCiphertextB64).not.toBe(enc2.tokenCiphertextB64);
    expect(enc1.tokenHashHex).toBe(enc2.tokenHashHex);
    expect(enc1.keyVersion).toBe(1);

    const dec1 = await decryptInvitationToken(enc1, ring, CTX);
    const dec2 = await decryptInvitationToken(enc2, ring, CTX);
    expect(dec1).toBe(token);
    expect(dec2).toBe(token);
  });

  it('rejects wrong encryption keys, ciphertext tampering, nonce tampering, and AAD tampering', async () => {
    const ring1 = parseInvitationKeyRing(`1:${makeKey()}`, '1');
    const ringWrong = parseInvitationKeyRing(`1:${makeKey()}`, '1');
    const token = generateInvitationToken();
    const enc = await encryptInvitationToken(token, ring1, CTX);

    // 1. Incorrect key
    await expect(decryptInvitationToken(enc, ringWrong, CTX)).rejects.toThrow(InvitationCryptoError);

    // 2. Ciphertext tampering (flip first byte)
    const rawCipher = Buffer.from(enc.tokenCiphertextB64, 'base64');
    rawCipher[0] = (rawCipher[0] ?? 0) ^ 0xff;
    await expect(
      decryptInvitationToken({ ...enc, tokenCiphertextB64: rawCipher.toString('base64') }, ring1, CTX),
    ).rejects.toThrow(InvitationCryptoError);

    // 3. Nonce length violation
    await expect(
      decryptInvitationToken({ ...enc, tokenNonceB64: randomBytes(8).toString('base64') }, ring1, CTX),
    ).rejects.toThrow(InvitationCryptoError);

    // 4. Associated-data tampering across wedding, household, or invitation IDs
    await expect(
      decryptInvitationToken(enc, ring1, { ...CTX, weddingId: '22222222-2222-4222-8222-222222222222' }),
    ).rejects.toThrow(InvitationCryptoError);
    await expect(
      decryptInvitationToken(enc, ring1, { ...CTX, householdId: '33333333-3333-4333-8333-333333333399' }),
    ).rejects.toThrow(InvitationCryptoError);
    await expect(
      decryptInvitationToken(enc, ring1, { ...CTX, invitationId: '44444444-4444-4444-8444-444444444499' }),
    ).rejects.toThrow(InvitationCryptoError);
  });

  it('supports multi-version key rotation and rejects missing/placeholder/reused keys', async () => {
    const k1 = makeKey();
    const k2 = makeKey();

    // Encrypt under v1, then rotate current key version to v2 while retaining v1 for decryption
    const ringV1 = parseInvitationKeyRing(`1:${k1}`, '1');
    const tokenV1 = generateInvitationToken();
    const encV1 = await encryptInvitationToken(tokenV1, ringV1, CTX);

    const ringV2 = parseInvitationKeyRing(`1:${k1},2:${k2}`, '2');
    expect(await decryptInvitationToken(encV1, ringV2, CTX)).toBe(tokenV1);

    const tokenV2 = generateInvitationToken();
    const encV2 = await encryptInvitationToken(tokenV2, ringV2, CTX);
    expect(encV2.keyVersion).toBe(2);
    expect(await decryptInvitationToken(encV2, ringV2, CTX)).toBe(tokenV2);

    // Missing / placeholder / wrong-size keys fail closed
    expect(() => parseInvitationKeyRing(undefined)).toThrow(InvitationCryptoError);
    expect(() => parseInvitationKeyRing('1:replace-with-real-key')).toThrow(InvitationCryptoError);
    expect(() => parseInvitationKeyRing(`1:${randomBytes(16).toString('base64')}`)).toThrow(InvitationCryptoError);
    expect(() => parseInvitationKeyRing(`1:${k1}`, '9')).toThrow(InvitationCryptoError);

    // Strictly forbids reusing administrative SESSION_ENCRYPTION_KEYS
    const sessionRing = parseSessionKeyRing(`1:${k1}`, '1');
    expect(() => assertDisjointKeyRings(sessionRing, ringV1)).toThrow(InvitationCryptoError);
    expect(() => assertDisjointKeyRings(sessionRing, parseInvitationKeyRing(`1:${makeKey()}`, '1'))).not.toThrow();
  });

  it('builds canonical invitation URLs only from validated origins and tokens', () => {
    const token = generateInvitationToken();
    expect(buildCanonicalInvitationUrl('https://wedding.example.com/', token)).toBe(
      `https://wedding.example.com/invite/${token}`,
    );
    expect(buildCanonicalInvitationUrl('http://127.0.0.1:5173', token)).toBe(
      `http://127.0.0.1:5173/invite/${token}`,
    );
    expect(() => buildCanonicalInvitationUrl('https://wedding.example.com', 'not-a-valid-token')).toThrow(
      InvitationCryptoError,
    );
    expect(() => buildCanonicalInvitationUrl('javascript:alert(1)', token)).toThrow(InvitationCryptoError);
  });
});
