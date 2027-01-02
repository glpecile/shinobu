import {
  isCancelledError,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { afterAll, beforeEach, describe, expect, jest, mock, setSystemTime, test } from 'bun:test';
import type * as Effect from 'effect/Effect';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

import type { ShinobuEnv } from '@/lib/core/env';
import type { Alignment } from '@/lib/providers/mapping/alignment';
import type { SimklLibraryEntry } from '@/lib/providers/simkl/normalize';
import type { NormalizedMediaItem } from '@/types/media';

process.env.EXPO_OS = 'web';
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

let routes: Array<[match: string, body: unknown, status?: number]> = [];
let pendingResponse: { promise: Promise<Response>; started: () => void } | undefined;
let onFetch: (() => void) | undefined;
const requestedUrls: string[] = [];
let publicId: number | null = null;
mock.module('@/lib/http/client', () => ({
  httpFetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('/api/simkl/public-id')) return Response.json({ simklId: publicId });
    onFetch?.();
    if (pendingResponse != null) {
      pendingResponse.started();
      return pendingResponse.promise;
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    const hit = routes.find(([match]) => url.includes(match) || body.includes(match));
    if (hit == null) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(hit[1]), {
      status: hit[2] ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
}));
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));

// `tmdbToken()` is gated on `isServer()` (`typeof window === 'undefined'`)
// and bun has no
// `window` by default — faked in here (the `letterboxd.test.ts`/
// `up-next.test.ts` precedent) so `movieSearchQuery`'s TMDB fallback actually
// resolves a token instead of reading as permanently server-side. Removed
// afterwards — bun shares one process across files.
const globals = globalThis as { window?: unknown };
globals.window = {};
const realTmdbTokenEnv = process.env.EXPO_PUBLIC_TMDB_TOKEN;
afterAll(() => {
  delete globals.window;
  // Restore everything the per-test setup mutates in shared process state —
  // in a non-isolated run, leaked Trakt credentials flip
  // `trakt-migration.test.ts`'s usable-provider assertions.
  clearProviderClientId('trakt');
  process.env.EXPO_PUBLIC_TMDB_TOKEN = realTmdbTokenEnv;
  clearTmdbToken();
});

const {
  simklLookupParamsFor,
  useSimklLookupQuery,
  useAniListIdByTmdbQuery,
  useMovieCatalogueQuery,
  useSimklCombinedProgressQuery,
  mappingQueryKeys,
  useTraktIdentityQuery,
} = await import('./mapping');
const core = await import('@/lib/core/mapping');
const { appEnv, runCore } = await import('@/state/env');
const onClient =
  <Args extends unknown[], A>(
    read: (env: ShinobuEnv, ...args: Args) => Effect.Effect<A, unknown>,
  ) =>
  (client: QueryClient, ...args: Args): Promise<A> =>
    runCore(read(appEnv(client), ...args));
const cachedAiredPlacement = onClient(core.cachedAiredPlacement);
const cachedAniListIdByTitle = onClient(core.cachedAniListIdByTitle);
const cachedAniZipEpisodeMap = onClient(core.cachedAniZipEpisodeMap);
const cachedAniZipIds = onClient(core.cachedAniZipIds);
const cachedSimklAnimeIds = onClient(core.cachedSimklAnimeIds);
const cachedSeasonLayout = onClient(core.cachedSeasonLayout);
const cachedTmdbAnimeMatch = onClient(core.cachedTmdbAnimeMatch);
const cachedTmdbMovieIdByTitle = onClient(core.cachedTmdbMovieIdByTitle);
const cachedTmdbTvIdByTvdb = onClient(core.cachedTmdbTvIdByTvdb);
const cachedTraktLookup = onClient(core.cachedTraktLookup);
const cachedTraktTextSearch = onClient(core.cachedTraktTextSearch);
const { setProviderClientId, clearProviderClientId, clearProviderSession, setProviderSession } =
  await import('@/state/session/tokens');
const { clearTmdbToken } = await import('@/state/session/tmdb-token');

beforeEach(() => {
  store.clear();
  routes = [];
  pendingResponse = undefined;
  onFetch = undefined;
  requestedUrls.length = 0;
  publicId = null;
  // Trakt credentials are BYO-only after detachment (plan 0034 R12) — the
  // stored client id is the whole gate; `store.clear()` above already wiped
  // it, this is belt-and-braces for readers.
  clearProviderClientId('trakt');
  setProviderSession('simkl', { accessToken: 'at', refreshToken: 'rt' });
  // `tmdbToken()` caches its resolved value at module scope — reset both the
  // stored value and the cache so each test's env var actually takes effect
  // instead of leaking the previous test's (or the real dev `.env`'s) token.
  process.env.EXPO_PUBLIC_TMDB_TOKEN = '';
  clearTmdbToken();
});

function freshClient() {
  return new QueryClient();
}

function calledHost(host: string): boolean {
  return requestedUrls.some((url) => url.includes(host));
}

