import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { isYearBasedSeason, resolveSeasonId } from './season-id';

const resolve = (response: Response, seasonNumber: number) =>
  resolveSeasonId(
    { baseUrl: 'https://api.test', fetch: async () => response },
    { tmdbId: 1396, seasonNumber },
  );

test('resolves a season id, treats a null id or a 404 as a miss, and rejects a malformed id', async () => {
  expect(isYearBasedSeason(2019)).toBe(true);
  expect(isYearBasedSeason(2000)).toBe(true);
  expect(isYearBasedSeason(1)).toBe(false);
  expect(isYearBasedSeason(42)).toBe(false);

  expect(await Effect.runPromise(resolve(Response.json({ seasonId: 555, episodes: [] }), 1))).toBe(
    555,
  );
  expect(await Effect.runPromise(resolve(Response.json({ seasonId: null }), 9))).toBeNull();
  expect(
    await Effect.runPromise(resolve(new Response('not found', { status: 404 }), 9)),
  ).toBeNull();

  const error = await Effect.runPromise(
    Effect.flip(resolve(Response.json({ seasonId: '555' }), 1)),
  );
  expect(error._tag).toBe('ProviderDecodeError');
});
