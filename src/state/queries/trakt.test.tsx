import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import type { ReactNode } from 'react';

import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import type { ProviderSession } from '@/types/session';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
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
  httpFetch: () => Promise.reject(new Error('No network')),
}));
let providers: ProviderId[] = [];
mock.module('@/state/session', () => ({ useConnectedProviders: () => providers }));

const calls: { fn: string; params?: unknown }[] = [];
const interrupted: string[] = [];
let hang = false;
function reply<T>(fn: string, value: T) {
  return hang
    ? Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted.push(fn))))
    : Effect.succeed(value);
}
let watchedMovies: NormalizedMediaItem[] = [];
let watchedShows: NormalizedMediaItem[] = [];
const reads = await import('@/lib/providers/trakt/reads');
mock.module('@/lib/providers/trakt/reads', () => ({
  ...reads,
  lookupByExternalId: (_deps: unknown, params: unknown) => {
    calls.push({ fn: 'lookup', params });
    return reply('lookup', null);
  },
  getMediaImages: (_deps: unknown, params: unknown) => {
    calls.push({ fn: 'images', params });
    return reply('images', { coverImage: 'poster.jpg', backdropImage: 'fanart.jpg' });
  },
  getShowWatchedProgress: (_deps: unknown, params: unknown) => {
    calls.push({ fn: 'progress', params });
    return reply('progress', { seasons: [] });
  },
  getViewer: () => {
    calls.push({ fn: 'viewer' });
    return reply('viewer', { username: 'viewer', slug: 'viewer' });
  },
  getWatchedMovies: () => {
    calls.push({ fn: 'movies' });
    return reply('movies', watchedMovies);
  },
  getWatchedShows: () => {
    calls.push({ fn: 'shows' });
    return reply('shows', watchedShows);
  },
  searchMedia: (_deps: unknown, params: unknown) => {
    calls.push({ fn: 'search', params });
    return reply('search', []);
  },
}));
let exchanged: { deps: { tokens: { set: (s: ProviderSession) => void } }; params: unknown } | null =
  null;
mock.module('@/lib/providers/trakt/auth', () => ({
  exchangeCodeForSession: (
    deps: { tokens: { set: (s: ProviderSession) => void } },
    params: unknown,
  ) => {
    exchanged = { deps, params };
    const session = { accessToken: 'new', refreshToken: 'r' } as ProviderSession;
    deps.tokens.set(session);
    return Effect.succeed(session);
  },
}));

const { act, renderHook, waitFor } = await import('@testing-library/react');
const trakt = await import('./trakt');
const tokens = await import('@/state/session/tokens');
const { SEARCH_QUERY_ROOTS } = await import('./search-cache');

function movie(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'trakt-1',
    title: 'Movie',
    type: 'MOVIE',
    coverImage: '',
    currentProgress: 2,
    progressUnit: 'episode',
    lastUpdated: '2026-10-01T00:00:00Z',
    externalIds: { trakt: 1, tmdb: 11 },
    ...overrides,
  };
}

function render<T>(
  hook: () => T,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const view = renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { client, view };
}

beforeEach(() => {
  store.clear();
  calls.length = 0;
  interrupted.length = 0;
  hang = false;
  providers = [];
  watchedMovies = [];
  watchedShows = [];
  exchanged = null;
  tokens.setProviderClientId('trakt', 'client');
  tokens.setProviderClientSecret('trakt', 'secret');
});

test('query keys keep their cache prefixes', () => {
  const keys = trakt.traktQueryKeys;
  expect(keys.viewer()).toEqual(['trakt', 'viewer']);
  expect(keys.watchedShows()).toEqual(['trakt', 'watched-shows']);
  expect(keys.watchedMovies()).toEqual(['trakt', 'watched-movies']);
  expect(keys.search('dune', 5).slice(-2)).toEqual(['dune', 5]);
  expect(keys.search('dune', 5).slice(0, -2)).toEqual(keys.searchRoot());
  expect(keys.searchRoot()).toEqual([...SEARCH_QUERY_ROOTS.trakt]);
  expect(keys.seasons(3)).toEqual(['trakt', 'seasons', 3]);
  expect(keys.showProgress(3)).toEqual(['trakt', 'show-progress', 3]);
  expect(keys.images('TV', 3)).toEqual(['trakt', 'images', 'TV', 3]);
  expect(keys.item('MOVIE', 3)).toEqual(['trakt', 'item', 'MOVIE', 3]);
  expect(keys.myCalendar('shows', '2026-12-04', 7)).toEqual([
    'trakt',
    'my-calendar',
    'shows',
    '2026-12-04',
    7,
  ]);
  expect(keys.watchlist('movies', 'added', 'desc')).toEqual([
    'trakt',
    'watchlist',
    'movies',
    'added',
    'desc',
  ]);
});

