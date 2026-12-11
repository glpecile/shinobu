import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { ProviderAuthError } from '@/lib/providers/errors';
import { loginToSerializd, validateAuthToken } from './auth';
import type { SerializdDeps } from './deps';

function deps(handler: (url: string, init?: RequestInit) => Response): SerializdDeps {
  return {
    baseUrl: 'https://api.test',
    fetch: async (input, init) => handler(String(input), init),
  };
}

test('login and token validation recover the account, and a bad credential or token fails', async () => {
  const credentials = { email: 'a@b.co', password: 'pw' };
  for (const [payload, expected] of [
    [
      { token: 'tok-1', username: 'gian' },
      { token: 'tok-1', username: 'gian' },
    ],
    [
      { token: 'tok-2', user: { username: 'nina' } },
      { token: 'tok-2', username: 'nina' },
    ],
  ] as const) {
    expect(
      await Effect.runPromise(
        loginToSerializd(
          deps(() => Response.json(payload)),
          credentials,
        ),
      ),
    ).toEqual(expected);
  }

  const loginError = await Effect.runPromise(
    Effect.flip(
      loginToSerializd(
        deps(() => Response.json({ message: 'Incorrect password' }, { status: 401 })),
        { email: 'a@b.co', password: 'nope' },
      ),
    ),
  );
  expect(loginError._tag).toBe('ProviderDecodeError');
  expect(loginError.message).toContain('Incorrect password');

  expect(
    await Effect.runPromise(
      validateAuthToken(
        deps(() => Response.json({ isValid: true, username: 'gian' })),
        'tok-1',
      ),
    ),
  ).toEqual({ token: 'tok-1', username: 'gian' });

  const tokenError = await Effect.runPromise(
    Effect.flip(
      validateAuthToken(
        deps(() => Response.json({ isValid: false })),
        'tok-x',
      ),
    ),
  );
  expect(tokenError).toBeInstanceOf(ProviderAuthError);
  expect(tokenError._tag).toBe('ProviderAuthError');
});
