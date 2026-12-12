import { describe, expect, test } from 'bun:test';

import { createPkcePair, deriveCodeChallenge } from './pkce';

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