test('traktDeps reads and writes the Trakt session, and an exchange connects the new one', async () => {
  const deps = trakt.traktDeps();
  expect(deps.clientId).toBe('client');
  expect(deps.clientSecret).toBe('secret');
  expect(deps.tokens.get()).toBeNull();
  deps.tokens.set({ accessToken: 'a' } as ProviderSession);
  expect(tokens.getProviderSession('trakt')?.accessToken).toBe('a');
  deps.tokens.clear();
  expect(tokens.getProviderSession('trakt')).toBeNull();

  tokens.setProviderSession('trakt', { accessToken: 'old' } as ProviderSession);
  store.set('connectedAt.trakt', '1');
  const session = await trakt.exchangeTraktCode({ code: 'c', redirectUri: 'shinobu://trakt' });
  expect(session.accessToken).toBe('new');
  expect(exchanged?.params).toEqual({ code: 'c', redirectUri: 'shinobu://trakt' });
  expect(tokens.getProviderSession('trakt')?.accessToken).toBe('new');
  expect(store.get('connectedAt.trakt')).not.toBe('1');
});

test('item, show progress and viewer reads wait for their inputs, then read once', async () => {
  render(() => trakt.useTraktItemQuery(null, 'MOVIE'));
  render(() => trakt.useTraktItemQuery(7, 'ANIME'));
  render(() => trakt.useTraktItemQuery(7));
  render(() => trakt.useTraktShowProgressQuery({ traktId: 5, enabled: false }));
  const unknown = render(() => trakt.useTraktShowProgressQuery({ traktId: undefined }));
  render(() => trakt.useWatchedShowsQuery({ enabled: false }));
  render(() => trakt.useWatchedMoviesQuery({ enabled: false }));
  render(() => trakt.useTraktViewerQuery({ enabled: false }));
  tokens.clearProviderClientId('trakt');
  render(() => trakt.useTraktItemQuery(7, 'MOVIE'));
  expect(calls).toEqual([]);
  expect(
    unknown.client.getQueryCache().find({ queryKey: trakt.traktQueryKeys.showProgress(-1) }),
  ).toBeDefined();
  tokens.setProviderClientId('trakt', 'client');

  const show = render(() => trakt.useTraktItemQuery(7, 'TV'));
  await waitFor(() => expect(show.view.result.current.isSuccess).toBe(true));
  expect(calls).toEqual([{ fn: 'lookup', params: { source: 'trakt', id: 7, kind: 'show' } }]);
  calls.length = 0;
  const film = render(() => trakt.useTraktItemQuery(8, 'MOVIE'));
  await waitFor(() => expect(film.view.result.current.isSuccess).toBe(true));
  expect(calls).toEqual([{ fn: 'lookup', params: { source: 'trakt', id: 8, kind: 'movie' } }]);

  calls.length = 0;
  const progress = render(() => trakt.useTraktShowProgressQuery({ traktId: 5 }));
  await waitFor(() => expect(progress.view.result.current.isSuccess).toBe(true));
  expect(progress.client.getQueryData(trakt.traktQueryKeys.showProgress(5))).toEqual({
    seasons: [],
  });
  expect(calls).toEqual([{ fn: 'progress', params: { traktId: 5 } }]);

  const viewer = render(() => trakt.useTraktViewerQuery());
  await waitFor(() => expect(viewer.view.result.current.data?.username).toBe('viewer'));
  const query = viewer.client.getQueryCache().find({ queryKey: trakt.traktQueryKeys.viewer() });
  expect(query?.isStale()).toBe(false);
  expect(query?.gcTime).toBe(Number.POSITIVE_INFINITY);
});

test('useTraktMediaImages keeps existing art and recovers missing art only by Trakt id', async () => {
  const own = render(() =>
    trakt.useTraktMediaImages(movie({ coverImage: 'own.jpg', backdropImage: 'back.jpg' })),
  );
  expect(own.view.result.current).toEqual({
    coverImage: 'own.jpg',
    backdropImage: 'back.jpg',
    loading: false,
  });
  const bare = render(() => trakt.useTraktMediaImages(movie({ coverImage: 'own.jpg' })));
  expect(bare.view.result.current).toEqual({ coverImage: 'own.jpg', loading: false });
  const none = render(() => trakt.useTraktMediaImages(undefined));
  expect(none.view.result.current).toEqual({ coverImage: '', loading: false });
  const untracked = render(() => trakt.useTraktMediaImages(movie({ externalIds: { tmdb: 1 } })));
  expect(untracked.view.result.current).toEqual({ coverImage: '', loading: false });
  for (const { client } of [bare, none, untracked])
    expect(
      client.getQueryCache().find({ queryKey: trakt.traktQueryKeys.images('MOVIE', -1) }),
    ).toBeDefined();
  expect(calls).toEqual([]);

  const { view, client } = render(() =>
    trakt.useTraktMediaImages(movie({ type: 'TV', externalIds: { trakt: 4 } })),
  );
  expect(view.result.current).toEqual({ coverImage: '', loading: true });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current).toEqual({
    coverImage: 'poster.jpg',
    backdropImage: 'fanart.jpg',
    loading: false,
  });
  expect(calls).toEqual([{ fn: 'images', params: { type: 'TV', traktId: 4 } }]);
  expect(client.getQueryState(trakt.traktQueryKeys.images('TV', 4))?.isInvalidated).toBe(false);
});