function waitForFetchCount(count: number): Promise<void> {
  return new Promise((resolve) => {
    if (requestedUrls.length >= count) {
      resolve();
      return;
    }
    onFetch = () => {
      if (requestedUrls.length >= count) {
        onFetch = undefined;
        resolve();
      }
    };
  });
}

const heatTrakt = [{ type: 'movie', movie: { title: 'Heat', ids: { trakt: 1 } } }];
const heatSimkl = [{ type: 'movie', title: 'Heat', ids: { simkl: 5 } }];
const heatTmdbSearch = { results: [{ id: 949, title: 'Heat', release_date: '1995-12-15' }] };

describe('cachedTraktLookup (plan 0034 KTD-8)', () => {
  test('with Trakt credentials, resolves via Trakt, never Simkl, and does not cache a 503', async () => {
    setProviderClientId('trakt', 'trakt-cid');
    routes = [['api.trakt.tv/search/tmdb/949', heatTrakt]];
    expect(
      (await cachedTraktLookup(freshClient(), { source: 'tmdb', id: 949, kind: 'movie' }))?.id,
    ).toBe('trakt-1');
    expect(calledHost('api.trakt.tv')).toBe(true);
    expect(calledHost('api.simkl.com')).toBe(false);

    requestedUrls.length = 0;
    const client = freshClient();
    const params = { source: 'tmdb', id: 949, kind: 'movie' } as const;
    routes = [['api.trakt.tv/search/tmdb/949', {}, 503]];
    expect(await cachedTraktLookup(client, params)).toBeNull();
    routes = [['api.trakt.tv/search/tmdb/949', heatTrakt]];
    expect((await cachedTraktLookup(client, params))?.id).toBe('trakt-1');
    expect(
      requestedUrls.filter((url) => url.includes('api.trakt.tv/search/tmdb/949')),
    ).toHaveLength(2);
    client.clear();
  });

  test('without Trakt credentials, detail identity and public lookup share one Simkl request', async () => {
    routes = [['api.simkl.com/search/id', heatSimkl]];

    const client = freshClient();
    const item: NormalizedMediaItem = {
      id: 'tmdb-movie-949',
      title: 'Heat',
      type: 'MOVIE',
      coverImage: '',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '',
      externalIds: { tmdb: 949 },
    };
    let publicLookup!: ReturnType<typeof useSimklLookupQuery>;
    let identityLookup!: ReturnType<typeof useTraktIdentityQuery>;
    function Read() {
      publicLookup = useSimklLookupQuery({ tmdb: 949, type: 'movie' });
      identityLookup = useTraktIdentityQuery(item);
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Read)));
    const [publicResult, identityResult, result] = await Promise.all([
      publicLookup.refetch(),
      identityLookup.refetch(),
      cachedTraktLookup(client, {
        source: 'tmdb',
        id: 949,
        kind: 'movie',
      }),
    ]);

    expect(publicResult.data?.id).toBe('simkl-5');
    expect(identityResult.data?.id).toBe('simkl-5');
    expect(result?.id).toBe('simkl-5');
    expect(calledHost('api.trakt.tv')).toBe(false);
    expect(calledHost('api.simkl.com')).toBe(true);
    const simklUrl = requestedUrls.find((url) => url.includes('api.simkl.com'));
    expect(simklUrl).toContain('tmdb=949');
    expect(simklUrl).toContain('type=movie');
    expect(requestedUrls.filter((url) => url.includes('api.simkl.com'))).toHaveLength(1);
    client.clear();
  });

  test('a Simkl failure is an error for the lookup and a miss for identity, and a public miss is cached', async () => {
    routes = [['api.simkl.com/search/id', {}, 429]];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let publicLookup!: ReturnType<typeof useSimklLookupQuery>;
    function Read() {
      publicLookup = useSimklLookupQuery({ tmdb: 949, type: 'movie' });
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Read)));
    const [publicResult, identity] = await Promise.allSettled([
      publicLookup.refetch({ throwOnError: true }),
      cachedTraktLookup(client, { source: 'tmdb', id: 949, kind: 'movie' }),
    ]);
    expect(publicResult).toMatchObject({
      status: 'rejected',
      reason: { _tag: 'ProviderRateLimitError' },
    });
    expect(identity).toMatchObject({ status: 'fulfilled', value: null });
    client.clear();

    routes = [['api.simkl.com/search/id', []]];
    expect(
      await cachedTraktLookup(freshClient(), { source: 'imdb', id: 'tt0113277', kind: 'movie' }),
    ).toBeNull();

    requestedUrls.length = 0;
    clearProviderSession('simkl');
    const sessionless = freshClient();
    expect(
      await cachedTraktLookup(sessionless, { source: 'tmdb', id: 949, kind: 'movie' }),
    ).toBeNull();
    expect(
      sessionless
        .getQueryCache()
        .getAll()
        .map((query) => query.state.status),
    ).toEqual(['success']);
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain('/api/simkl/public-id?');
  });

  test('unmounting a variant poster keeps the active detail identity request alive', async () => {
    const client = freshClient();
    const tmdbId = 949;
    const response = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    pendingResponse = { promise: response.promise, started: () => started.resolve() };
    function PublicRead() {
      useSimklLookupQuery({ tmdb: tmdbId, type: 'movie' });
      return null;
    }
    function IdentityRead() {
      useTraktIdentityQuery({
        id: 'tmdb-movie-949',
        title: 'Heat',
        type: 'MOVIE',
        coverImage: '',
        currentProgress: 0,
        progressUnit: 'episode',
        lastUpdated: '',
        externalIds: { tmdb: tmdbId },
      });
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(PublicRead)));
    const publicQuery = client.getQueryCache().getAll().at(-1)!;
    const publicObserver = new QueryObserver(client, {
      ...publicQuery.options,
      queryKey: publicQuery.queryKey,
    });
    renderToString(createElement(QueryClientProvider, { client }, createElement(IdentityRead)));
    const identityQuery = client.getQueryCache().getAll().at(-1)!;
    const identityObserver = new QueryObserver(client, {
      ...identityQuery.options,
      queryKey: identityQuery.queryKey,
    });
    const unsubscribePublic = publicObserver.subscribe(() => {});
    const unsubscribeIdentity = identityObserver.subscribe(() => {});
    const lookup = cachedTraktLookup(client, { source: 'tmdb', id: 949, kind: 'movie' });
    try {
      await started.promise;
      unsubscribePublic();
      response.resolve(Response.json(heatSimkl));
      expect((await lookup)?.id).toBe('simkl-5');
      expect(identityObserver.getCurrentResult().data).toMatchObject({ id: 'simkl-5' });
      expect(requestedUrls).toHaveLength(1);
    } finally {
      unsubscribePublic();
      unsubscribeIdentity();
      client.clear();
    }
  });

  test('cancelling an identity lookup rejects instead of caching a mapping miss', async () => {
    const client = freshClient();
    const response = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    pendingResponse = { promise: response.promise, started: () => started.resolve() };
    const result = cachedTraktLookup(client, { source: 'tmdb', id: 949, kind: 'movie' }).then(
      () => false,
      isCancelledError,
    );
    await started.promise;
    await client.cancelQueries();
    expect(await result).toBe(true);
    response.resolve(Response.json([]));
    client.clear();
  });

  test('the forever-cache serves repeats, and connecting Trakt re-resolves a Simkl-shaped identity', async () => {
    const client = freshClient();
    routes = [
      ['api.simkl.com/search/id', heatSimkl],
      ['api.trakt.tv/search/tmdb/949', heatTrakt],
    ];
    const params = { source: 'tmdb', id: 949, kind: 'movie' } as const;

    expect((await cachedTraktLookup(client, params))?.id).toBe('simkl-5');
    expect((await cachedTraktLookup(client, params))?.id).toBe('simkl-5');
    expect(requestedUrls.filter((url) => url.includes('api.simkl.com'))).toHaveLength(1);

    setProviderClientId('trakt', 'byo-cid');

    const after = await cachedTraktLookup(client, params);
    expect(after?.id).toBe('trakt-1');
    expect(after?.externalIds.trakt).toBe(1);
  });
});

