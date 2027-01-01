import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { WatchlistEntry, WatchlistInput } from '@/lib/core/watchlist/types';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import type { WatchlistRemoveDeps } from './use-unwatchlist-media';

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

const { runWatchlistRemove } = await import('./use-unwatchlist-media');
const { watchlistRemoveAdapters } = await import('@/lib/core/watchlist/writes');
const { appDeps } = await import('@/state/env');

const adapterCalls: ProviderId[] = [];

function fakeDeps(): WatchlistRemoveDeps {
  return {
    adapters: {
      trakt: () => {
        adapterCalls.push('trakt');
        return Promise.resolve({ status: 'ok' as const });
      },
      anilist: () => {
        adapterCalls.push('anilist');
        return Promise.resolve({ status: 'ok' as const });
      },
      letterboxd: () => {
        adapterCalls.push('letterboxd');
        return Promise.resolve({ status: 'ok' as const });
      },
    },
    refresh: () => Promise.resolve(),
  };
}

const CONNECTED: ProviderId[] = ['trakt', 'anilist', 'letterboxd', 'serializd'];

function series(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'trakt-9',
    title: 'A Show',
    coverImage: '',
    type: 'TV',
    year: 2019,
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-27T00:00:00.000Z',
    externalIds: { trakt: 9, tmdb: 99 },
    ...overrides,
  };
}

function film(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return series({
    id: 'trakt-1',
    title: 'A Film',
    type: 'MOVIE',
    year: 1997,
    externalIds: { trakt: 1, tmdb: 77, letterboxd: 'a-film' },
    ...overrides,
  });
}

function entryFor(item: NormalizedMediaItem, sources: ProviderId[]): WatchlistEntry {
  return { id: item.id, item, sources, sourceIds: [item.id] };
}

function recordingClient(): { client: QueryClient; keys: string[] } {
  const client = new QueryClient();
  const keys: string[] = [];
  client.invalidateQueries = (({ queryKey }: { queryKey: readonly unknown[] }) => {
    keys.push(queryKey.join('/'));
    return Promise.resolve();
  }) as unknown as QueryClient['invalidateQueries'];
  return { client, keys };
}

beforeEach(() => {
  adapterCalls.length = 0;
  process.env.EXPO_OS = 'ios';
});

describe('runWatchlistRemove — the write follows `sources` (R35, KTD-5)', () => {
  test('a Trakt-only entry writes only to Trakt, leaves the gathered rows alone and invalidates the gather', async () => {
    const { client, keys } = recordingClient();
    const item = film();
    const inputs: WatchlistInput[] = [
      { item, source: 'trakt', addedAt: '2026-07-01T00:00:00.000Z' },
      { item: series(), source: 'trakt' },
    ];
    const { watchlistQueryKeys } = await import('@/state/queries/watchlist');
    client.setQueryData(watchlistQueryKeys.inputs(), { inputs, errors: [] });

    const result = await runWatchlistRemove(
      client,
      entryFor(series(), ['trakt']),
      CONNECTED,
      [{ provider: 'serializd', message: '502' }],
      {},
      fakeDeps(),
    );

    expect(adapterCalls).toEqual(['trakt']);
    expect(result.succeeded).toEqual(['trakt']);
    expect(result.unknown).toEqual(['serializd']);
    const cached = client.getQueryData<{ inputs: WatchlistInput[] }>(watchlistQueryKeys.inputs());
    expect(cached?.inputs).toHaveLength(2);
    expect(keys).toContain('watchlist/inputs');
  });

  test('a manual-only plan returns the deep-link rows; a plan with no provider at all throws', async () => {
    process.env.EXPO_OS = 'web';
    const { client } = recordingClient();
    const result = await runWatchlistRemove(
      client,
      entryFor(film(), ['letterboxd']),
      ['letterboxd'],
      [],
      {},
      fakeDeps(),
    );
    expect(result.outcomes).toEqual([]);
    expect(result.manual).toEqual(['letterboxd']);

    process.env.EXPO_OS = 'ios';
    const manga = film({ id: 'anilist-5', type: 'MANGA', externalIds: {} });
    await expect(
      runWatchlistRemove(client, entryFor(manga, []), ['trakt'], [], {}, fakeDeps()),
    ).rejects.toThrow(/No connected provider can remove/);
  });
});

describe('the adapter map (R32/R37)', () => {
  test('an item with no AniList id is a reasoned skip, never a request', async () => {
    const adapter = watchlistRemoveAdapters(appDeps).anilist;
    expect(adapter).toBeDefined();
    expect(await adapter?.({ item: film({ externalIds: { trakt: 1 } }) })).toEqual({
      status: 'skipped',
      reason: 'has no AniList id to remove by',
    });
  });
});

test('an older Serializd watchlist read cannot restore a removed show', async () => {
  const { setProviderSession, clearProviderSession } = await import('@/state/session/tokens');
  const { invalidateAfterWatchlist } = await import('./invalidate');
  const { serializdQueryKeys } = await import('@/state/queries/serializd');
  const client = new QueryClient();
  setProviderSession('serializd', { accessToken: 'fake', username: 'fixture' });
  const queryKey = serializdQueryKeys.watchlist('fixture');
  const pending = client.fetchQuery({ queryKey, queryFn: async () => [series()] });
  invalidateAfterWatchlist(client, series(), ['serializd']);
  await Promise.allSettled([pending]);
  clearProviderSession('serializd');
  expect(client.getQueryData(queryKey)).toBeUndefined();
  client.clear();
});
