import { appConfig } from '@/config/app.config';

/**
 * Derive a non-reversible sessionStorage key for the envelope-opened UI flag
 * so raw invitation tokens are never written to browser storage keys.
 */
export function envelopeSessionKeyFor(token: string | null): string {
  if (!token) return `${appConfig.envelopeSessionKey}:public`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${appConfig.envelopeSessionKey}:inv-${h1.toString(36)}${h2.toString(36)}`;
}

/** Forget which invitations already played the envelope intro this session (demo persona switching). */
export function clearEnvelopeFlags() {
  try {
    Object.keys(sessionStorage)
      .filter((k) => k.startsWith(appConfig.envelopeSessionKey))
      .forEach((k) => sessionStorage.removeItem(k));
  } catch {
    /* storage unavailable: nothing to clear */
  }
}