test('cachedTraktTextSearch picks Trakt or TMDB by credentials and re-resolves once a token is saved', async () => {
  setProviderClientId('trakt', 'trakt-cid');
  routes = [
    [
      'api.trakt.tv/search/movie,show',
      [{ type: 'movie', movie: { title: 'Heat', year: 1995, ids: { trakt: 1 } } }],
    ],
  ];
  expect((await cachedTraktTextSearch(freshClient(), 'Heat', 1995))?.id).toBe('trakt-1');
  expect(calledHost('api.trakt.tv')).toBe(true);
  expect(calledHost('api.themoviedb.org')).toBe(false);

  clearProviderClientId('trakt');
  requestedUrls.length = 0;
  const client = freshClient();
  routes = [['api.themoviedb.org/3/search/movie', heatTmdbSearch]];
  expect(await cachedTraktTextSearch(client, 'Heat', 1995)).toBeNull();
  expect(requestedUrls).toHaveLength(0);

  withTmdbToken();
  expect((await cachedTraktTextSearch(client, 'Heat', 1995))?.externalIds.tmdb).toBe(949);
  expect(calledHost('api.trakt.tv')).toBe(false);
  expect(calledHost('api.themoviedb.org')).toBe(true);
});

test('cachedSeasonLayout asks TMDB first, falls back to Trakt, and caches no unanswered failure', async () => {
  expect(await cachedSeasonLayout(freshClient(), {})).toBeNull();
  expect(requestedUrls).toHaveLength(0);

  const nullFirst = freshClient();
  routes = [
    ['api.themoviedb.org/3/tv/100', { seasons: [] }],
    ['api.trakt.tv/shows/200/seasons', [{ number: 1, episode_count: 10 }]],
  ];
  expect(await cachedSeasonLayout(nullFirst, { tmdb: 100, trakt: 200 })).toBeNull();
  setProviderClientId('trakt', 'byo-cid');
  expect(await cachedSeasonLayout(nullFirst, { tmdb: 100, trakt: 200 })).toEqual([
    { season: 1, episodeCount: 10 },
  ]);

  requestedUrls.length = 0;
  routes = [
    ['api.themoviedb.org/3/tv/100', { seasons: [{ season_number: 1, episode_count: 12 }] }],
  ];
  expect(await cachedSeasonLayout(freshClient(), { tmdb: 100, trakt: 200 })).toEqual([
    { season: 1, episodeCount: 12 },
  ]);
  expect(calledHost('api.themoviedb.org')).toBe(true);
  expect(calledHost('api.trakt.tv')).toBe(false);

  withTmdbToken();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  routes = [
    ['api.themoviedb.org/3/tv/100', {}, 503],
    ['api.trakt.tv/shows/200/seasons', [{ number: 1, episode_count: 10 }]],
  ];
  expect(await cachedSeasonLayout(client, { tmdb: 100, trakt: 200 })).toEqual([
    { season: 1, episodeCount: 10 },
  ]);
  client.clear();
  routes[1] = ['api.trakt.tv/shows/200/seasons', []];
  expect(await cachedSeasonLayout(client, { tmdb: 100, trakt: 200 })).toBeNull();
  routes[1] = ['api.trakt.tv/shows/200/seasons', [{ number: 1, episode_count: 10 }]];
  expect(await cachedSeasonLayout(client, { tmdb: 100, trakt: 200 })).toEqual([
    { season: 1, episodeCount: 10 },
  ]);
  client.clear();
});

