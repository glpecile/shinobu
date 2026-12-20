import { expect, test } from 'bun:test';

import { isLetterboxdChallenge, URL_CHECKS } from './check-external-urls';

test('every external URL check is a well-formed https check', () => {
  for (const check of URL_CHECKS) {
    const url = new URL(check.url);
    expect(url.protocol).toBe('https:');
    expect(check.expect.length).toBeGreaterThan(0);
    for (const status of check.expect) {
      expect(status).toBeGreaterThanOrEqual(200);
      expect(status).toBeLessThan(500);
      if (check.alive == null) expect(status).not.toBe(404);
      expect(status).not.toBe(410);
    }
  }
  expect(URL_CHECKS.find((c) => c.name === 'AniList GraphQL endpoint')?.alive).toBeDefined();
});

test('only an explicit Letterboxd challenge leaves the link unverified', () => {
  const studio = URL_CHECKS.find((check) => check.name === 'Letterboxd studio page');
  if (!studio) throw new Error('Missing Letterboxd probe');
  const headers = { 'cf-mitigated': 'challenge' };
  const challenge = new Response(null, { status: 403, headers });
  expect(isLetterboxdChallenge(studio, challenge)).toBe(true);
  expect(isLetterboxdChallenge(studio, new Response(null, { status: 403 }))).toBe(false);
  expect(isLetterboxdChallenge(studio, new Response(null, { status: 404, headers }))).toBe(false);
  expect(isLetterboxdChallenge({ ...studio, url: 'https://example.org/' }, challenge)).toBe(false);
});
