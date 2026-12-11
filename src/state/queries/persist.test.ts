import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { PersistedClient } from '@tanstack/react-query-persist-client';
import { afterAll, expect, jest, mock, spyOn, test } from 'bun:test';
import { createElement, type ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { QueryClient, useQuery } = await import('@tanstack/react-query');
const { act, renderHook, waitFor } = await import('@testing-library/react');

// Native modules do not load under bun; keep the real persister over an
// in-memory MMKV substitute and stub the unused network edges.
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
// `./up-next` and `./watchlist` (imported below) reach `./mapping` /
// `./simkl` (plan 0034 U7), whose auth re-export reaches expo-crypto —
// mirror the surface it consumes instead of loading the whole expo package
// under bun (the `state/queries/simkl.test.ts` pattern).
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const { anilistQueryKeys } = await import('./anilist');
const { diaryQueryKeys } = await import('./diary-pages');
const { hardcoverQueryKeys } = await import('./hardcover');
const { letterboxdQueryKeys } = await import('./letterboxd');
const { createQueryPersister, deserialize, isPersistedQueryKey, serialize, shouldPersistQuery } =
  await import('./persist');
const { PersistQueryClientProvider } = await import('./persist-provider');
const { traktQueryKeys } = await import('./trakt');
const { simklQueryKeys } = await import('./simkl');
const { upNextQueryKeys } = await import('./up-next');
const { watchlistQueryKeys } = await import('./watchlist');

function clientWith(queryKey: readonly unknown[], data: unknown): PersistedClient {
  return {
    timestamp: 0,
    buster: 'test',
    clientState: {
      mutations: [],
      queries: [
        {
          queryKey: [...queryKey],
          queryHash: JSON.stringify(queryKey),
          state: { data },
        },
      ],
    },
  } as unknown as PersistedClient;
}

function restoredData(client: PersistedClient): unknown {
  return deserialize(serialize(client)).clientState.queries[0]?.state.data;
}

test('a corrupt snapshot is discarded and queries resume without an unhandled rejection', async () => {
  store.set('shinobu.query-cache', '{broken');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const persister = createQueryPersister();
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(PersistQueryClientProvider, { client, persister, children });
  const read = renderHook(
    () => useQuery({ queryKey: ['restore-recovery'], queryFn: async () => 'fresh' }),
    { wrapper },
  );
  try {
    await waitFor(() => expect(read.result.current.data).toBe('fresh'));
    expect(store.size).toBe(0);
  } finally {
    read.unmount();
    client.clear();
    error.mockRestore();
    warning.mockRestore();
    store.clear();
  }
});

test('batches completed refetches into one current snapshot and flushes pending removals on cleanup', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const keys = Array.from({ length: 20 }, (_, index) => traktQueryKeys.showProgress(index));
  for (const key of keys) client.setQueryData(key, 'cached');
  const persister = createQueryPersister();
  const persistClient = spyOn(persister, 'persistClient');
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(PersistQueryClientProvider, { client, persister, children });
  const read = renderHook(() => null, { wrapper });
  const cache = client.getQueryCache();
  const originalGetAll = cache.getAll.bind(cache);
  let visits = 0;
  const getAll = spyOn(cache, 'getAll').mockImplementation(() => {
    const queries = originalGetAll();
    visits += queries.length;
    return queries;
  });
  const responses = keys.map(() => Promise.withResolvers<string>());
  let fetching: Promise<string>[] = [];
  try {
    await act(async () => {});
    jest.useFakeTimers();
    act(() => {
      client.setQueryData(['media-details', 'unpersisted'], 'ignored');
      fetching = keys.map((queryKey, index) =>
        client.fetchQuery({ queryKey, queryFn: () => responses[index]!.promise }),
      );
    });
    act(() => jest.advanceTimersByTime(2_000));
    expect(persistClient).not.toHaveBeenCalled();
    expect(getAll).not.toHaveBeenCalled();
    getAll.mockClear();
    visits = 0;
    await act(async () => {
      responses.forEach((response, index) => response.resolve(`fresh-${index}`));
      await Promise.all(fetching);
    });
    act(() => jest.advanceTimersByTime(1_999));
    expect(persistClient).not.toHaveBeenCalled();
    expect(getAll).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(persistClient).toHaveBeenCalledTimes(1);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(visits).toBe(21);
    act(() => jest.advanceTimersByTime(1));
    expect(
      deserialize(store.get('shinobu.query-cache')!).clientState.queries.map(
        (query) => query.state.data,
      ),
    ).toEqual(keys.map((_, index) => `fresh-${index}`));

    act(() => client.setQueryData(keys[0]!, 'latest'));
    act(() => jest.advanceTimersByTime(1_999));
    act(() => client.removeQueries({ queryKey: keys[1], exact: true }));
    act(() => jest.advanceTimersByTime(1_999));
    expect(persistClient).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1));
    const saved = persistClient.mock.calls[1]?.[0].clientState.queries;
    expect(saved).toHaveLength(19);
    expect(saved?.[0]?.state.data).toBe('latest');
    expect(saved?.some((query) => JSON.stringify(query.queryKey) === JSON.stringify(keys[1]))).toBe(
      false,
    );

    for (let tick = 0; tick < 5; tick += 1) {
      act(() => client.setQueryData(keys[2]!, `trickle-${tick}`));
      act(() => jest.advanceTimersByTime(1_999));
    }
    expect(persistClient).toHaveBeenCalledTimes(2);
    act(() => client.setQueryData(keys[2]!, 'trickle-5'));
    act(() => jest.advanceTimersByTime(5));
    expect(persistClient).toHaveBeenCalledTimes(3);

    act(() => client.removeQueries({ queryKey: ['trakt'], exact: false }));
    read.unmount();
    expect(persistClient).toHaveBeenCalledTimes(4);
    expect(persistClient.mock.calls[3]?.[0].clientState.queries).toEqual([]);
    act(() => jest.advanceTimersByTime(2_000));
    expect(persistClient).toHaveBeenCalledTimes(4);
    expect(deserialize(store.get('shinobu.query-cache')!).clientState.queries).toEqual([]);
  } finally {
    responses.forEach((response) => response.resolve('cleanup'));
    await Promise.allSettled(fetching);
    read.unmount();
    jest.useRealTimers();
    getAll.mockRestore();
    persistClient.mockRestore();
    client.clear();
    store.clear();
  }
});

