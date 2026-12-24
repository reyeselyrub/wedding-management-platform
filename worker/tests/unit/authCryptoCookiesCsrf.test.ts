import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildClearSessionCookie,
  buildSetPreLoginCsrfCookie,
  buildSetSessionCookie,
  DEV_SESSION_COOKIE_NAME,
  parseCookie,
  PROD_PRE_CSRF_COOKIE_NAME,
  PROD_SESSION_COOKIE_NAME,
} from '../../auth/cookies';
import { deriveSessionCsrfToken, issuePreLoginCsrfToken, verifyPreLoginCsrfToken } from '../../auth/csrfTokens';
import { requireAuthConfig, resolveWorkerConfig, WorkerConfigError } from '../../config/env';
import {
  decryptSessionToken,
  encryptSessionToken,
  generateOpaqueSessionId,
  isValidOpaqueSessionId,
  parseSessionKeyRing,
  SessionCryptoError,
  sha256Hex,
} from '../../crypto/sessionCrypto';

const KEY_V1 = randomBytes(32).toString('base64');
const KEY_V2 = randomBytes(32).toString('base64');
const OTHER_KEY = randomBytes(32).toString('base64');
const VALID_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-test-anon-key-payload.sig';
const VALID_DB_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-bff-session-manager.sig';
const VALID_CSRF_SECRET = randomBytes(32).toString('base64url');

