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

test('a card cached by Up Next resolves without a request', () => {
  const wrapper = seedUpNext();
  const { result } = renderHook(() => useResolvedMediaItem('trakt-42'), { wrapper });
  expect(result.current.item?.id).toBe('trakt-42');
  expect(result.current.isLoading).toBe(false);
  expect(urls).toEqual([]);
});

test('a cached Simkl anime takes its synopsis and other titles from its AniList record', () => {
  const { client, wrapper } = setup();
  const anime: NormalizedMediaItem = {
    ...show,
    id: 'simkl-7',
    title: 'Seitokai',
    type: 'ANIME',
    externalIds: { simkl: 7, anilist: 9 },
  };
  client.setQueryData([...UP_NEXT_QUERY_ROOT, 'inputs'], { progress: [{ item: anime }] });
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
  const { result } = renderHook(() => useResolvedMediaItem('simkl-7'), { wrapper });
  expect(result.current.item).toMatchObject({
    id: 'simkl-7',
    title: 'Seitokai',
    titles: { english: 'Student Council' },
    overview: 'A council.',
  });
  // The tracker's film flag routes writes, so AniList's never replaces it.
  expect(result.current.item?.isFilm).toBeUndefined();
});

test('a cached item of another type does not resolve', () => {
  setProviderClientId('trakt', 'byo-cid');
  const wrapper = seedUpNext();
  const { result } = renderHook(() => useResolvedMediaItem('trakt-42', 'MOVIE'), { wrapper });
  expect(result.current.item).toBeUndefined();
  // The gate drops the cached TV twin, so the typed Trakt movie lookup runs and stays pending.
  expect(result.current.isLoading).toBe(true);
});

test('an unknown id with nothing cached is not found', () => {
  const { wrapper } = setup();
  const { result } = renderHook(() => useResolvedMediaItem('nothing-1'), { wrapper });
  expect(result.current.item).toBeUndefined();
  expect(result.current.isLoading).toBe(false);
});

test('a cold TMDB link loads while its details are in flight', async () => {
  // Without a token the details read has no TMDB leg and settles as not found.
  saveTmdbToken('tmdb-token');
  const { wrapper } = setup();
  const { result } = renderHook(() => useResolvedMediaItem('tmdb-movie-603'), { wrapper });
  await waitFor(() =>
    expect(urls.some((url) => url.includes('themoviedb.org/3/movie/603'))).toBe(true),
  );
  expect(result.current.item).toBeUndefined();
  expect(result.current.isLoading).toBe(true);
});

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

test('feed rows resolve in order, filtered by the routed type', () => {
  const { client, wrapper } = setup();
  client.setQueryData(simklQueryKeys.trending('movies'), [
    item('first', { type: 'MOVIE' }),
    item('shared', { type: 'MOVIE', title: 'Movie twin' }),
  ]);
  client.setQueryData(simklQueryKeys.trending('tv'), [
    item('shared', { title: 'Show twin' }),
    item('only-show'),
  ]);
  const resolve = (id: string, type?: NormalizedMediaItem['type']) =>
    renderHook(() => useResolvedMediaItem(id, type), { wrapper }).result.current.item?.title;
  expect(resolve('shared')).toBe('Movie twin');
  expect(resolve('shared', 'TV')).toBe('Show twin');
  expect(resolve('only-show')).toBe('only-show');
  expect(resolve('missing', 'MOVIE')).toBeUndefined();
});

test('person, studio and seasons pages resolve from their cached rows', () => {
  const { client, wrapper } = setup();
  client.getQueryCache().build(client, { queryKey: [...tmdbQueryKeys.all, 'pending'] });
  client.setQueryData([...tmdbQueryKeys.all, 'other'], { rows: [null, { title: 'no items' }] });
  client.setQueryData([...tmdbQueryKeys.all, 'person'], {
    rows: [{ items: [null, item('credit-other')] }, { items: [item('credit')] }],
  });
  client
    .getQueryCache()
    .build(client, { queryKey: [...anilistQueryKeys.seasonalAnimePagesRoot(), 'pending'] });
  client.setQueryData([...anilistQueryKeys.seasonalAnimePagesRoot(), 'winter'], {
    pages: [null, { items: [null, item('cour-other')] }, { items: [item('cour')] }],
  });
  const resolve = (id: string) =>
    renderHook(() => useResolvedMediaItem(id), { wrapper }).result.current.item?.id;
  expect(resolve('credit')).toBe('credit');
  expect(resolve('cour')).toBe('cour');
  expect(resolve('nowhere')).toBeUndefined();
});

