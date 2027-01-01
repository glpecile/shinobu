import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { WatchlistRemoveDeps } from '@/features/watchlist-media/use-unwatchlist-media';
import type { WatchlistInputs } from '@/lib/core/watchlist/types';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('react-native', () => ({
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
}));
mock.module('@/lib/http/client', () => ({
  httpFetch: async () => new Response('{}'),
}));
mock.module('@/lib/providers/serializd/transport', () => ({
  serializdFetch: async () => new Response('{}'),
  serializdBaseUrl: 'https://api.test',
}));
mock.module('@/lib/core/mapping', () => ({
  cachedAniZipIds: () => Effect.succeed(null),
  cachedAniListFilmId: () => Effect.succeed(null),
  cachedAniListIdByTitle: () => Effect.succeed(null),
  cachedTraktLookup: () => Effect.succeed(null),
  cachedTraktTextSearch: () => Effect.succeed(null),
  cachedTmdbMovieIdByTitle: () => Effect.succeed(null),
  cachedAniZipEpisodeMap: () => Effect.succeed(null),
  cachedSeasonLayout: () => Effect.succeed(null),
  cachedAniListPrequel: () => Effect.succeed(null),
  cachedSimklAnimeIds: () => Effect.succeed(null),
  cachedTmdbAnimeMatch: () => Effect.succeed(null),
  cachedAniListLaterCours: () => Effect.succeed([]),
  cachedAiredPlacement: () => Effect.succeed(null),
  cachedTmdbTvIdByTvdb: () => Effect.succeed(null),
}));

const { removeWatchedFromWatchlist } = await import('./remove-watched-from-watchlist');
const { watchlistQueryKeys } = await import('@/state/queries/watchlist');

const adapterCalls: ProviderId[] = [];

function fakeDeps(): WatchlistRemoveDeps {
  return {
    adapters: {
      trakt: () => {
        adapterCalls.push('trakt');
        return Promise.resolve({ status: 'ok' as const });
      },
      letterboxd: () => {
        adapterCalls.push('letterboxd');
        return Promise.resolve({ status: 'ok' as const });
      },
      simkl: () => {
        adapterCalls.push('simkl');
        return Promise.resolve({ status: 'ok' as const });
      },
    },
    refresh: () => Promise.resolve(),
  };
}

function film(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'trakt-1',
    title: 'A Film',
    coverImage: '',
    type: 'MOVIE',
    year: 1997,
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-30T00:00:00.000Z',
    externalIds: { trakt: 1, tmdb: 77, letterboxd: 'a-film' },
    ...overrides,
  };
}

function client(gathered?: WatchlistInputs): QueryClient {
  const queryClient = new QueryClient();
  queryClient.invalidateQueries = (() => Promise.resolve()) as QueryClient['invalidateQueries'];
  if (gathered != null) {
    queryClient.setQueryData(watchlistQueryKeys.inputs(), gathered);
  }
  return queryClient;
}

const CONNECTED: ProviderId[] = ['trakt', 'anilist', 'letterboxd', 'serializd'];

beforeEach(() => {
  adapterCalls.length = 0;
  process.env.EXPO_OS = 'ios';
});

describe('removeWatchedFromWatchlist (plan 0033 U7)', () => {
  test('a watched film, anime film included, leaves every watchlist holding it; a TV log never does', async () => {
    {
      const queryClient = client({
        inputs: [
          { item: film(), source: 'trakt' },
          {
            item: film({ id: 'letterboxd-a-film', externalIds: { letterboxd: 'a-film' } }),
            source: 'letterboxd',
          },
        ],
        errors: [],
        incomplete: [],
      });

      await removeWatchedFromWatchlist(queryClient, film(), CONNECTED, fakeDeps());
      expect(adapterCalls.sort()).toEqual(['letterboxd', 'trakt']);
    }
    {
      adapterCalls.length = 0;
      const animeFilm = film({
        id: 'anilist-437',
        type: 'ANIME',
        isFilm: true,
        externalIds: { anilist: 437, tmdb: 77 },
      });
      const queryClient = client({
        inputs: [{ item: film(), source: 'trakt' }],
        errors: [],
        incomplete: [],
      });

      await removeWatchedFromWatchlist(queryClient, animeFilm, CONNECTED, fakeDeps());
      expect(adapterCalls).toEqual(['trakt']);
    }
    {
      adapterCalls.length = 0;
      const show = film({ type: 'TV', externalIds: { trakt: 9, tmdb: 99 } });
      const queryClient = client({
        inputs: [{ item: show, source: 'trakt' }],
        errors: [],
        incomplete: [],
      });

      await removeWatchedFromWatchlist(queryClient, show, CONNECTED, fakeDeps());
      expect(adapterCalls).toEqual([]);
    }
  });

  test('a cold cache or a removal nothing can act on resolves silently without a write', async () => {
    await removeWatchedFromWatchlist(client(), film(), CONNECTED, fakeDeps());
    expect(adapterCalls).toEqual([]);
    {
      const queryClient = client({
        inputs: [
          {
            item: film({ id: 'letterboxd-a-film', externalIds: { letterboxd: 'a-film' } }),
            source: 'letterboxd',
          },
        ],
        errors: [],
        incomplete: [],
      });

      await expect(
        removeWatchedFromWatchlist(queryClient, film(), ['trakt'], fakeDeps()),
      ).resolves.toBeUndefined();
      expect(adapterCalls).toEqual([]);
    }
  });

  test('the derived removal never targets Simkl (plan 0036)', async () => {
    {
      const queryClient = client({
        inputs: [
          { item: film(), source: 'trakt' },
          {
            item: film({ id: 'simkl-1', externalIds: { simkl: 1, tmdb: 42 } }),
            source: 'simkl',
          },
        ],
        errors: [],
        incomplete: [],
      });

      await removeWatchedFromWatchlist(queryClient, film(), [...CONNECTED, 'simkl'], fakeDeps());
      expect(adapterCalls).toEqual(['trakt']);
    }
    {
      adapterCalls.length = 0;
      const queryClient = client({
        inputs: [
          {
            item: film({ id: 'simkl-1', externalIds: { simkl: 1, tmdb: 42 } }),
            source: 'simkl',
          },
        ],
        errors: [],
        incomplete: [],
      });

      await removeWatchedFromWatchlist(
        queryClient,
        film({ externalIds: { tmdb: 42 } }),
        [...CONNECTED, 'simkl'],
        fakeDeps(),
      );
      expect(adapterCalls).toEqual([]);
    }
  });
});
