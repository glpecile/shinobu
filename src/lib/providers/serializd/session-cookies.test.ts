import { expect, test } from 'bun:test';

import { extractSerializdLogin, SERIALIZD_TOKEN_COOKIE } from './session-cookies';

test('finds a non-empty token cookie among unrelated cookies, else keeps the WebView open', () => {
  expect(
    extractSerializdLogin([
      { name: 'ph_session', value: 'analytics' },
      { name: SERIALIZD_TOKEN_COOKIE, value: 'the-token' },
      { name: 'theme', value: 'dark' },
    ]),
  ).toEqual({ accessToken: 'the-token' });
  expect(extractSerializdLogin([{ name: 'ph_session', value: 'analytics' }])).toBeNull();
  expect(extractSerializdLogin([{ name: SERIALIZD_TOKEN_COOKIE, value: '' }])).toBeNull();
});