describe('useAniListIdByTmdbQuery', () => {
  test('a cached ani.zip miss does not search AniList for live-action details', () => {
    const client = freshClient();
    client.setQueryData(mappingQueryKeys.anizip({ tmdbId: 949 }), null);
    const item: NormalizedMediaItem = {
      id: 'tmdb-movie-949',
      title: 'Heat',
      type: 'MOVIE',
      year: 1995,
      genres: ['Crime'],
      coverImage: '',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '',
      externalIds: { tmdb: 949 },
    };
    function Read() {
      useAniListIdByTmdbQuery(item);
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Read)));
    const query = client.getQueryCache().getAll().at(-1)!;
    const observer = new QueryObserver(client, { ...query.options, queryKey: query.queryKey });
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().fetchStatus).toBe('idle');
      expect(requestedUrls).toHaveLength(0);
    } finally {
      unsubscribe();
      client.clear();
    }
  });
});

describe('cachedSimklAnimeIds', () => {
  test('lookups for a cold diary page leave at most 8 a second, under the 10 GET/s Simkl allows', async () => {
    const client = freshClient();
    routes = [['api.simkl.com/search/id', []]];
    jest.useFakeTimers();
    try {
      const pending = Promise.all(
        [1, 2, 3].map((anilist) => cachedSimklAnimeIds(client, { anilist: 900_000 + anilist })),
      );
      await waitForFetchCount(1);
      expect(requestedUrls).toHaveLength(1);

      jest.advanceTimersByTime(124);
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(requestedUrls).toHaveLength(1);

      jest.advanceTimersByTime(1);
      await waitForFetchCount(2);
      expect(requestedUrls).toHaveLength(2);

      jest.advanceTimersByTime(124);
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(requestedUrls).toHaveLength(2);

      jest.advanceTimersByTime(1);
      await pending;
      expect(requestedUrls).toHaveLength(3);
    } finally {
      onFetch = undefined;
      jest.advanceTimersByTime(125);
      jest.useRealTimers();
      client.clear();
    }
  });

  test('reads anime ids with a session, rejects a show, and uses the public bridge without a session', async () => {
    routes = [
      ['/search/id', [{ type: 'anime', title: 'Frieren', ids: { simkl: 7 } }]],
      [
        '/tv/7',
        { type: 'anime', title: 'Frieren', ids: { simkl: 7, tvdb: 424536, anilist: 154587 } },
      ],
    ];
    expect(await cachedSimklAnimeIds(freshClient(), { anilist: 154587 })).toMatchObject({
      simkl: 7,
      tvdb: 424536,
    });
    routes = [['/search/id', [{ type: 'tv', title: 'Heat', ids: { simkl: 8 } }]]];
    expect(await cachedSimklAnimeIds(freshClient(), { tmdb: 1, type: 'show' })).toBeNull();
    expect(requestedUrls.some((url) => url.includes('/tv/8'))).toBe(false);

    requestedUrls.length = 0;
    clearProviderSession('simkl');
    publicId = 7;
    routes = [
      [
        '/tv/7',
        { type: 'anime', title: 'Frieren', ids: { simkl: 7, tvdb: 424536, anilist: 154587 } },
      ],
    ];
    expect(await cachedSimklAnimeIds(freshClient(), { anilist: 154587 })).toMatchObject({
      simkl: 7,
      tvdb: 424536,
    });
    expect(requestedUrls.some((url) => url.includes('/search/id'))).toBe(false);
  });
});

