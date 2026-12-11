import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import {
  findInWatchlistCache,
  findLetterboxdTwinInCache,
  WATCHLIST_QUERY_ROOT,
} from './watchlist-cache';

function film(id: string, title: string): NormalizedMediaItem {
  return {
    id,
    title,
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    year: 1995,
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: { tmdb: 949 },
  };
}

function seed(): QueryClient {
  const client = new QueryClient();
  client.setQueryData([...WATCHLIST_QUERY_ROOT, 'inputs'], {
    inputs: [
      { item: film('trakt-1', 'Heat'), source: 'trakt', addedAt: '2026-07-20' },
      { item: film('letterboxd-heat', 'Heat'), source: 'letterboxd' },
      { item: film('anilist-5', 'Perfect Blue'), source: 'anilist' },
    ],
    errors: [],
  });
  return client;
}

test('watchlist cache lookups find rows by id and a TV variant’s unique Letterboxd twin', () => {
  expect(findInWatchlistCache(seed(), 'trakt-1')?.title).toBe('Heat');
  expect(findInWatchlistCache(seed(), 'anilist-5')?.title).toBe('Perfect Blue');

  expect(findInWatchlistCache(seed(), 'trakt-999')).toBeUndefined();

  const client = new QueryClient();
  const show = {
    ...film('tmdb-tv-228880', 'Beast Boy: Lone Wolf'),
    type: 'TV' as const,
    year: 2024,
    externalIds: { tmdb: 228880 },
  };
  const entry = {
    ...film('letterboxd-beast-boy-lone-wolf', show.title),
    year: 2024,
    externalIds: { letterboxd: 'beast-boy-lone-wolf' },
  };
  client.setQueryData(['letterboxd', 'list-films', 'user', 'animation'], {
    pages: [{ items: [entry] }],
  });
  expect(findLetterboxdTwinInCache(client, show)?.id).toBe(entry.id);
  expect(findLetterboxdTwinInCache(client, { ...show, type: 'ANIME' })?.id).toBe(entry.id);
  expect(findLetterboxdTwinInCache(client, { ...show, year: 2023 })).toBeUndefined();
  client.setQueryData(['letterboxd', 'list-films', 'user', 'animation'], {
    pages: [{ items: [{ ...entry, externalIds: { ...entry.externalIds, tmdb: 8 } }] }],
  });
  expect(findLetterboxdTwinInCache(client, show)).toBeUndefined();
  client.setQueryData(['letterboxd', 'list-films', 'user', 'animation'], {
    pages: [{ items: [entry] }],
  });
  client.setQueryData(['letterboxd', 'film', 'beast-boy-lone-wolf', true], {
    ...entry,
    externalIds: { ...entry.externalIds, tmdb: 8 },
  });
  expect(findLetterboxdTwinInCache(client, show)).toBeUndefined();
  client.removeQueries({ queryKey: ['letterboxd', 'film'] });
  client.setQueryData(
    ['letterboxd', 'watchlist', 'user'],
    [{ ...entry, id: 'letterboxd-other', externalIds: { letterboxd: 'other' } }],
  );
  expect(findLetterboxdTwinInCache(client, show)).toBeUndefined();
});
