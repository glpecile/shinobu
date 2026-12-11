import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, mock, test } from 'bun:test';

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
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));
mock.module('@/lib/http/client', () => ({
  httpFetch: async () => new Response('{}'),
}));
mock.module('@/lib/providers/serializd/transport', () => ({
  serializdFetch: async () => new Response('{}'),
  serializdBaseUrl: 'https://api.test',
}));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const { invalidateAfterLog, logAdapters } = await import('./use-log-media');
const { setProviderSession } = await import('@/state/session/tokens');
const { simklQueryKeys } = await import('@/state/queries/simkl');
const { watchlistQueryKeys } = await import('@/state/queries/watchlist');
const { letterboxdQueryKeys } = await import('@/state/queries/letterboxd');
const { hardcoverQueryKeys } = await import('@/state/queries/hardcover');

const ITEM: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Show',
  coverImage: '',
  type: 'TV',
  currentProgress: 3,
  progressUnit: 'episode',
  lastUpdated: '2026-07-22T00:00:00.000Z',
  externalIds: { trakt: 1, anilist: 9 },
};

function film(externalIds: NormalizedMediaItem['externalIds']): NormalizedMediaItem {
  return { ...ITEM, type: 'MOVIE', externalIds };
}

function recordingClient(): { client: QueryClient; keys: string[] } {
  const keys: string[] = [];
  const client = {
    cancelQueries: () => Promise.resolve(),
    invalidateQueries: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      keys.push(queryKey.join('/'));
    },
  } as unknown as QueryClient;
  return { client, keys };
}

test('invalidateAfterLog refreshes the caches each provider and media type owns', () => {
  const cases: {
    item: NormalizedMediaItem;
    logged: ProviderId[];
    skipped?: ProviderId[];
    has: string[];
    lacks: string[];
  }[] = [
    {
      item: ITEM,
      logged: ['trakt'],
      has: [
        'up-next/inputs',
        'trakt/show-progress/1',
        'trakt/watchlist',
        'watchlist/inputs',
        'trakt/watched-shows',
      ],
      lacks: ['trakt/watched-movies'],
    },
    {
      item: { ...ITEM, type: 'MOVIE' },
      logged: ['trakt'],
      has: ['trakt/watched-movies'],
      lacks: ['trakt/watched-shows', 'trakt/show-progress/1'],
    },
    {
      item: ITEM,
      logged: ['anilist'],
      has: ['up-next/inputs', 'anilist/current-anime-entries', 'watchlist/inputs'],
      lacks: [],
    },
    {
      item: { ...ITEM, type: 'MANGA' },
      logged: ['anilist'],
      has: ['anilist/current-manga-entries'],
      lacks: ['anilist/current-anime-entries'],
    },
    {
      item: ITEM,
      logged: ['letterboxd'],
      has: [],
      lacks: ['up-next/inputs', 'watchlist/inputs'],
    },
    {
      item: ITEM,
      logged: [],
      skipped: ['trakt'],
      has: ['up-next/inputs'],
      lacks: ['trakt/show-progress/1', 'watchlist/inputs'],
    },
  ];
  for (const { item, logged, skipped, has, lacks } of cases) {
    const { client, keys } = recordingClient();
    invalidateAfterLog(client, item, logged, skipped);
    for (const key of has) expect(keys).toContain(key);
    for (const key of lacks) expect(keys).not.toContain(key);
  }
});

test('recomputes Up Next last, after every provider cache it reads', () => {
  const { client, keys } = recordingClient();
  invalidateAfterLog(client, ITEM, ['trakt', 'anilist', 'simkl', 'serializd']);
  const watchlistIndex = keys.indexOf('watchlist/inputs');
  expect(watchlistIndex).toBeGreaterThan(keys.indexOf('trakt/watchlist'));
  expect(watchlistIndex).toBeGreaterThan(keys.indexOf('anilist/current-anime-entries'));
  expect(watchlistIndex).toBeGreaterThan(keys.indexOf('simkl/all-items'));
  expect(keys.indexOf('up-next/inputs')).toBe(keys.length - 1);
});

