import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { SERIALIZD_UPSTREAM_BASE_URL } from './config';
import { getSerializdScore } from './score';

const score = (baseUrl: string, page: unknown, onUrl: (url: string) => void = () => {}) =>
  Effect.runPromise(
    getSerializdScore(
      {
        baseUrl,
        fetch: async (url) => {
          onUrl(String(url));
          return Response.json(page);
        },
      },
      1396,
    ),
  );

test('reads the average out of 5 with its votes, from `/mobile` upstream and the one prefix on web', async () => {
  const page = {
    averageRating: 9.22,
    ratings: [
      { rating: 10, ratingCount: 95173 },
      { rating: 9, ratingCount: 39322 },
    ],
  };
  const urls: string[] = [];
  expect(await score(SERIALIZD_UPSTREAM_BASE_URL, page, (url) => urls.push(url))).toEqual({
    source: 'serializd',
    value: 4.61,
    scale: 5,
    votes: 134495,
  });
  await score('/api/serializd', page, (url) => urls.push(url));
  expect(urls).toEqual([
    'https://serializddesktop.onrender.com/mobile/page/show_v2_part_1/1396',
    '/api/serializd/mobile/page/show_v2_part_1/1396',
  ]);
});

test('an unrated show has no score', async () => {
  const ratings = [{ rating: 1, ratingCount: 0 }];
  expect(await score('/api/serializd', { averageRating: 0, ratings })).toBeNull();
});