describe('Phase 3A cryptography, cookie security, CSRF & auth config (unit)', () => {
  it('encrypts and decrypts tokens with AES-256-GCM, unique nonces, and key-version rotation', async () => {
    const ringV1 = parseSessionKeyRing(`1:${KEY_V1}`, '1');
    const ctx = { userId: 'aaaa0001-0000-4000-8000-000000000001', purpose: 'access' as const };

    const e1 = await encryptSessionToken('supabase-jwt-secret-payload-1', ringV1, ctx);
    const e2 = await encryptSessionToken('supabase-jwt-secret-payload-1', ringV1, ctx);

    expect(e1.keyVersion).toBe(1);
    expect(e1.nonceB64).not.toBe(e2.nonceB64);
    expect(e1.ciphertextB64).not.toBe(e2.ciphertextB64);
    expect(await decryptSessionToken(e1, ringV1, ctx)).toBe('supabase-jwt-secret-payload-1');

    // Key rotation: ring with v1 + v2 encrypts under v2 while still decrypting v1
    const ringV2 = parseSessionKeyRing(`1:${KEY_V1},2:${KEY_V2}`, '2');
    expect(await decryptSessionToken(e1, ringV2, ctx)).toBe('supabase-jwt-secret-payload-1');
    const eV2 = await encryptSessionToken('rotated-token-v2', ringV2, ctx);
    expect(eV2.keyVersion).toBe(2);
    expect(await decryptSessionToken(eV2, ringV2, ctx)).toBe('rotated-token-v2');
  });

  it('rejects ciphertext tampering, wrong keys, AAD context swaps, and unsupported key versions', async () => {
    const ringV1 = parseSessionKeyRing(`1:${KEY_V1}`, '1');
    const wrongRing = parseSessionKeyRing(`1:${OTHER_KEY}`, '1');
    const ctx = { userId: 'aaaa0001-0000-4000-8000-000000000001', purpose: 'refresh' as const };

    const env = await encryptSessionToken('real-refresh-token', ringV1, ctx);

    // Wrong key -> DECRYPTION_FAILED
    await expect(decryptSessionToken(env, wrongRing, ctx)).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Tampered ciphertext -> DECRYPTION_FAILED
    const tamperedBytes = Buffer.from(env.ciphertextB64, 'base64');
    tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;
    await expect(
      decryptSessionToken({ ...env, ciphertextB64: tamperedBytes.toString('base64') }, ringV1, ctx),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Associated Data (AAD) mismatch: different userId OR swapped token purpose
    await expect(
      decryptSessionToken(env, ringV1, { userId: 'bbbb0001-0000-4000-8000-000000000001', purpose: 'refresh' }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });
    await expect(
      decryptSessionToken(env, ringV1, { userId: ctx.userId, purpose: 'access' }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Unsupported key version -> UNSUPPORTED_KEY_VERSION
    await expect(
      decryptSessionToken({ ...env, keyVersion: 99 }, ringV1, ctx),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_KEY_VERSION' });
  });

  it('rejects missing, short, malformed, or placeholder encryption keys and validates opaque session IDs', () => {
    expect(() => parseSessionKeyRing(undefined)).toThrow(SessionCryptoError);
    expect(() => parseSessionKeyRing('1:REPLACE_WITH_KEY')).toThrow(SessionCryptoError);
    expect(() => parseSessionKeyRing(`1:${randomBytes(16).toString('base64')}`)).toThrow(/32 bytes/);
    expect(() => parseSessionKeyRing(`1:${KEY_V1}`, '2')).toThrow(/not present/);

    const id1 = generateOpaqueSessionId();
    const id2 = generateOpaqueSessionId();
    expect(id1).not.toBe(id2);
    expect(isValidOpaqueSessionId(id1)).toBe(true);
    expect(isValidOpaqueSessionId('too-short')).toBe(false);
    expect(isValidOpaqueSessionId('invalid/chars+here==')).toBe(false);
  });

  it('builds host-only __Host- Secure HttpOnly SameSite=Strict production cookies and forbids insecure local cookies in production', () => {
    const prodCfg = resolveWorkerConfig({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://project-ref.supabase.co',
      SUPABASE_ANON_KEY: VALID_ANON,
      BFF_SESSION_DB_KEY: VALID_DB_JWT,
      SESSION_ENCRYPTION_KEYS: `1:${KEY_V1}`,
      CSRF_SIGNING_SECRET: VALID_CSRF_SECRET,
      TRUSTED_ORIGINS: 'https://wedding.example.com',
    });

    const sid = generateOpaqueSessionId();
    const setCookie = buildSetSessionCookie(prodCfg, sid);
    expect(setCookie).toContain(`${PROD_SESSION_COOKIE_NAME}=${sid}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Max-Age=43200');
    expect(setCookie).not.toMatch(/Domain=/i);

    const clearCookie = buildClearSessionCookie(prodCfg);
    expect(clearCookie).toContain(`${PROD_SESSION_COOKIE_NAME}=`);
    expect(clearCookie).toContain('Max-Age=0');
    expect(clearCookie).toContain('Secure');

    const preCsrfCookie = buildSetPreLoginCsrfCookie(prodCfg, 'nonce.sig');
    expect(preCsrfCookie).toContain(`${PROD_PRE_CSRF_COOKIE_NAME}=nonce.sig`);
    expect(preCsrfCookie).toContain('Secure');
    expect(preCsrfCookie).not.toMatch(/Domain=/i);

    // Local dev cookie uses separate non-__Host- name without Secure
    const localCfg = resolveWorkerConfig({
      APP_ENV: 'local',
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_ANON_KEY: VALID_ANON,
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
    });
    const devCookie = buildSetSessionCookie(localCfg, sid);
    expect(devCookie).toContain(`${DEV_SESSION_COOKIE_NAME}=${sid}`);
    expect(devCookie).toContain('HttpOnly');
    expect(devCookie).toContain('SameSite=Strict');
    expect(devCookie).not.toContain('Secure');
    expect(parseCookie(`foo=1; ${DEV_SESSION_COOKIE_NAME}=${sid}; bar=2`, DEV_SESSION_COOKIE_NAME)).toBe(sid);

    // Production MUST reject ALLOW_INSECURE_LOCAL_COOKIES=true
    expect(() =>
      resolveWorkerConfig({
        APP_ENV: 'production',
        SUPABASE_URL: 'https://project-ref.supabase.co',
        SUPABASE_ANON_KEY: VALID_ANON,
        TRUSTED_ORIGINS: 'https://wedding.example.com',
        ALLOW_INSECURE_LOCAL_COOKIES: 'true',
      }),
    ).toThrow(WorkerConfigError);

    // Missing auth secrets fail closed via requireAuthConfig
    expect(() => requireAuthConfig(localCfg)).toThrow(/not fully configured/);
  });

  it('binds CSRF tokens to session + version (invalidated on rotation) and verifies signed pre-login CSRF cookies', async () => {
    const hashA = await sha256Hex(generateOpaqueSessionId());
    const hashB = await sha256Hex(generateOpaqueSessionId());

    const csrfA1 = await deriveSessionCsrfToken(VALID_CSRF_SECRET, hashA, 1);
    const csrfA2 = await deriveSessionCsrfToken(VALID_CSRF_SECRET, hashA, 2);
    const csrfB1 = await deriveSessionCsrfToken(VALID_CSRF_SECRET, hashB, 1);

    expect(csrfA1).not.toBe(csrfA2);
    expect(csrfA1).not.toBe(csrfB1);
    expect(csrfA1).not.toContain(hashA);

    const pre = await issuePreLoginCsrfToken(VALID_CSRF_SECRET);
    expect(await verifyPreLoginCsrfToken(VALID_CSRF_SECRET, pre.cookieValue, pre.token)).toBe(true);
    expect(await verifyPreLoginCsrfToken(VALID_CSRF_SECRET, pre.cookieValue, 'wrong-token')).toBe(false);
    expect(await verifyPreLoginCsrfToken(VALID_CSRF_SECRET, `${pre.token}.forgedsig`, pre.token)).toBe(false);
    expect(await verifyPreLoginCsrfToken(VALID_CSRF_SECRET, null, pre.token)).toBe(false);
  });
});