test('serialize round-trips Sets and Maps, and writes only an infinite query’s first page', () => {
  const progress = restoredData(
    clientWith(traktQueryKeys.showProgress(7), { watchedKeys: new Set(['1-1', '1-2']) }),
  ) as { watchedKeys: Set<string> };
  expect(progress.watchedKeys).toBeInstanceOf(Set);
  expect(progress.watchedKeys.has('1-2')).toBe(true);
  expect(progress.watchedKeys.size).toBe(2);

  const plain = { trakt: [{ item: { id: 'trakt-1' } }], anilist: [], errors: [] };
  expect(restoredData(clientWith(upNextQueryKeys.inputs(), plain))).toEqual(plain);

  expect(
    restoredData(
      clientWith(diaryQueryKeys.feed(['simkl'], '', ''), {
        pages: [{ slices: {} }, { slices: {} }],
        pageParams: [{ simkl: 1 }, { simkl: 2 }],
      }),
    ),
  ).toEqual({ pages: [{ slices: {} }], pageParams: [{ simkl: 1 }] });

  const episodes = restoredData(
    clientWith(
      ['mapping', 'anilist-episodes', 154587],
      new Map([
        [1, { season: 1, number: 1 }],
        [2, { season: 1, number: 2 }],
      ]),
    ),
  ) as Map<number, { season: number; number: number }>;
  expect(episodes).toBeInstanceOf(Map);
  expect(episodes.size).toBe(2);
  expect(episodes.get(2)).toEqual({ season: 1, number: 2 });
  expect([...episodes.values()].map((episode) => episode.season)).toEqual([1, 1]);

  const nested = restoredData(
    clientWith(['mapping', 'anilist-episodes', 1], {
      a: { b: new Map([['k', 1]]) },
      c: new Map<string, number>(),
      d: new Set(['x']),
    }),
  ) as { a: { b: Map<string, number> }; c: Map<string, number>; d: Set<string> };
  expect(nested.a.b.get('k')).toBe(1);
  expect(nested.c.size).toBe(0);
  expect(nested.d.has('x')).toBe(true);
});

test('only the home critical path persists, and streamed gathers wait for their last provider', () => {
  for (const key of [
    upNextQueryKeys.inputs(),
    traktQueryKeys.watchedShows(),
    traktQueryKeys.showProgress(1234),
    anilistQueryKeys.currentAnimeEntries(),
    hardcoverQueryKeys.reading(),
    anilistQueryKeys.viewer(),
    anilistQueryKeys.seasonalAnime({ season: 'SUMMER', year: 2026 }),
    ['mapping', 'anizip', { anilistId: 1 }],
    ['mapping', 'anilist-episodes', 1],
    letterboxdQueryKeys.watchlist('gian'),
    simklQueryKeys.trending('movies'),
    simklQueryKeys.trending('tv'),
    watchlistQueryKeys.inputs(),
    diaryQueryKeys.feed(['simkl'], '', ''),
    letterboxdQueryKeys.lists('gian', 'liked'),
    letterboxdQueryKeys.slug(27205),
    [...letterboxdQueryKeys.film('inception'), true],
    [...letterboxdQueryKeys.filmWatchesRoot(), 'gian', 'inception', null],
  ])
    expect({ key, persisted: isPersistedQueryKey(key) }).toEqual({ key, persisted: true });

  for (const key of [
    ['mapping', 'anizip-episodes', 1],
    traktQueryKeys.search('cowboy bebop', 20),
    anilistQueryKeys.search('bebop', 20, 'ANIME'),
    traktQueryKeys.images('TV', 1),
    traktQueryKeys.seasons(1),
    ['media-details', 'trakt-1'],
    ['tmdb', 'person', 1],
    ['mapping', 'trakt-search', 'bebop', 1998],
    ['mapping', 'season-layout', 1, 2],
    diaryQueryKeys.filmPlays(['simkl'], { tmdb: 1 }),
    ['trakt', 'watched-shows-elsewhere'],
    ['up-next'],
    ['watchlist-elsewhere', 'inputs'],
  ])
    expect({ key, persisted: isPersistedQueryKey(key) }).toEqual({ key, persisted: false });

  const client = new QueryClient();
  for (const queryKey of [upNextQueryKeys.inputs(), watchlistQueryKeys.inputs()]) {
    const query = client
      .getQueryCache()
      .build<unknown, Error, unknown, readonly unknown[]>(client, { queryKey });
    query.setState({ status: 'success', fetchStatus: 'fetching', data: { inputs: [] } });
    expect(shouldPersistQuery(query)).toBe(false);
    query.setState({ fetchStatus: 'idle' });
    expect(shouldPersistQuery(query)).toBe(true);
  }
  client.clear();
});