test('a cold Simkl anime link adds the ids Simkl links to it', () => {
  const { client, wrapper } = setup();
  const anime = item('simkl-7', { type: 'ANIME', externalIds: { simkl: 7, mal: 1 } });
  client.setQueryData(mappingQueryKeys.simklLookup({ simkl: 7 }), anime);
  client.setQueryData(mappingQueryKeys.simklAnimeIds(7), { mal: 2, anilist: 9 });
  client.setQueryData(mappingQueryKeys.simklLookup({ simkl: 8 }), { ...anime, type: 'TV' });
  client.setQueryData(mappingQueryKeys.simklAnimeIds(8), { anilist: 9 });
  client.setQueryData(mappingQueryKeys.simklLookup({ simkl: 6 }), anime);
  const resolve = (id: string) => renderHook(() => useResolvedMediaItem(id), { wrapper }).result;
  const linked = resolve('simkl-7').current;
  expect(linked.item?.externalIds).toEqual({ simkl: 7, mal: 1, anilist: 9 });
  expect(linked.isLoading).toBe(false);
  expect(resolve('simkl-8').current.item?.externalIds).toEqual({ simkl: 7, mal: 1 });
  expect(resolve('simkl-6').current.item?.externalIds).toEqual({ simkl: 7, mal: 1 });
});

test('a cached Simkl item reads no Simkl lookup', () => {
  const { client, wrapper } = setup();
  client.setQueryData([...UP_NEXT_QUERY_ROOT, 'inputs'], {
    progress: [{ item: item('simkl-7', { externalIds: { simkl: 7 } }) }],
  });
  const { result } = renderHook(() => useResolvedMediaItem('simkl-7'), { wrapper });
  expect(result.current.isLoading).toBe(false);
  expect(client.getQueryCache().find({ queryKey: ['mapping', 'simkl-lookup'] })).toBeUndefined();
});

test('a cold Trakt link resolves from its typed item read', () => {
  setProviderClientId('trakt', 'byo-cid');
  const { client, wrapper } = setup();
  client.setQueryData(traktQueryKeys.item('MOVIE', 5), item('trakt-5', { type: 'MOVIE' }));
  const { result } = renderHook(() => useResolvedMediaItem('trakt-5', 'MOVIE'), { wrapper });
  expect(result.current.item?.id).toBe('trakt-5');
  expect(result.current.isLoading).toBe(false);
});

test('IMDb and Serializd links resolve through Simkl and keep their own id', () => {
  const { client, wrapper } = setup();
  client.setQueryData(mappingQueryKeys.simklLookup({ imdb: 'tt123' }), item('simkl-1', {
    externalIds: { simkl: 1 },
  }));
  client.setQueryData(mappingQueryKeys.simklLookup({ tmdb: 77, type: 'show' }), item('simkl-2', {
    externalIds: { simkl: 2 },
  }));
  const resolve = (id: string) =>
    renderHook(() => useResolvedMediaItem(id), { wrapper }).result.current.item?.externalIds;
  expect(resolve('imdb-tt123')).toEqual({ simkl: 1, imdb: 'tt123' });
  expect(resolve('serializd-77')).toEqual({ simkl: 2, tmdb: 77 });
});

test('a Letterboxd film page backs both a cold link and a cached card', () => {
  const { client, wrapper } = setup();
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
    progress: [{ item: { ...film, title: 'Cached', overview: undefined, tmdbTvVariant: undefined, currentProgress: 4 } }],
  });
  const cached = renderHook(() => useResolvedMediaItem('letterboxd-perfect-blue'), { wrapper });
  expect(cached.result.current.item).toMatchObject({
    currentProgress: 4,
    overview: 'A pop idol.',
    tmdbTvVariant: 1,
  });
});

test('a cold Hardcover link reads its book details, by id or by slug', () => {
  const { client, wrapper } = setup();
  const byId = renderHook(() => useResolvedMediaItem('hardcover-123'), { wrapper });
  expect(byId.result.current.isLoading).toBe(true);
  expect(detailReads(client)).toEqual(['hardcover-123']);
  const bySlug = renderHook(() => useResolvedMediaItem('hardcover-books-dune'), { wrapper });
  expect(bySlug.result.current.isLoading).toBe(true);
  expect(client.getQueryCache().find({ queryKey: hardcoverQueryKeys.bookSlug('dune') })).toBeDefined();
  client.setQueryData(hardcoverQueryKeys.bookSlug('dune'), 456);
  bySlug.rerender();
  expect(detailReads(client)).toEqual(['hardcover-123', 'hardcover-456']);
});

test('a cached Hardcover book reads no book details', () => {
  const { client, wrapper } = setup();
  client.setQueryData([...UP_NEXT_QUERY_ROOT, 'inputs'], {
    progress: [
      { item: item('hardcover-123', { type: 'BOOK' }) },
      { item: item('hardcover-books-dune', { type: 'BOOK' }) },
    ],
  });
  renderHook(() => useResolvedMediaItem('hardcover-123'), { wrapper });
  const slug = renderHook(() => useResolvedMediaItem('hardcover-books-dune'), { wrapper });
  expect(slug.result.current.isLoading).toBe(false);
  expect(detailReads(client)).toEqual([]);
  expect(client.getQueryCache().findAll({ queryKey: hardcoverQueryKeys.bookSlug('dune') })).toEqual([]);
});