test('cachedAniZipIds re-asks an unmapped record after a day, keeps it on failure, never re-asks a mapped one', async () => {
  const dayOld = { updatedAt: Date.now() - 25 * 60 * 60_000 };
  const unmapped = freshClient();
  unmapped.setQueryData(
    mappingQueryKeys.anizip({ anilistId: 177686 }),
    { anilist: 177686 },
    dayOld,
  );
  routes = [['anilist_id=177686', { mappings: { anilist_id: 177686, themoviedb_id: '1294972' } }]];
  expect(await cachedAniZipIds(unmapped, { anilistId: 177686 })).toMatchObject({ tmdb: 1294972 });

  const failing = freshClient();
  failing.setQueryData(
    mappingQueryKeys.anizip({ anilistId: 177686 }),
    { anilist: 177686, imdb: 'tt1' },
    dayOld,
  );
  routes = [['anilist_id=177686', {}, 500]];
  expect(await cachedAniZipIds(failing, { anilistId: 177686 })).toEqual({
    anilist: 177686,
    imdb: 'tt1',
  });

  requestedUrls.length = 0;
  const mapped = freshClient();
  mapped.setQueryData(
    mappingQueryKeys.anizip({ anilistId: 16498 }),
    { anilist: 16498, tvdb: 267440 },
    { updatedAt: Date.now() - 400 * 24 * 60 * 60_000 },
  );
  expect(await cachedAniZipIds(mapped, { anilistId: 16498 })).toEqual({
    anilist: 16498,
    tvdb: 267440,
  });
  expect(requestedUrls).toHaveLength(0);
});

function media(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'item',
    title: 'Frieren',
    type: 'TV',
    coverImage: '',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: {},
    ...overrides,
  };
}

function withTmdbToken() {
  process.env.EXPO_PUBLIC_TMDB_TOKEN = 'tmdb-token';
  clearTmdbToken();
}

const ids = (externalIds: NormalizedMediaItem['externalIds'], extra = {}) =>
  simklLookupParamsFor({ type: 'TV', externalIds, ...extra });

test('simklLookupParamsFor names an item by its strongest id, and nothing when Simkl already keys it', () => {
  expect(ids({ simkl: 1, anilist: 2 })).toBeNull();
  expect(ids({ anilist: 2, mal: 3, tmdb: 4 }, { type: 'MANGA' })).toBeNull();
  expect(ids({ anilist: 2, mal: 3, tmdb: 4 })).toEqual({ anilist: 2 });
  expect(ids({ mal: 3, tmdb: 4 })).toEqual({ mal: 3 });
  expect(ids({ tmdb: 4 })).toEqual({ tmdb: 4, type: 'show' });
  expect(ids({ tmdb: 4 }, { type: 'MOVIE' })).toEqual({ tmdb: 4, type: 'movie' });
  expect(ids({ tmdb: 4 }, { type: 'ANIME', isFilm: true })).toEqual({ tmdb: 4, type: 'movie' });
  expect(ids({})).toBeNull();
});

test('cachedAniListIdByTitle asks AniList only for a dated, titled, animated TMDB title and caches the match', async () => {
  const animated = media({ year: 2023, genres: ['Animation'], externalIds: { tmdb: 209867 } });
  const client = freshClient();
  expect(await cachedAniListIdByTitle(client, { ...animated, year: undefined })).toBeNull();
  expect(await cachedAniListIdByTitle(client, { ...animated, title: '' })).toBeNull();
  expect(await cachedAniListIdByTitle(client, { ...animated, genres: ['Drama'] })).toBeNull();
  expect(await cachedAniListIdByTitle(client, { ...animated, genres: undefined })).toBeNull();
  expect(await cachedAniListIdByTitle(client, { ...animated, type: 'ANIME' })).toBeNull();
  expect(requestedUrls).toHaveLength(0);

  routes = [
    [
      'graphql.anilist.co',
      {
        data: {
          Page: {
            media: [
              {
                id: 154587,
                type: 'ANIME',
                format: 'TV',
                seasonYear: 2023,
                title: { romaji: 'Frieren' },
              },
            ],
          },
        },
      },
    ],
  ];
  expect(await cachedAniListIdByTitle(client, { ...animated, genres: ['anime'] })).toBe(154587);
  expect(
    await cachedAniListIdByTitle(client, { ...animated, type: 'MOVIE', genres: ['Animation'] }),
  ).toBeNull();
  expect(await cachedAniListIdByTitle(client, animated)).toBe(154587);
  expect(requestedUrls).toHaveLength(2);
});

