import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { createElement, type ReactNode } from 'react';

import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { renderHook, waitFor } = await import('@testing-library/react');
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
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));
let providers: ProviderId[] = [];
mock.module('@/state/session', () => ({
  useConnectedProviders: () => providers,
  currentUsableProviders: () => providers,
}));
let urls: string[] = [];
mock.module('@/lib/http/client', () => ({
  httpFetch: (url: string) => {
    urls.push(String(url));
    // Cold paths stay pending, so every case is deterministic.
    return new Promise<Response>(() => {});
  },
}));

const { useResolvedMediaItem } = await import('./resolve-item');
const { UP_NEXT_QUERY_ROOT } = await import('./up-next-cache');
const { anilistQueryKeys, anilistRelationsQuery } = await import('./anilist');
const { simklQueryKeys } = await import('./simkl');
const { tmdbQueryKeys } = await import('./tmdb');
const { traktQueryKeys } = await import('./trakt');
const { mappingQueryKeys } = await import('./mapping');
const { letterboxdFilmQuery } = await import('./letterboxd');
const { hardcoverQueryKeys } = await import('./hardcover');
const { setProviderClientId } = await import('@/state/session/tokens');
const { clearTmdbToken, saveTmdbToken } = await import('@/state/session/tmdb-token');

const show: NormalizedMediaItem = {
  id: 'trakt-42',
  title: 'Frieren',
  type: 'TV',
  coverImage: '',
  currentProgress: 3,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { trakt: 42 },
};

