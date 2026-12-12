import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { gather, settle, streamGather } from './settle';

test('settle captures any failure as the provider’s error', async () => {
  const settled = await Effect.runPromise(
    Effect.all([
      settle('trakt', Effect.succeed([1, 2])),
      settle('anilist', Effect.fail(new Error('anilist down'))),
      settle('letterboxd', Effect.fail('nope')),
      settle('simkl', Effect.die(new Error('a bug'))),
    ]),
  );
  expect(settled).toEqual([
    { inputs: [1, 2], errors: [] },
    { inputs: [], errors: [{ provider: 'anilist', message: 'anilist down' }] },
    { inputs: [], errors: [{ provider: 'letterboxd', message: 'nope' }] },
    { inputs: [], errors: [{ provider: 'simkl', message: 'a bug' }] },
  ]);
});

test('streamGather yields partials then the whole, and gather only the whole', async () => {
  const { promise: slow, resolve: releaseSlow } = Promise.withResolvers<number[]>();
  const plan = {
    legs: [Effect.succeed([]), Effect.succeed([1]), Effect.promise(() => slow)] as const,
    merge: (legs: readonly (readonly number[] | undefined)[]) => legs.flatMap((leg) => leg ?? []),
    worthShowing: (partial: number[]) => partial.length > 0,
  };
  const stream = streamGather(plan);

  expect((await stream.next()).value).toEqual([1]);
  releaseSlow([2]);
  expect((await stream.next()).value).toEqual([1, 2]);
  expect((await stream.next()).done).toBe(true);
  expect(await Effect.runPromise(gather(plan))).toEqual([1, 2]);
});
