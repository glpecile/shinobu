import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import { findInSearchCache, SEARCH_QUERY_ROOTS } from './search-cache';

function manga(id: number): NormalizedMediaItem {
  return {
    id: `anilist-${id}`,
    title: 'Vinland Saga',
    coverImage: '',
    type: 'MANGA',
    currentProgress: 0,
    progressUnit: 'chapter',
    totalEpisodes: 213,
    lastUpdated: '2026-07-25T00:00:00.000Z',
    externalIds: { anilist: id },
  };
}

function movie(id: number): NormalizedMediaItem {
  return {
    id: `trakt-${id}`,
    title: 'Motor City',
    coverImage: '',
    type: 'MOVIE',
    year: 2025,
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-25T00:00:00.000Z',
    externalIds: { trakt: id },
  };
}

test('findInSearchCache takes the first copy across every cached search, and misses a cold link', () => {
  expect(findInSearchCache(new QueryClient(), 'anilist-999')).toBeUndefined();

  const queryClient = new QueryClient();
  queryClient.setQueryData([...SEARCH_QUERY_ROOTS.trakt, 'motor city', 10], [movie(7)]);
  queryClient.setQueryData([...SEARCH_QUERY_ROOTS.trakt, 'sibling'], { pages: [] });
  const first = manga(1);
  queryClient.setQueryData([...SEARCH_QUERY_ROOTS.anilist, 'vin', 20], [first]);
  queryClient.setQueryData(
    [...SEARCH_QUERY_ROOTS.anilist, 'vinland', 20],
    [manga(30002), { ...first, title: 'Later copy' }],
  );
  queryClient.setQueryData(
    [...SEARCH_QUERY_ROOTS.tmdb, 'vin', 20],
    [{ ...first, title: 'TMDB copy' }],
  );

  expect(findInSearchCache(queryClient, 'trakt-7')?.title).toBe('Motor City');
  expect(findInSearchCache(queryClient, 'anilist-1')).toBe(first);
  expect(findInSearchCache(queryClient, 'anilist-30002')).toBeDefined();
  expect(findInSearchCache(queryClient, 'anilist-999')).toBeUndefined();
});
