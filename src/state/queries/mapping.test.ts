import {
  isCancelledError,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { afterAll, beforeEach, describe, expect, jest, mock, setSystemTime, test } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

import type { NormalizedMediaItem } from '@/types/media';

/**
 * `mapping.ts`'s Trakt-riding lookups (`cachedTraktLookup`, `movieSearchQuery`
 * behind `cachedTraktTextSearch`/`useMovieCatalogueQuery`, and the
 * `cachedSeasonLayout` Trakt fallback) migrate off an unconditional
 * `traktDeps()` call to a credentials gate — Trakt when
 * `getClientIdForProvider('trakt')` resolves, Simkl/TMDB otherwise (plan 0034
 * KTD-8). This suite pins that gate at the HTTP boundary (real trakt/simkl/tmdb
 * `reads.ts` functions, fake `fetch`) rather than replacing the read modules
 * with `mock.module` — `lib/providers/{trakt,simkl,tmdb}/reads.test.ts` import
 * those same modules by a relative path, and bun's module-mock registry
 * doesn't reconcile an alias-registered mock with a relative-imported
 * consumer, so swapping the whole module out here would leak into (and
 * silently break) those suites whenever both run in the same `bun test`
 * process. Faking `fetch` instead is the pattern every provider's own
 * `reads.test.ts` (under `lib/providers`) and `lib/providers/media-details
 * .test.ts` already use, and never touches the module registry at all.
 *
 * This file *does* still import the real `./mapping` (relative) while other
 * suites (`enrich.test.ts`, `use-log-media.test.ts`, …) fake the whole
 * module via `mock.module('@/state/queries/mapping', …)` — that combination
 * needs `bun test --isolate` to pass as a full suite.
 */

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
mock.module('@/lib/http/client', () => ({
  httpFetch: async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    requestedUrls.push(url);
    onFetch?.();
    if (pendingResponse != null) {
      pendingResponse.started();
      return pendingResponse.promise;
    }
    const hit = routes.find(([match]) => url.includes(match));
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
// `./simkl` (state/queries/simkl.ts) reaches expo-crypto via its auth
// re-export — mirror the surface it consumes rather than load the whole expo
// package under bun (the `state/queries/simkl.test.ts` pattern).
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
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
  cachedAniListIdByTitle,
  cachedAniZipEpisodeMap,
  cachedAniZipIds,
  cachedSimklAnimeIds,
  cachedSeasonLayout,
  cachedTmdbAnimeMatch,
  cachedTmdbMovieIdByTitle,
  cachedTmdbTvIdByTvdb,
  cachedTraktLookup,
  cachedTraktTextSearch,
  simklLookupParamsFor,
  useSimklLookupQuery,
  useAniListIdByTmdbQuery,
  useMovieCatalogueQuery,
  mappingQueryKeys,
  useTraktIdentityQuery,
} = await import('./mapping');
const { setProviderClientId, clearProviderClientId, clearProviderSession, setProviderSession } =
  await import('@/state/session/tokens');
const { clearTmdbToken } = await import('@/state/session/tmdb-token');

beforeEach(() => {
  store.clear();
  routes = [];
  pendingResponse = undefined;
  onFetch = undefined;
  requestedUrls.length = 0;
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

describe('cachedTraktLookup (plan 0034 KTD-8)', () => {
  test('with Trakt credentials, resolves via Trakt and never touches Simkl', async () => {
    setProviderClientId('trakt', 'trakt-cid');
    routes = [
      [
        'api.trakt.tv/search/tmdb/949',
        [{ type: 'movie', movie: { title: 'Heat', ids: { trakt: 1 } } }],
      ],
    ];

    const result = await cachedTraktLookup(freshClient(), {
      source: 'tmdb',
      id: 949,
      kind: 'movie',
    });

    expect(result?.id).toBe('trakt-1');
    expect(calledHost('api.trakt.tv')).toBe(true);
    expect(calledHost('api.simkl.com')).toBe(false);
  });

  test('without Trakt credentials, detail identity and public lookup share one Simkl request', async () => {
    routes = [['api.simkl.com/search/id', [{ type: 'movie', title: 'Heat', ids: { simkl: 5 } }]]];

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

  test('a shared Simkl failure remains an error for the public lookup and a miss for identity enrichment', async () => {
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
      response.resolve(Response.json([{ type: 'movie', title: 'Heat', ids: { simkl: 5 } }]));
      expect((await lookup)?.id).toBe('simkl-5');
      expect(identityObserver.getCurrentResult().data).toMatchObject({ id: 'simkl-5' });
      expect(requestedUrls).toHaveLength(1);
    } finally {
      unsubscribePublic();
      unsubscribeIdentity();
      client.clear();
    }
  });

  test('without Trakt credentials or a usable Simkl session, asks nothing', async () => {
    clearProviderSession('simkl');
    const client = freshClient();
    expect(await cachedTraktLookup(client, { source: 'tmdb', id: 949, kind: 'movie' })).toBeNull();
    expect(client.getQueryCache().getAll().map((query) => query.state.status)).toEqual(['success']);
    expect(requestedUrls).toEqual([]);
  });

  test('a Simkl miss (empty array) resolves to null, not an error', async () => {
    routes = [['api.simkl.com/search/id', []]];

    const result = await cachedTraktLookup(freshClient(), {
      source: 'imdb',
      id: 'tt0113277',
      kind: 'movie',
    });

    expect(result).toBeNull();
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

  test('a Trakt 503 resolves null without caching, so the next lookup re-fetches', async () => {
    setProviderClientId('trakt', 'trakt-cid');
    const client = freshClient();
    const params = { source: 'tmdb', id: 949, kind: 'movie' } as const;
    routes = [['api.trakt.tv/search/tmdb/949', {}, 503]];

    expect(await cachedTraktLookup(client, params)).toBeNull();

    routes = [
      [
        'api.trakt.tv/search/tmdb/949',
        [{ type: 'movie', movie: { title: 'Heat', ids: { trakt: 1 } } }],
      ],
    ];
    const result = await cachedTraktLookup(client, params);

    expect(result?.id).toBe('trakt-1');
    expect(
      requestedUrls.filter((url) => url.includes('api.trakt.tv/search/tmdb/949')),
    ).toHaveLength(2);
    client.clear();
  });
});

describe('cachedTraktTextSearch / movieSearchQuery (plan 0034 KTD-8)', () => {
  test('with Trakt credentials, searches Trakt and never touches TMDB', async () => {
    setProviderClientId('trakt', 'trakt-cid');
    routes = [
      [
        'api.trakt.tv/search/movie,show',
        [{ type: 'movie', movie: { title: 'Heat', year: 1995, ids: { trakt: 1 } } }],
      ],
    ];

    const result = await cachedTraktTextSearch(freshClient(), 'Heat', 1995);

    expect(result?.id).toBe('trakt-1');
    expect(calledHost('api.trakt.tv')).toBe(true);
    expect(calledHost('api.themoviedb.org')).toBe(false);
  });

  test('with no Trakt credentials but a TMDB token, falls back to TMDB search', async () => {
    process.env.EXPO_PUBLIC_TMDB_TOKEN = 'tmdb-token';
    routes = [
      [
        'api.themoviedb.org/3/search/movie',
        { results: [{ id: 949, title: 'Heat', release_date: '1995-12-15' }] },
      ],
    ];

    const result = await cachedTraktTextSearch(freshClient(), 'Heat', 1995);

    expect(result?.externalIds.tmdb).toBe(949);
    expect(calledHost('api.trakt.tv')).toBe(false);
    expect(calledHost('api.themoviedb.org')).toBe(true);
  });
});

describe('cachedSeasonLayout (plan 0034 KTD-8)', () => {
  test('TMDB answers first regardless of Trakt credentials', async () => {
    setProviderClientId('trakt', 'trakt-cid');
    routes = [
      ['api.themoviedb.org/3/tv/100', { seasons: [{ season_number: 1, episode_count: 12 }] }],
    ];

    const layout = await cachedSeasonLayout(freshClient(), { tmdb: 100, trakt: 200 });

    expect(layout).toEqual([{ season: 1, episodeCount: 12 }]);
    expect(calledHost('api.themoviedb.org')).toBe(true);
    expect(calledHost('api.trakt.tv')).toBe(false);
  });

  test('a transient TMDB failure still tries Trakt, and an unanswered failure is not cached', async () => {
    process.env.EXPO_PUBLIC_TMDB_TOKEN = 'tmdb-token';
    clearTmdbToken();
    setProviderClientId('trakt', 'trakt-cid');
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

  test('resolves to null immediately when neither id is known', async () => {
    const layout = await cachedSeasonLayout(freshClient(), {});
    expect(layout).toBeNull();
    expect(requestedUrls).toHaveLength(0);
  });
});

/**
 * The via segment's whole point (code-review fix): these lookups are
 * forever-cached, so without the answering source in the key a Simkl-only
 * session's records — no trakt id — would keep being served after the user
 * completes Trakt's BYO setup, silently starving the Trakt fan-out legs.
 * One shared QueryClient across the connect boundary is the scenario.
 */
describe('connecting a provider mid-session is a cache miss, not a stale record', () => {
  test('a Simkl-shaped identity re-resolves through Trakt once credentials are saved', async () => {
    const client = freshClient();
    routes = [
      ['api.simkl.com/search/id', [{ type: 'movie', title: 'Heat', ids: { simkl: 5 } }]],
      [
        'api.trakt.tv/search/tmdb/949',
        [{ type: 'movie', movie: { title: 'Heat', ids: { trakt: 1 } } }],
      ],
    ];
    const params = { source: 'tmdb', id: 949, kind: 'movie' } as const;

    const before = await cachedTraktLookup(client, params);
    expect(before?.id).toBe('simkl-5');

    setProviderClientId('trakt', 'byo-cid');

    const after = await cachedTraktLookup(client, params);
    expect(after?.id).toBe('trakt-1');
    expect(after?.externalIds.trakt).toBe(1);
  });

  test('while the source set is unchanged, the forever-cache still serves repeats without a request', async () => {
    const client = freshClient();
    routes = [['api.simkl.com/search/id', [{ type: 'movie', title: 'Heat', ids: { simkl: 5 } }]]];
    const params = { source: 'tmdb', id: 949, kind: 'movie' } as const;

    await cachedTraktLookup(client, params);
    await cachedTraktLookup(client, params);

    expect(requestedUrls.filter((url) => url.includes('api.simkl.com'))).toHaveLength(1);
  });

  test('a null season layout re-resolves through Trakt once credentials are saved', async () => {
    const client = freshClient();
    routes = [
      ['api.themoviedb.org/3/tv/100', { seasons: [] }],
      ['api.trakt.tv/shows/200/seasons', [{ number: 1, episode_count: 10 }]],
    ];

    expect(await cachedSeasonLayout(client, { tmdb: 100, trakt: 200 })).toBeNull();

    setProviderClientId('trakt', 'byo-cid');

    expect(await cachedSeasonLayout(client, { tmdb: 100, trakt: 200 })).toEqual([
      { season: 1, episodeCount: 10 },
    ]);
  });

  test('a token-less movie-search null re-resolves through TMDB once a token is saved', async () => {
    const client = freshClient();
    routes = [
      [
        'api.themoviedb.org/3/search/movie',
        { results: [{ id: 949, title: 'Heat', release_date: '1995-12-15' }] },
      ],
    ];

    expect(await cachedTraktTextSearch(client, 'Heat', 1995)).toBeNull();
    expect(requestedUrls).toHaveLength(0);

    process.env.EXPO_PUBLIC_TMDB_TOKEN = 'tmdb-token';
    clearTmdbToken();

    const after = await cachedTraktTextSearch(client, 'Heat', 1995);
    expect(after?.externalIds.tmdb).toBe(949);
  });

  test('a token-less TMDB movie-id miss re-resolves once a token is saved', async () => {
    const client = freshClient();
    expect(await cachedTmdbMovieIdByTitle(client, { title: 'Heat', year: 1995 })).toBeNull();

    process.env.EXPO_PUBLIC_TMDB_TOKEN = 'tmdb-token';
    clearTmdbToken();
    routes = [
      [
        'api.themoviedb.org/3/search/movie',
        { results: [{ id: 949, title: 'Heat', release_date: '1995-12-15' }] },
      ],
    ];

    expect(await cachedTmdbMovieIdByTitle(client, { title: 'Heat', year: 1995 })).toBe(949);
  });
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
});

describe('cachedAniZipIds', () => {
  test('an unmapped AniList record is asked again after a day', async () => {
    const client = freshClient();
    client.setQueryData(
      mappingQueryKeys.anizip({ anilistId: 177686 }),
      { anilist: 177686 },
      {
        updatedAt: Date.now() - 25 * 60 * 60_000,
      },
    );
    routes = [
      ['anilist_id=177686', { mappings: { anilist_id: 177686, themoviedb_id: '1294972' } }],
    ];

    expect(await cachedAniZipIds(client, { anilistId: 177686 })).toMatchObject({ tmdb: 1294972 });
  });

  test('a failed refetch keeps the stale record', async () => {
    const client = freshClient();
    client.setQueryData(
      mappingQueryKeys.anizip({ anilistId: 177686 }),
      { anilist: 177686, imdb: 'tt1' },
      {
        updatedAt: Date.now() - 25 * 60 * 60_000,
      },
    );
    routes = [['anilist_id=177686', {}, 500]];

    expect(await cachedAniZipIds(client, { anilistId: 177686 })).toEqual({
      anilist: 177686,
      imdb: 'tt1',
    });
  });

  test('a mapped record is never asked again', async () => {
    const client = freshClient();
    client.setQueryData(
      mappingQueryKeys.anizip({ anilistId: 16498 }),
      { anilist: 16498, tvdb: 267440 },
      {
        updatedAt: Date.now() - 400 * 24 * 60 * 60_000,
      },
    );

    expect(await cachedAniZipIds(client, { anilistId: 16498 })).toEqual({
      anilist: 16498,
      tvdb: 267440,
    });
    expect(requestedUrls).toHaveLength(0);
  });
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

describe('simklLookupParamsFor', () => {
  test('names an item by its strongest id, and nothing when Simkl already keys it', () => {
    const ids = (externalIds: NormalizedMediaItem['externalIds'], extra = {}) =>
      simklLookupParamsFor({ type: 'TV', externalIds, ...extra });
    expect(ids({ simkl: 1, anilist: 2 })).toBeNull();
    expect(ids({ anilist: 2, mal: 3, tmdb: 4 }, { type: 'MANGA' })).toBeNull();
    expect(ids({ anilist: 2, mal: 3, tmdb: 4 })).toEqual({ anilist: 2 });
    expect(ids({ mal: 3, tmdb: 4 })).toEqual({ mal: 3 });
    expect(ids({ tmdb: 4 })).toEqual({ tmdb: 4, type: 'show' });
    expect(ids({ tmdb: 4 }, { type: 'MOVIE' })).toEqual({ tmdb: 4, type: 'movie' });
    expect(ids({ tmdb: 4 }, { type: 'ANIME', isFilm: true })).toEqual({ tmdb: 4, type: 'movie' });
    expect(ids({})).toBeNull();
  });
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

describe('cachedAniListIdByTitle', () => {
  const animated = media({ year: 2023, genres: ['Animation'], externalIds: { tmdb: 209867 } });

  test('asks AniList only for a dated, titled, animated TMDB title', async () => {
    const client = freshClient();
    expect(await cachedAniListIdByTitle(client, { ...animated, year: undefined })).toBeNull();
    expect(await cachedAniListIdByTitle(client, { ...animated, title: '' })).toBeNull();
    expect(await cachedAniListIdByTitle(client, { ...animated, genres: ['Drama'] })).toBeNull();
    expect(await cachedAniListIdByTitle(client, { ...animated, genres: undefined })).toBeNull();
    expect(await cachedAniListIdByTitle(client, { ...animated, type: 'ANIME' })).toBeNull();
    expect(requestedUrls).toHaveLength(0);
  });

  test('resolves the one AniList series that matches, and caches the answer', async () => {
    const client = freshClient();
    routes = [
      [
        'graphql.anilist.co',
        {
          data: {
            Page: {
              media: [
                { id: 154587, type: 'ANIME', format: 'TV', seasonYear: 2023, title: { romaji: 'Frieren' } },
              ],
            },
          },
        },
      ],
    ];
    expect(await cachedAniListIdByTitle(client, { ...animated, genres: ['anime'] })).toBe(154587);
    expect(await cachedAniListIdByTitle(client, { ...animated, type: 'MOVIE', genres: ['Animation'] })).toBeNull();
    expect(await cachedAniListIdByTitle(client, animated)).toBe(154587);
    expect(requestedUrls).toHaveLength(2);
  });
});

describe('cachedAniZipEpisodeMap', () => {
  test('maps entry episodes to canonical ones, and a failure resolves null', async () => {
    routes = [
      [
        'anilist_id=1',
        { episodes: { '1': { seasonNumber: 2, episodeNumber: 13 } } },
      ],
    ];
    const map = await cachedAniZipEpisodeMap(freshClient(), 1);
    expect(map).toEqual(new Map([[1, { season: 2, number: 13 }]]));
    routes = [['anilist_id=1', {}, 500]];
    expect(await cachedAniZipEpisodeMap(freshClient(), 1)).toBeNull();
  });

  test.each([
    {
      name: 'a confirmed offset',
      days: ['2023-07-02', '2023-07-09', '2023-07-16'],
      expected: new Map([
        [2, { season: 2, number: 1, anidb: 1 }],
        [3, { season: 2, number: 2, anidb: 2 }],
      ]),
    },
    {
      name: 'an unrelated early special',
      days: ['2023-07-09', '2023-07-16'],
      expected: new Map([[1, { season: 2, number: 1 }], [2, { season: 2, number: 2 }]]),
    },
    { name: 'a missing schedule', days: [], expected: 'unverified' },
    {
      name: 'a conflicting date',
      days: ['2023-07-02', '2023-07-09', '2023-07-13'],
      expected: 'unverified',
    },
  ])('uses the shared cache for $name', async ({ days, expected }) => {
    routes = [
      ['anilist_id=146065', {
        episodes: {
          '1': { seasonNumber: 2, episodeNumber: 1, airDate: '2023-07-10' },
          '2': { seasonNumber: 2, episodeNumber: 2, airDate: '2023-07-17' },
          S1: { seasonNumber: 0, episodeNumber: 2, airDate: '2023-07-03' },
        },
      }],
      ['graphql.anilist.co', {
        data: { Media: {
          episodes: days.length || 3,
          airingSchedule: { edges: days.map((day, index) => ({
            node: { episode: index + 1, airingAt: Date.parse(day) / 1000 },
          })) },
        } },
      }],
    ];
    const client = freshClient();
    client.setQueryData(['mapping', 'anizip-episodes', 146065], new Map());
    expect(await cachedAniZipEpisodeMap(client, 146065)).toEqual(expected);
    expect(await cachedAniZipEpisodeMap(client, 146065)).toEqual(expected);
    expect(requestedUrls).toHaveLength(2);
  });

  test('does not cache unverified after a transient schedule failure', async () => {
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
  });

  test('preserves rate-limit errors for the query client retry policy', async () => {
    const { createQueryClient } = await import('./query-client');
    const client = createQueryClient();
    routes = [
      [
        'anilist_id=146065',
        {
          episodes: {
            '1': { seasonNumber: 2, episodeNumber: 1, airDate: '2023-07-10' },
            S1: { seasonNumber: 0, episodeNumber: 2, airDate: '2023-07-03' },
          },
        },
      ],
      ['graphql.anilist.co', {}, 429],
    ];
    // Keep the rate-limit cooldown in the past when the test restores the clock.
    setSystemTime(new Date('2000-01-01'));
    try {
      expect(await cachedAniZipEpisodeMap(client, 146065)).toBe('unverified');
      expect(requestedUrls).toHaveLength(2);
    } finally {
      client.clear();
      setSystemTime();
    }
  });
});

describe('cachedTmdbTvIdByTvdb', () => {
  test('finds the TMDB show behind a TVDB id', async () => {
    withTmdbToken();
    routes = [['/find/267440?external_source=tvdb_id', { tv_results: [{ id: 1429 }] }]];
    expect(await cachedTmdbTvIdByTvdb(freshClient(), 267440)).toBe(1429);
  });

  test('a TMDB outage resolves null and asks again next time', async () => {
    withTmdbToken();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    routes = [['/find/267440', {}, 503]];
    expect(await cachedTmdbTvIdByTvdb(client, 267440)).toBeNull();
    routes = [['/find/267440', { tv_results: [{ id: 1429 }] }]];
    expect(await cachedTmdbTvIdByTvdb(client, 267440)).toBe(1429);
  });
});

describe('cachedTmdbAnimeMatch', () => {
  const entry = media({
    type: 'ANIME',
    title: 'Sousou no Frieren',
    titles: { english: 'Frieren (2023)' },
    year: 2023,
    externalIds: { anilist: 154587 },
  });

  test('needs an AniList id and a TMDB token', async () => {
    expect(await cachedTmdbAnimeMatch(freshClient(), entry)).toBeNull();
    withTmdbToken();
    expect(await cachedTmdbAnimeMatch(freshClient(), { ...entry, externalIds: {} })).toBeNull();
    expect(requestedUrls).toHaveLength(0);
  });

  test('searches by the English title without its year and reports how TMDB filed it', async () => {
    withTmdbToken();
    routes = [
      [
        '/search/multi',
        { results: [{ media_type: 'tv', id: 209867, name: 'Frieren', first_air_date: '2023-09-29' }] },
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
});

describe('cachedTmdbMovieIdByTitle', () => {
  test('a year-filtered miss retries the search without the filter', async () => {
    withTmdbToken();
    routes = [
      ['primary_release_year=2025', { results: [] }],
      [
        '/search/movie',
        { results: [{ id: 7, title: 'Labyrinth', release_date: '2024-12-30' }] },
      ],
    ];
    expect(await cachedTmdbMovieIdByTitle(freshClient(), { title: 'Labyrinth', year: 2025 })).toBe(
      7,
    );
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[1]).not.toContain('primary_release_year');
  });

  test('a filtered hit or an undated title spends one request', async () => {
    withTmdbToken();
    routes = [
      ['/search/movie', { results: [{ id: 7, title: 'Labyrinth', release_date: '2025-02-01' }] }],
    ];
    expect(await cachedTmdbMovieIdByTitle(freshClient(), { title: 'Labyrinth', year: 2025 })).toBe(
      7,
    );
    expect(requestedUrls).toHaveLength(1);
    routes = [['/search/movie', { results: [] }]];
    expect(
      await cachedTmdbMovieIdByTitle(freshClient(), { title: 'Labyrinth', year: undefined }),
    ).toBeNull();
    expect(requestedUrls).toHaveLength(2);
  });
});

describe('cachedSimklAnimeIds ids', () => {
  test('reads the ids of an anime match, and nothing for a show', async () => {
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
  });

  test('without a usable Simkl session, asks nothing', async () => {
    clearProviderSession('simkl');
    expect(await cachedSimklAnimeIds(freshClient(), { anilist: 154587 })).toBeNull();
    expect(requestedUrls.some((url) => url.includes('api.simkl.com'))).toBe(false);
  });
});

describe('useMovieCatalogueQuery', () => {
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

  test('searches only for a titled movie with no catalogue id', () => {
    const film = media({ type: 'MOVIE', title: 'Heat', year: 1995 });
    expect(enabledFor(film)).toBe(true);
    expect(enabledFor(undefined)).toBe(false);
    expect(enabledFor({ ...film, type: 'TV' })).toBe(false);
    expect(enabledFor({ ...film, title: '' })).toBe(false);
    expect(enabledFor({ ...film, externalIds: { letterboxd: 'heat' } })).toBe(false);
    expect(enabledFor({ ...film, externalIds: { trakt: 1 } })).toBe(false);
    expect(enabledFor({ ...film, externalIds: { tmdb: 949 } })).toBe(false);
  });
});