describe('cachedAniZipEpisodeMap', () => {
  test('maps entry episodes to canonical ones and checks offsets against the airing schedule once', async () => {
    routes = [['anilist_id=1', { episodes: { '1': { seasonNumber: 2, episodeNumber: 13 } } }]];
    expect(await cachedAniZipEpisodeMap(freshClient(), 1)).toEqual(
      new Map([[1, { season: 2, number: 13 }]]),
    );
    routes = [['anilist_id=1', {}, 500]];
    expect(await cachedAniZipEpisodeMap(freshClient(), 1)).toBeNull();

    const cases: {
      days: string[];
      expected: Awaited<ReturnType<typeof cachedAniZipEpisodeMap>>;
    }[] = [
      {
        days: ['2023-07-02', '2023-07-09', '2023-07-16'],
        expected: new Map([
          [2, { season: 2, number: 1, anidb: 1 }],
          [3, { season: 2, number: 2, anidb: 2 }],
        ]),
      },
      {
        days: ['2023-07-09', '2023-07-16'],
        expected: new Map([
          [1, { season: 2, number: 1 }],
          [2, { season: 2, number: 2 }],
        ]),
      },
      { days: [], expected: 'unverified' },
      { days: ['2023-07-02', '2023-07-09', '2023-07-13'], expected: 'unverified' },
    ];
    for (const { days, expected } of cases) {
      requestedUrls.length = 0;
      routes = [
        [
          'anilist_id=146065',
          {
            episodes: {
              '1': { seasonNumber: 2, episodeNumber: 1, airDate: '2023-07-10' },
              '2': { seasonNumber: 2, episodeNumber: 2, airDate: '2023-07-17' },
              S1: { seasonNumber: 0, episodeNumber: 2, airDate: '2023-07-03' },
            },
          },
        ],
        [
          'graphql.anilist.co',
          {
            data: {
              Media: {
                episodes: days.length || 3,
                airingSchedule: {
                  edges: days.map((day, index) => ({
                    node: { episode: index + 1, airingAt: Date.parse(day) / 1000 },
                  })),
                },
              },
            },
          },
        ],
      ];
      const client = freshClient();
      client.setQueryData(['mapping', 'anizip-episodes', 146065], new Map());
      expect({ days, map: await cachedAniZipEpisodeMap(client, 146065) }).toEqual({
        days,
        map: expected,
      });
      expect(await cachedAniZipEpisodeMap(client, 146065)).toEqual(expected);
      expect(requestedUrls).toHaveLength(2);
    }
  });

  test('a transient or rate-limited schedule read is unverified without caching it', async () => {
    const anizip = {
      episodes: {
        '1': { seasonNumber: 2, episodeNumber: 1, airDate: '2023-07-10' },
        S1: { seasonNumber: 0, episodeNumber: 2, airDate: '2023-07-03' },
      },
    };
    const client = freshClient();
    routes = [
      ['anilist_id=146065', anizip],
      ['graphql.anilist.co', {}, 503],
    ];
    expect(await cachedAniZipEpisodeMap(client, 146065)).toBe('unverified');

    routes = [
      ['anilist_id=146065', anizip],
      [
        'graphql.anilist.co',
        {
          data: {
            Media: {
              episodes: 2,
              airingSchedule: {
                edges: [
                  { node: { episode: 1, airingAt: Date.parse('2023-07-02') / 1000 } },
                  { node: { episode: 2, airingAt: Date.parse('2023-07-09') / 1000 } },
                ],
              },
            },
          },
        },
      ],
    ];
    expect(await cachedAniZipEpisodeMap(client, 146065)).toEqual(
      new Map([[2, { season: 2, number: 1, anidb: 1 }]]),
    );

    const { createQueryClient } = await import('./query-client');
    const retrying = createQueryClient();
    requestedUrls.length = 0;
    routes = [
      ['anilist_id=146065', anizip],
      ['graphql.anilist.co', {}, 429],
    ];
    // Keep the rate-limit cooldown in the past when the test restores the clock.
    setSystemTime(new Date('2000-01-01'));
    try {
      expect(await cachedAniZipEpisodeMap(retrying, 146065)).toBe('unverified');
      expect(requestedUrls).toHaveLength(2);
    } finally {
      retrying.clear();
      setSystemTime();
    }
  });
});

test('cachedTmdbTvIdByTvdb finds the TMDB show behind a TVDB id and re-asks after an outage', async () => {
  withTmdbToken();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  routes = [['/find/267440', {}, 503]];
  expect(await cachedTmdbTvIdByTvdb(client, 267440)).toBeNull();
  routes = [['/find/267440?external_source=tvdb_id', { tv_results: [{ id: 1429 }] }]];
  expect(await cachedTmdbTvIdByTvdb(client, 267440)).toBe(1429);
});

test('cachedTmdbAnimeMatch searches the English title without its year once it has an AniList id and a token', async () => {
  const entry = media({
    type: 'ANIME',
    title: 'Sousou no Frieren',
    titles: { english: 'Frieren (2023)' },
    year: 2023,
    externalIds: { anilist: 154587 },
  });
  expect(await cachedTmdbAnimeMatch(freshClient(), entry)).toBeNull();
  withTmdbToken();
  expect(await cachedTmdbAnimeMatch(freshClient(), { ...entry, externalIds: {} })).toBeNull();
  expect(requestedUrls).toHaveLength(0);

  routes = [
    [
      '/search/multi',
      {
        results: [{ media_type: 'tv', id: 209867, name: 'Frieren', first_air_date: '2023-09-29' }],
      },
    ],
  ];
  expect(await cachedTmdbAnimeMatch(freshClient(), entry)).toEqual({
    tmdbId: 209867,
    isFilm: false,
  });
  expect(requestedUrls[0]).toContain('query=Frieren&');

  routes = [
    [
      '/search/multi',
      { results: [{ media_type: 'movie', id: 5, title: 'Frieren', release_date: '2023-01-01' }] },
    ],
  ];
  expect(await cachedTmdbAnimeMatch(freshClient(), { ...entry, isFilm: true })).toEqual({
    tmdbId: 5,
    isFilm: true,
  });
  routes = [['/search/multi', { results: [] }]];
  expect(await cachedTmdbAnimeMatch(freshClient(), entry)).toBeNull();
});

