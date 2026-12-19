import { afterEach, expect, test } from 'bun:test';

import { safariDetailsUrl } from './safari-handoff';

const film = { id: 'tmdb-movie-603', type: 'MOVIE' as const };
const original = { os: process.env.EXPO_OS, navigator: globalThis.navigator };

function setup(os: string | undefined, standalone: boolean | undefined) {
  process.env.EXPO_OS = os;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: standalone === undefined ? {} : { standalone },
  });
}

afterEach(() => {
  process.env.EXPO_OS = original.os;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: original.navigator });
});

test('safariDetailsUrl hands off only from an iOS Home Screen web app', () => {
  setup('web', true);
  expect(safariDetailsUrl(film)).toBe('x-safari-https://shinobu.glpecile.xyz/details/tmdb/movie-603?log=1');

  setup('web', false);
  expect(safariDetailsUrl(film)).toBeNull();

  setup('web', undefined);
  expect(safariDetailsUrl(film)).toBeNull();

  setup('ios', true);
  expect(safariDetailsUrl(film)).toBeNull();
});
