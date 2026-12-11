import { expect, test } from 'bun:test';

import { sessionFromImplicitRedirect } from './auth';

const NOW = 1_752_400_000_000;

test('sessionFromImplicitRedirect reads token and expiry from the fragment, null when denied', () => {
  expect(
    sessionFromImplicitRedirect(
      'shinobu://redirect#access_token=abc123&token_type=Bearer&expires_in=31536000',
      NOW,
    ),
  ).toEqual({ accessToken: 'abc123', expiresAt: NOW + 31_536_000_000 });
  expect(sessionFromImplicitRedirect('shinobu://redirect#access_token=abc', NOW)).toEqual({
    accessToken: 'abc',
  });
  expect(sessionFromImplicitRedirect('shinobu://redirect', NOW)).toBeNull();
  expect(sessionFromImplicitRedirect('shinobu://redirect#error=access_denied', NOW)).toBeNull();
});