test('cachedAiredPlacement places an unmapped special in its prequel show by air date', async () => {
  const season = (days: string[]) => ({
    origin_country: ['JP'],
    seasons: [{ season_number: 5, episode_count: 16 }],
    'season/5': {
      episodes: days.map((air_date, index) => ({ episode_number: 14 + index, air_date })),
    },
  });
  const serve = (days: string[]) => {
    routes = [
      [
        'graphql.anilist.co',
        {
          data: {
            Media: {
              episodes: 2,
              airingSchedule: {
                edges: [
                  { node: { episode: 1, airingAt: 1798718400 } },
                  { node: { episode: 2, airingAt: 1798720200 } },
                ],
              },
              relations: {
                edges: [
                  {
                    relationType: 'PREQUEL',
                    node: { id: 173533, type: 'ANIME', format: 'ONA', episodes: 14 },
                  },
                ],
              },
            },
          },
        },
      ],
      ['anilist_id=173533', { mappings: { anilist_id: 173533, thetvdb_id: 102261 } }],
      ['/find/102261', { tv_results: [{ id: 46195 }] }],
      ['/tv/46195', season(days)],
    ];
  };
  serve(['2024-10-19', '2026-12-31', '2026-12-31']);
  expect(await cachedAiredPlacement(freshClient(), 195448)).toBeNull();
  withTmdbToken();
  expect(await cachedAiredPlacement(freshClient(), 195448)).toEqual({
    tvdb: 102261,
    tmdb: 46195,
    episodes: new Map([
      [1, { season: 5, number: 15 }],
      [2, { season: 5, number: 16 }],
    ]),
  });
  routes.unshift([
    'anilist_id=195448',
    { mappings: { anilist_id: 195448 }, episodes: { 1: { seasonNumber: 1, episodeNumber: 1 } } },
  ]);
  expect(await cachedAiredPlacement(freshClient(), 195448)).toBeNull();
  for (const broken of ['anilist_id=195448', 'anilist_id=173533', '/find/102261', '/tv/46195']) {
    serve(['2024-10-19', '2026-12-31', '2026-12-31']);
    routes.unshift([broken, {}, 503]);
    expect(await cachedAiredPlacement(freshClient(), 195448)).toBeNull();
  }
  serve(['2024-10-19', '2026-12-31', '2026-12-31']);
  routes.unshift(['anilist_id=195448', { mappings: { anilist_id: 195448, thetvdb_id: 77 } }]);
  expect(await cachedAiredPlacement(freshClient(), 195448)).toBeNull();
  const nextSpecial = {
    episodes: 1,
    airingSchedule: { edges: [{ node: { episode: 1, airingAt: 1814443200 } }] },
    relations: {
      edges: [{ relationType: 'PREQUEL', node: { id: 195448, type: 'ANIME', format: 'SPECIAL' } }],
    },
  };
  serve(['2026-12-31', '2026-12-31', '2027-07-01']);
  routes.unshift(['"id":221861', { data: { Media: nextSpecial } }]);
  expect((await cachedAiredPlacement(freshClient(), 221861))?.episodes).toEqual(
    new Map([[1, { season: 5, number: 16 }]]),
  );
  routes.unshift(['anilist_id=195448', {}, 503]);
  expect(await cachedAiredPlacement(freshClient(), 221861)).toBeNull();
  for (const days of [
    ['2024-10-19', '2026-12-31'],
    ['2026-12-31', '2026-12-31', '2026-12-31'],
    ['2024-10-19', '2027-01-07', '2027-01-14'],
  ]) {
    serve(days);
    expect(await cachedAiredPlacement(freshClient(), 195448)).toBeNull();
  }
});

