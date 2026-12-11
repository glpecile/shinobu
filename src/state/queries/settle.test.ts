import { expect, test } from 'bun:test';

import { settle, streamLegs } from './settle';

test('settle captures any rejection as the provider’s error, and streamLegs yields partials then the whole', async () => {
  expect(await settle('trakt', async () => [1, 2])).toEqual({
    inputs: [1, 2],
    errors: [],
  });
  expect(await settle('anilist', () => Promise.reject(new Error('anilist down')))).toEqual({
    inputs: [],
    errors: [{ provider: 'anilist', message: 'anilist down' }],
  });
  const settled = await settle('letterboxd', () => Promise.reject('nope'));
  expect(settled.errors[0].message).toBe('nope');

  {
    const { promise: slow, resolve: releaseSlow } = Promise.withResolvers<number[]>();
    const stream = streamLegs(
      [[] as number[], Promise.resolve([1]), slow],
      (legs) => legs.flatMap((leg) => leg ?? []),
      (partial) => partial.length > 0,
    );

    expect((await stream.next()).value).toEqual([1]);
    releaseSlow([2]);
    expect((await stream.next()).value).toEqual([1, 2]);
    expect((await stream.next()).done).toBe(true);
  }
});