test('useTraktWatchedInfo matches watched movies or shows by id, and is null otherwise', async () => {
  const disconnectedClient = new QueryClient();
  disconnectedClient.setQueryData(trakt.traktQueryKeys.watchedMovies(), [movie()]);
  expect(
    render(() => trakt.useTraktWatchedInfo(movie()), disconnectedClient).view.result.current,
  ).toBeNull();
  expect(calls).toEqual([]);

  providers = ['trakt'];
  watchedMovies = [
    movie({ externalIds: { trakt: 1, tmdb: 11 }, currentProgress: 3 }),
    movie({ externalIds: {}, currentProgress: 4 }),
    movie({ externalIds: { trakt: 5, tmdb: 55 }, currentProgress: 0 }),
  ];
  const byTrakt = render(() => trakt.useTraktWatchedInfo(movie({ externalIds: { trakt: 1 } })));
  await waitFor(() =>
    expect(byTrakt.view.result.current).toEqual({
      plays: 3,
      lastWatchedAt: '2026-10-01T00:00:00Z',
    }),
  );
  const byTmdb = render(() =>
    trakt.useTraktWatchedInfo(movie({ type: 'ANIME', isFilm: true, externalIds: { tmdb: 11 } })),
  );
  await waitFor(() => expect(byTmdb.view.result.current?.plays).toBe(3));
  const unmatched = [
    movie({ externalIds: { trakt: 5, tmdb: 55 } }),
    movie({ externalIds: {} }),
    movie({ externalIds: { trakt: 9, tmdb: 99 } }),
    movie({ externalIds: { trakt: 9 } }),
    movie({ externalIds: { tmdb: 99 } }),
  ].map((item) => render(() => trakt.useTraktWatchedInfo(item)));
  await waitFor(() => expect(calls.length).toBe(7));
  expect(unmatched.map(({ view }) => view.result.current)).toEqual(unmatched.map(() => null));
  expect(calls.every((call) => call.fn === 'movies')).toBe(true);

  calls.length = 0;
  watchedShows = [movie({ type: 'TV', externalIds: { trakt: 2 }, currentProgress: 9 })];
  const tv = render(() =>
    trakt.useTraktWatchedInfo(movie({ type: 'TV', isFilm: true, externalIds: { trakt: 2 } })),
  );
  await waitFor(() => expect(tv.view.result.current?.plays).toBe(9));
  expect(calls.map((call) => call.fn)).toEqual(['shows']);
  calls.length = 0;
  const client = new QueryClient();
  client.setQueryData(trakt.traktQueryKeys.watchedShows(), watchedShows);
  const anime = render(
    () => trakt.useTraktWatchedInfo(movie({ type: 'ANIME', externalIds: { trakt: 2 } })),
    client,
  );
  expect(anime.view.result.current).toBeNull();
  expect(calls).toEqual([]);
});

test('every read passes its abort signal on to the request', async () => {
  hang = true;
  providers = ['trakt'];
  const client = new QueryClient();
  render(() => {
    trakt.useTraktItemQuery(1, 'MOVIE');
    trakt.useTraktMediaImages(movie());
    trakt.useTraktShowProgressQuery({ traktId: 1 });
    trakt.useTraktViewerQuery();
    trakt.useWatchedShowsQuery();
    trakt.useWatchedMoviesQuery();
    trakt.useTraktSearchQuery({ query: 'dune' });
  }, client);
  await waitFor(() => expect(calls.length).toBe(7));
  await act(() => client.cancelQueries());
  await waitFor(() =>
    expect(interrupted.toSorted()).toEqual([
      'images',
      'lookup',
      'movies',
      'progress',
      'search',
      'shows',
      'viewer',
    ]),
  );
});

test('useTraktSearchQuery trims, skips short queries and keeps results while the next loads', async () => {
  render(() => trakt.useTraktSearchQuery({ query: ' a ' }));
  render(() => trakt.useTraktSearchQuery({ query: 'dune', enabled: false }));
  expect(calls).toEqual([]);
  const { view, client } = render(() => trakt.useTraktSearchQuery({ query: ' du ' }));
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  expect(calls).toEqual([{ fn: 'search', params: { query: 'du', limit: 20 } }]);
  expect(client.getQueryData(trakt.traktQueryKeys.search('du', 20))).toEqual([]);
  expect(
    client
      .getQueryCache()
      .find({ queryKey: trakt.traktQueryKeys.search('du', 20) })
      ?.isStale(),
  ).toBe(false);

  const next = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  next.setQueryData(trakt.traktQueryKeys.search('dune', 5), [movie()]);
  const typing = renderHook(
    ({ query }: { query: string }) => trakt.useTraktSearchQuery({ query, limit: 5 }),
    {
      initialProps: { query: 'dune' },
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={next}>{children}</QueryClientProvider>
      ),
    },
  );
  typing.rerender({ query: 'dunes' });
  expect(typing.result.current.data).toEqual([movie()]);
  await waitFor(() => expect(typing.result.current.data).toEqual([]));
  expect(calls).toContainEqual({ fn: 'search', params: { query: 'dunes', limit: 5 } });
});