test('cachedTmdbMovieIdByTitle drops the year filter only after a miss and re-resolves once a token is saved', async () => {
  const tokenless = freshClient();
  expect(await cachedTmdbMovieIdByTitle(tokenless, { title: 'Heat', year: 1995 })).toBeNull();
  withTmdbToken();
  routes = [['api.themoviedb.org/3/search/movie', heatTmdbSearch]];
  expect(await cachedTmdbMovieIdByTitle(tokenless, { title: 'Heat', year: 1995 })).toBe(949);

  requestedUrls.length = 0;
  routes = [
    ['primary_release_year=2025', { results: [] }],
    ['/search/movie', { results: [{ id: 7, title: 'Labyrinth', release_date: '2024-12-30' }] }],
  ];
  expect(await cachedTmdbMovieIdByTitle(freshClient(), { title: 'Labyrinth', year: 2025 })).toBe(7);
  expect(requestedUrls).toHaveLength(2);
  expect(requestedUrls[1]).not.toContain('primary_release_year');

  requestedUrls.length = 0;
  routes = [
    ['/search/movie', { results: [{ id: 7, title: 'Labyrinth', release_date: '2025-02-01' }] }],
  ];
  expect(await cachedTmdbMovieIdByTitle(freshClient(), { title: 'Labyrinth', year: 2025 })).toBe(7);
  expect(requestedUrls).toHaveLength(1);
  routes = [['/search/movie', { results: [] }]];
  expect(
    await cachedTmdbMovieIdByTitle(freshClient(), { title: 'Labyrinth', year: undefined }),
  ).toBeNull();
  expect(requestedUrls).toHaveLength(2);
});

function enabledFor(item: NormalizedMediaItem | undefined) {
  const client = freshClient();
  function Read() {
    useMovieCatalogueQuery(item);
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Read)));
  const query = client.getQueryCache().getAll().at(-1)!;
  const observer = new QueryObserver(client, { ...query.options, queryKey: query.queryKey });
  const enabled = observer.getCurrentResult().isEnabled;
  client.clear();
  return enabled;
}
test('useMovieCatalogueQuery searches only for a titled movie with no catalogue id', () => {
  const film = media({ type: 'MOVIE', title: 'Heat', year: 1995 });
  expect(enabledFor(film)).toBe(true);
  expect(enabledFor(undefined)).toBe(false);
  expect(enabledFor({ ...film, type: 'TV' })).toBe(false);
  expect(enabledFor({ ...film, title: '' })).toBe(false);
  expect(enabledFor({ ...film, externalIds: { letterboxd: 'heat' } })).toBe(false);
  expect(enabledFor({ ...film, externalIds: { trakt: 1 } })).toBe(false);
  expect(enabledFor({ ...film, externalIds: { tmdb: 949 } })).toBe(false);
});

describe('mappingQueryKeys', () => {
  test('an unknown year shares one entry', () => {
    expect(mappingQueryKeys.traktSearch('Heat', undefined, 'none')).toEqual([
      'mapping',
      'trakt-search',
      'Heat',
      'any',
      'none',
    ]);
    expect(mappingQueryKeys.tmdbMovieSearch('Heat', undefined, 'tmdb')).toEqual([
      'mapping',
      'tmdb-movie-search',
      'Heat',
      'any',
      'tmdb',
    ]);
    expect(mappingQueryKeys.anilistFilmSearch('ChaO', undefined)).toEqual([
      'mapping',
      'anilist-film-search',
      'ChaO',
      'any',
    ]);
    expect(mappingQueryKeys.anilistTitleSearch('TV', 'Frieren', undefined)).toEqual([
      'mapping',
      'anilist-title-search',
      'TV',
      'Frieren',
      'any',
    ]);
  });
});

test('useSimklCombinedProgressQuery reads one watched Simkl episode as every AniList part', () => {
  const entryOf = (currentProgress: number, totalEpisodes: number): SimklLibraryEntry => ({
    item: {
      id: 'simkl-70',
      title: 'Two Parts',
      type: 'ANIME',
      coverImage: '',
      currentProgress,
      totalEpisodes,
      progressUnit: 'episode',
      lastUpdated: '',
      externalIds: { simkl: 70, anilist: 8001 },
    },
    status: 'watching',
    watchedKeys: new Set(),
    watchedEpisodes: [],
  });
  const client = freshClient();
  const release: Alignment = [
    {
      anilist: [1, 2],
      simkl: { episodes: [1], evidence: 'combined release' },
      canonical: { unknown: 'no-rows' },
    },
  ];
  client.setQueryData(mappingQueryKeys.alignment(8001, 2, 70), release);
  const read = (entry: SimklLibraryEntry, anilistTotal: number) => {
    const seen: (number | null)[] = [];
    function Read() {
      seen.push(useSimklCombinedProgressQuery({ entry, anilistId: 8001, anilistTotal }).data);
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Read)));
    return seen.at(-1);
  };
  expect(read(entryOf(1, 1), 2)).toBe(2);
  expect(read(entryOf(0, 1), 2)).toBeNull();
  expect(read(entryOf(1, 1), 1)).toBeNull();
  expect(read(entryOf(1, 12), 12)).toBeNull();
  const afterSpecial: Alignment = [
    { anilist: [1], simkl: { unknown: 'unverified' }, canonical: { unknown: 'not-yet' } },
    {
      anilist: [2],
      simkl: { episodes: [1], evidence: 'ani.zip' },
      canonical: { episodes: [{ season: 1, number: 1 }], evidence: 'ani.zip' },
    },
  ];
  client.setQueryData(mappingQueryKeys.alignment(8001, 2, 70), afterSpecial);
  expect(read(entryOf(1, 1), 2)).toBeNull();
  client.clear();
});