// clearTmdbToken also drops the module's resolved-token cache, which store.clear() can't reach.
beforeEach(() => {
  store.clear();
  clearTmdbToken();
  providers = [];
  urls = [];
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

function seedUpNext() {
  const { client, wrapper } = setup();
  client.setQueryData([...UP_NEXT_QUERY_ROOT, 'inputs'], { progress: [{ item: show }] });
  return wrapper;
}

function detailReads(client: InstanceType<typeof QueryClient>) {
  return client
    .getQueryCache()
    .findAll({ queryKey: ['media-details'] })
    .map((query) => query.queryKey[1])
    .filter((id) => id !== 'none');
}

function item(id: string, overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return { ...show, id, title: id, externalIds: { trakt: 1 }, ...overrides };
}

test('cached rows resolve in order and by type with no request, and an unknown id is not found', () => {
  const upNext = renderHook(() => useResolvedMediaItem('trakt-42'), { wrapper: seedUpNext() });
  expect(upNext.result.current.item?.id).toBe('trakt-42');
  expect(upNext.result.current.isLoading).toBe(false);
  expect(urls).toEqual([]);

  const unknown = renderHook(() => useResolvedMediaItem('nothing-1'), { wrapper: setup().wrapper });
  expect(unknown.result.current.item).toBeUndefined();
  expect(unknown.result.current.isLoading).toBe(false);

  const feeds = setup();
  feeds.client.setQueryData(simklQueryKeys.trending('movies'), [
    item('first', { type: 'MOVIE' }),
    item('shared', { type: 'MOVIE', title: 'Movie twin' }),
  ]);
  feeds.client.setQueryData(simklQueryKeys.trending('tv'), [
    item('shared', { title: 'Show twin' }),
    item('only-show'),
  ]);
  feeds.client.getQueryCache().build(feeds.client, { queryKey: [...tmdbQueryKeys.all, 'pending'] });
  feeds.client.setQueryData([...tmdbQueryKeys.all, 'other'], {
    rows: [null, { title: 'no items' }],
  });
  feeds.client.setQueryData([...tmdbQueryKeys.all, 'person'], {
    rows: [{ items: [null, item('credit-other')] }, { items: [item('credit')] }],
  });
  feeds.client
    .getQueryCache()
    .build(feeds.client, { queryKey: [...anilistQueryKeys.seasonalAnimePagesRoot(), 'pending'] });
  feeds.client.setQueryData([...anilistQueryKeys.seasonalAnimePagesRoot(), 'winter'], {
    pages: [null, { items: [null, item('cour-other')] }, { items: [item('cour')] }],
  });
  const resolve = (id: string, type?: NormalizedMediaItem['type']) =>
    renderHook(() => useResolvedMediaItem(id, type), { wrapper: feeds.wrapper }).result.current.item
      ?.title;
  expect(resolve('shared')).toBe('Movie twin');
  expect(resolve('shared', 'TV')).toBe('Show twin');
  expect(resolve('only-show')).toBe('only-show');
  expect(resolve('missing', 'MOVIE')).toBeUndefined();
  expect(resolve('credit')).toBe('credit');
  expect(resolve('cour')).toBe('cour');
  expect(resolve('nowhere')).toBeUndefined();

  const cached = setup();
  cached.client.setQueryData([...UP_NEXT_QUERY_ROOT, 'inputs'], {
    progress: [
      { item: item('simkl-7', { externalIds: { simkl: 7 } }) },
      { item: item('hardcover-123', { type: 'BOOK' }) },
      { item: item('hardcover-books-dune', { type: 'BOOK' }) },
    ],
  });
  const simkl = renderHook(() => useResolvedMediaItem('simkl-7'), { wrapper: cached.wrapper });
  expect(simkl.result.current.isLoading).toBe(false);
  expect(
    cached.client.getQueryCache().find({ queryKey: ['mapping', 'simkl-item'] }),
  ).toBeUndefined();
  renderHook(() => useResolvedMediaItem('hardcover-123'), { wrapper: cached.wrapper });
  const slug = renderHook(() => useResolvedMediaItem('hardcover-books-dune'), {
    wrapper: cached.wrapper,
  });
  expect(slug.result.current.isLoading).toBe(false);
  expect(detailReads(cached.client)).toEqual([]);
  expect(
    cached.client.getQueryCache().findAll({ queryKey: hardcoverQueryKeys.bookSlug('dune') }),
  ).toEqual([]);

  setProviderClientId('trakt', 'byo-cid');
  const typed = renderHook(() => useResolvedMediaItem('trakt-42', 'MOVIE'), {
    wrapper: seedUpNext(),
  });
  expect(typed.result.current.item).toBeUndefined();
  // The gate drops the cached TV twin, so the typed Trakt movie lookup runs and stays pending.
  expect(typed.result.current.isLoading).toBe(true);
});

test('a cached card takes catalogue metadata but keeps the tracker’s film flag and progress', () => {
  const { client, wrapper } = setup();
  const anime: NormalizedMediaItem = {
    ...show,
    id: 'simkl-7',
    title: 'Seitokai',
    type: 'ANIME',
    externalIds: { simkl: 7, anilist: 9 },
  };
  const film = item('letterboxd-perfect-blue', {
    type: 'MOVIE',
    title: 'Perfect Blue',
    overview: 'A pop idol.',
    tmdbTvVariant: 1,
    externalIds: { letterboxd: 'perfect-blue', tmdb: 10494, trakt: 3 },
  });
  client.setQueryData(letterboxdFilmQuery('perfect-blue', false).queryKey, film);
  const cold = renderHook(() => useResolvedMediaItem('letterboxd-perfect-blue'), { wrapper });
  expect(cold.result.current.item?.title).toBe('Perfect Blue');
  expect(cold.result.current.isLoading).toBe(false);

  client.setQueryData([...UP_NEXT_QUERY_ROOT, 'inputs'], {
    progress: [
      { item: anime },
      {
        item: {
          ...film,
          title: 'Cached',
          overview: undefined,
          tmdbTvVariant: undefined,
          currentProgress: 4,
        },
      },
    ],
  });
  client.setQueryData(anilistRelationsQuery(client, { mediaId: 9, type: 'ANIME' }).queryKey, {
    item: {
      ...anime,
      id: 'anilist-9',
      title: 'Student Council',
      titles: { english: 'Student Council' },
      overview: 'A council.',
      isFilm: true,
    },
  });
  const simkl = renderHook(() => useResolvedMediaItem('simkl-7'), { wrapper });
  expect(simkl.result.current.item).toMatchObject({
    id: 'simkl-7',
    title: 'Seitokai',
    titles: { english: 'Student Council' },
    overview: 'A council.',
  });
  // The tracker's film flag routes writes, so AniList's never replaces it.
  expect(simkl.result.current.item?.isFilm).toBeUndefined();
  const cached = renderHook(() => useResolvedMediaItem('letterboxd-perfect-blue'), { wrapper });
  expect(cached.result.current.item).toMatchObject({
    currentProgress: 4,
    overview: 'A pop idol.',
    tmdbTvVariant: 1,
  });
});

test('a cold link reads its own provider record: Simkl, Trakt, Hardcover, TMDB, IMDb or Serializd', async () => {
  const simkl = setup();
  const anime = item('simkl-7', { type: 'ANIME', externalIds: { simkl: 7, mal: 1, anilist: 9 } });
  simkl.client.setQueryData(mappingQueryKeys.simklItem(7), anime);
  const simklLink = renderHook(() => useResolvedMediaItem('simkl-7'), { wrapper: simkl.wrapper });
  expect(simklLink.result.current.item?.externalIds).toEqual({ simkl: 7, mal: 1, anilist: 9 });
  expect(simklLink.result.current.isLoading).toBe(false);
  expect(
    simkl.client.getQueryCache().find({ queryKey: ['mapping', 'simkl-lookup'] }),
  ).toBeUndefined();

  const hardcover = setup();
  const byId = renderHook(() => useResolvedMediaItem('hardcover-123'), {
    wrapper: hardcover.wrapper,
  });
  expect(byId.result.current.isLoading).toBe(true);
  expect(detailReads(hardcover.client)).toEqual(['hardcover-123']);
  const bySlug = renderHook(() => useResolvedMediaItem('hardcover-books-dune'), {
    wrapper: hardcover.wrapper,
  });
  expect(bySlug.result.current.isLoading).toBe(true);
  expect(
    hardcover.client.getQueryCache().find({ queryKey: hardcoverQueryKeys.bookSlug('dune') }),
  ).toBeDefined();
  hardcover.client.setQueryData(hardcoverQueryKeys.bookSlug('dune'), 456);
  bySlug.rerender();
  expect(detailReads(hardcover.client)).toEqual(['hardcover-123', 'hardcover-456']);

  setProviderClientId('trakt', 'byo-cid');
  const trakt = setup();
  trakt.client.setQueryData(traktQueryKeys.item('MOVIE', 5), item('trakt-5', { type: 'MOVIE' }));
  const traktLink = renderHook(() => useResolvedMediaItem('trakt-5', 'MOVIE'), {
    wrapper: trakt.wrapper,
  });
  expect(traktLink.result.current.item?.id).toBe('trakt-5');
  expect(traktLink.result.current.isLoading).toBe(false);

  // Without a token the details read has no TMDB leg and settles as not found.
  saveTmdbToken('tmdb-token');
  urls = [];
  const tmdb = setup();
  tmdb.client.setQueryData(mappingQueryKeys.tmdbImdbFind('tt123', 'tmdb'), {
    kind: 'movie',
    tmdbId: 603,
  });
  const tmdbLink = renderHook(() => useResolvedMediaItem('tmdb-movie-603'), {
    wrapper: tmdb.wrapper,
  });
  renderHook(() => useResolvedMediaItem('imdb-tt123'), { wrapper: tmdb.wrapper });
  renderHook(() => useResolvedMediaItem('serializd-77'), { wrapper: tmdb.wrapper });
  await waitFor(() => {
    expect(urls.some((url) => url.includes('themoviedb.org/3/movie/603'))).toBe(true);
    expect(urls.some((url) => url.includes('themoviedb.org/3/tv/77'))).toBe(true);
  });
  expect(tmdbLink.result.current.item).toBeUndefined();
  expect(tmdbLink.result.current.isLoading).toBe(true);
  expect(urls.some((url) => url.includes('api.simkl.com'))).toBe(false);
});
