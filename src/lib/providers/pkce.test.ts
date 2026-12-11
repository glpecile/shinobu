import { describe, expect, mock, test } from 'bun:test';

// expo-crypto needs the native runtime; bun's WebCrypto makes the S256 derivation real SHA-256.
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async (_algorithm: string, data: string) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    return Buffer.from(digest).toString('base64');
  },
}));

const { createPkcePair, deriveCodeChallenge } = await import('./pkce');

describe('createPkcePair / deriveCodeChallenge', () => {
  test('derives the RFC 7636 appendix B challenge and an unreserved 43-128 char verifier', async () => {
    const challenge = await deriveCodeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const { verifier } = await createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
  });
});