test('logs that share a Simkl POST share one library download', async () => {
  const client = new QueryClient();
  let downloads = 0;
  client.setQueryData(simklQueryKeys.allItems(), {});
  const stop = new QueryObserver(client, {
    queryKey: simklQueryKeys.allItems(),
    staleTime: Infinity,
    queryFn: () => {
      downloads += 1;
      return new Promise(() => {});
    },
  }).subscribe(() => {});
  const watching = simklQueryKeys.allItems(undefined, 'watching');
  let gathers = 0;
  const gather = () =>
    void client.prefetchQuery({
      queryKey: watching,
      staleTime: Infinity,
      queryFn: () => {
        gathers += 1;
        return new Promise(() => {});
      },
    });
  const logged = film({ simkl: 1 });
  let settled = 0;
  const settle = () =>
    void invalidateAfterLog(client, logged, ['simkl']).then(() => {
      settled += 1;
    });

  settle();
  settle();
  settle();
  gather();
  gather();
  expect([downloads, gathers]).toEqual([1, 1]);

  setProviderSession('simkl', {
    accessToken: 'token',
    refreshToken: 'refresh',
  });
  await logAdapters(client).simkl!({ item: logged });
  settle();
  gather();
  settle();
  gather();
  await Bun.sleep(0);
  expect([downloads, gathers, settled]).toEqual([2, 2, 0]);
  stop();
  client.clear();
});

test('Simkl, Hardcover and Letterboxd logs mark only the caches that hold the item stale', () => {
  const client = new QueryClient();
  const simklKeys = [
    ['simkl', 'all-items', 'all', 'plantowatch'],
    ['simkl', 'activities'],
    ['up-next', 'inputs'],
    watchlistQueryKeys.inputs(),
  ];
  for (const queryKey of simklKeys) client.setQueryData(queryKey, {});
  invalidateAfterLog(client, { ...ITEM, type: 'MOVIE' }, ['simkl']);
  for (const queryKey of simklKeys) {
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
  }

  client.setQueryData(hardcoverQueryKeys.list(42), {
    pages: [{ entries: [{ item: { externalIds: { hardcover: 7 } } }] }],
    pageParams: [1],
  });
  client.setQueryData(hardcoverQueryKeys.list(43), {
    pages: [{ entries: [{ item: { externalIds: { hardcover: 8 } } }] }],
    pageParams: [1],
  });
  invalidateAfterLog(client, { ...ITEM, type: 'BOOK', externalIds: { hardcover: 7 } }, [
    'hardcover',
  ]);
  expect(client.getQueryState(hardcoverQueryKeys.list(42))?.isInvalidated).toBe(true);
  expect(client.getQueryState(hardcoverQueryKeys.list(43))?.isInvalidated).toBe(false);

  const bySlug = letterboxdQueryKeys.filmWatch('u', film({ letterboxd: 'inception' }));
  const byTmdb = letterboxdQueryKeys.filmWatch('u', film({ tmdb: 27205 }));
  const otherFilm = letterboxdQueryKeys.filmWatch('u', film({ letterboxd: 'heat' }));
  client.setQueryData(letterboxdQueryKeys.slug(27205), 'inception');
  for (const externalIds of [{ letterboxd: 'inception' }, { tmdb: 27205 }]) {
    for (const queryKey of [bySlug, byTmdb, otherFilm]) client.setQueryData(queryKey, {});
    invalidateAfterLog(client, film(externalIds), ['letterboxd']);
    expect(client.getQueryState(bySlug)?.isInvalidated).toBe(true);
    expect(client.getQueryState(byTmdb)?.isInvalidated).toBe(true);
    expect(client.getQueryState(otherFilm)?.isInvalidated).toBe(false);
  }
  client.clear();
});
