/** Identifier helpers for the MOCK layer. Phase 2: the server issues all ids and tokens. */

export const createId = (prefix: string) =>
  `${prefix}_${crypto.getRandomValues(new Uint32Array(2)).reduce((s, n) => s + n.toString(36), '')}`;

/**
 * 128-bit URL-safe random token from the Web Crypto CSPRNG.
 * In production the server generates this and stores only a hash of it.
 */
export function createInvitationToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Deterministic pseudo-token for seed data so demo links stay stable across resets. */
export function seededToken(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let out = '';
  for (let round = 0; round < 4; round++) {
    for (const ch of `${seed}:${round}`) {
      h1 = Math.imul(h1 ^ ch.charCodeAt(0), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (ch.charCodeAt(0) + round), 0x85ebca6b) >>> 0;
    }
    out += (h1 ^ h2).toString(36).padStart(6, '0');
  }
  return out.slice(0, 22);
}
