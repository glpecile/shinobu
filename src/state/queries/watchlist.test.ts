import { QueryClient } from '@tanstack/react-query';
import { expect, mock, test } from 'bun:test';

import type { AniListCurrentEntry, AniListMangaEntry } from '@/lib/providers/anilist/normalize';
import type { HardcoverLibraryEntry } from '@/lib/providers/hardcover/normalize';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

// Import-time stubs only: MMKV, the native fetch client and react-native's
// entry point don't load under bun. Nothing the gatherer *does* is mocked — the
// provider seam is the query client itself (`fakeClient`).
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
mock.module('@/lib/http/client', () => ({
  httpFetch: async () => new Response('{}'),
}));
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));
const { refreshWatchlistInputs, subscribeWatchlistInputs, watchlistQueryKeys } =
  await import('./watchlist');
const { watchlistInputs, watchlistReadProviders } = await import('@/lib/core/watchlist/inputs');
const { appEnv, runCore } = await import('@/state/env');
const fetchWatchlistInputs = (client: QueryClient, connected: readonly ProviderId[]) =>
  runCore(watchlistInputs(appEnv(client), connected));

test('cache-only watchlist listeners ignore unrelated query creation but observe changes to gathered inputs', () => {
  const client = new QueryClient();
  let notifications = 0;
  const unsubscribe = subscribeWatchlistInputs(client, () => notifications++);

  client.getQueryCache().build(client, { queryKey: ['anilist', 'viewer'] });
  expect(notifications).toBe(0);

  client.setQueryData(watchlistQueryKeys.inputs(), { inputs: [], errors: [], incomplete: [] });
  expect(notifications).toBe(1);
  client.removeQueries({ queryKey: watchlistQueryKeys.inputs() });
  expect(notifications).toBe(2);
  unsubscribe();
});
// The Letterboxd leg is keyed by username. Written through the session layer's
// own setter rather than by mocking `@/state/session/letterboxd`: `mock.module`
// is process-wide and bun shares one process across files, so stubbing that
// module here would hand every other suite this suite's username.
const { setProviderSession } = await import('@/state/session/tokens');
setProviderSession('letterboxd', { accessToken: '', username: 'gian' });

function film(id: string, title: string, year: number): NormalizedMediaItem {
  return {
    id,
    title,
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    year,
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: {},
  };
}

function traktFilm(traktId: number, title: string, listedAt: string): NormalizedMediaItem {
  return {
    ...film(`trakt-${traktId}`, title, 1995),
    // `getWatchlist` puts `listed_at` here (plan 0031 U11) — the merge's sort key.
    lastUpdated: listedAt,
    externalIds: { trakt: traktId, tmdb: 900 + traktId },
  };
}

function simklEntry(
  simklId: number,
  title: string,
  addedToWatchlistAt: string,
): { item: NormalizedMediaItem; addedToWatchlistAt?: string } {
  return {
    item: {
      ...film(`simkl-${simklId}`, title, 1995),
      externalIds: { simkl: simklId, tmdb: 900 + simklId },
    },
    addedToWatchlistAt,
  };
}

function plannedAnime(anilistId: number): AniListCurrentEntry {
  return {
    item: {
      id: `anilist-${anilistId}`,
      title: `Anime ${anilistId}`,
      coverImage: '',
      type: 'ANIME',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '2026-07-21T00:00:00.000Z',
      externalIds: { anilist: anilistId },
    },
    status: 'PLANNING',
    entryId: 5000 + anilistId,
    nextAiring: null,
    totalEpisodes: 12,
  };
}

function plannedManga(anilistId: number): AniListMangaEntry {
  return {
    item: { ...plannedAnime(anilistId).item, type: 'MANGA', progressUnit: 'chapter' },
    status: 'PLANNING',
    entryId: 5000 + anilistId,
  };
}

function book(id: number, statusId: number): HardcoverLibraryEntry {
  return {
    statusId,
    addedAt: `2026-11-0${id}T00:00:00.000Z`,
    item: {
      ...film(`hardcover-${id}`, `Book ${id}`, 2020),
      type: 'BOOK',
      progressUnit: 'page',
      externalIds: { hardcover: id },
    },
  };
}

interface Scenario {
  trakt?: NormalizedMediaItem[];
  /** The widened AniList list read's payload — CURRENT *and* PLANNING. */
  anime?: AniListCurrentEntry[];
  manga?: AniListMangaEntry[];
  letterboxdPages?: NormalizedMediaItem[][];
  /** `/sync/all-items?status=plantowatch` — bucket doesn't matter to the leg. */
  simkl?: Array<{ item: NormalizedMediaItem; addedToWatchlistAt?: string }>;
  hardcover?: HardcoverLibraryEntry[];
  serializd?: Array<{ item: NormalizedMediaItem; seasonIds: number[] }>;
  failing?: Array<'trakt' | 'anilist' | 'letterboxd' | 'simkl'>;
}

function fakeClient(scenario: Scenario) {
  const requested: string[] = [];
  const fetchQuery = async ({ queryKey }: { queryKey: readonly unknown[] }) => {
    const [root, kind] = queryKey as [string, string];
    requested.push(queryKey.join('/'));
    if (root === 'trakt' && kind === 'watchlist') {
      if (scenario.failing?.includes('trakt') === true) throw new Error('watchlist down');
      return scenario.trakt ?? [];
    }
    if (root === 'anilist' && kind === 'current-anime-entries') {
      if (scenario.failing?.includes('anilist') === true) throw new Error('anilist down');
      return scenario.anime ?? [];
    }
    if (root === 'anilist' && kind === 'current-manga-entries') return scenario.manga ?? [];
    if (root === 'simkl' && kind === 'all-items') {
      if (scenario.failing?.includes('simkl') === true) throw new Error('simkl down');
      return { shows: scenario.simkl ?? [], movies: [], anime: [] };
    }
    if (root === 'hardcover' && kind === 'library') return scenario.hardcover ?? [];
    if (root === 'serializd' && kind === 'watchlist') return scenario.serializd ?? [];
    throw new Error(`unexpected query: ${queryKey.join('/')}`);
  };
  const fetchInfiniteQuery = async ({ queryKey }: { queryKey: readonly unknown[] }) => {
    requested.push(queryKey.join('/'));
    if (scenario.failing?.includes('letterboxd') === true) {
      throw new Error('letterboxd down');
    }
    return { pages: scenario.letterboxdPages ?? [], pageParams: [] };
  };
  const getQueryData = () =>
    scenario.letterboxdPages == null ? undefined : { pages: scenario.letterboxdPages };
  return {
    client: { fetchQuery, fetchInfiniteQuery, getQueryData } as unknown as QueryClient,
    requested,
  };
}

test('each watchlist leg stamps its source in one read, and only readable providers contribute', async () => {
  expect(watchlistReadProviders(['trakt'])).toEqual(['trakt']);
  expect(watchlistReadProviders(['anilist'])).toEqual(['anilist']);
  expect(watchlistReadProviders(['serializd'])).toEqual(['serializd']);

  const trakt = fakeClient({ trakt: [traktFilm(1, 'Heat', '2026-07-01T00:00:00.000Z')] });
  const traktInputs = await fetchWatchlistInputs(trakt.client, ['trakt']);
  expect(traktInputs.inputs).toEqual([
    {
      item: expect.objectContaining({ id: 'trakt-1' }),
      source: 'trakt',
      addedAt: '2026-07-01T00:00:00.000Z',
    },
  ]);
  expect(traktInputs.errors).toEqual([]);
  expect(trakt.requested).toEqual(['trakt/watchlist/all/added/desc']);

  const show = {
    ...film('serializd-1396', 'Breaking Bad', 2008),
    type: 'TV' as const,
    lastUpdated: '2026-10-27T13:11:59Z',
  };
  const serializd = fakeClient({ serializd: [{ item: show, seasonIds: [3572] }] });
  expect((await fetchWatchlistInputs(serializd.client, ['serializd'])).inputs).toEqual([
    { item: show, source: 'serializd', addedAt: '2026-10-27T13:11:59Z' },
  ]);

  const anilist = fakeClient({
    anime: [plannedAnime(1), { ...plannedAnime(2), status: 'CURRENT' }],
    manga: [plannedManga(3)],
  });
  expect((await fetchWatchlistInputs(anilist.client, ['anilist'])).inputs).toEqual([
    {
      item: expect.objectContaining({ id: 'anilist-1' }),
      source: 'anilist',
      anilistStatus: 'PLANNING',
      entryId: 5001,
    },
    {
      item: expect.objectContaining({ id: 'anilist-2' }),
      source: 'anilist',
      anilistStatus: 'CURRENT',
      entryId: 5002,
    },
    {
      item: expect.objectContaining({ id: 'anilist-3', type: 'MANGA' }),
      source: 'anilist',
      anilistStatus: 'PLANNING',
      entryId: 5003,
    },
  ]);
  expect(anilist.requested).toEqual([
    'anilist/current-anime-entries',
    'anilist/current-manga-entries',
  ]);

  const letterboxd = fakeClient({
    letterboxdPages: [
      [film('letterboxd-a', 'A', 2001)],
      [film('letterboxd-b', 'B', 2002), film('letterboxd-c', 'C', 2003)],
    ],
  });
  const letterboxdInputs = await fetchWatchlistInputs(letterboxd.client, ['letterboxd']);
  expect(letterboxdInputs.inputs.map((input) => input.item.id)).toEqual([
    'letterboxd-a',
    'letterboxd-b',
    'letterboxd-c',
  ]);
  expect(letterboxdInputs.inputs.every((input) => input.source === 'letterboxd')).toBe(true);

  const simkl = fakeClient({
    simkl: [simklEntry(1, 'Cowboy Bebop', '2026-07-05T00:00:00.000Z')],
  });
  const simklInputs = await fetchWatchlistInputs(simkl.client, ['simkl']);
  expect(simklInputs.inputs).toEqual([
    {
      item: expect.objectContaining({ id: 'simkl-1' }),
      source: 'simkl',
      addedAt: '2026-07-05T00:00:00.000Z',
      simklWatchedCount: 0,
    },
  ]);
  expect(simklInputs.errors).toEqual([]);
  expect(simkl.requested).toEqual(['simkl/all-items/all/plantowatch']);

  const hardcover = fakeClient({ hardcover: [book(1, 1), book(2, 2), book(3, 3)] });
  expect((await fetchWatchlistInputs(hardcover.client, ['hardcover'])).inputs).toEqual([
    {
      item: expect.objectContaining({ id: 'hardcover-1' }),
      source: 'hardcover',
      addedAt: '2026-11-01T00:00:00.000Z',
    },
  ]);
});

test('a failed leg is an error only, and a full last Letterboxd page marks the leg incomplete (R35)', async () => {
  const mixed = fakeClient({
    trakt: [traktFilm(1, 'Heat', '2026-07-01T00:00:00.000Z')],
    letterboxdPages: [[film('letterboxd-a', 'A', 2001)]],
    failing: ['anilist'],
  });
  const mixedInputs = await fetchWatchlistInputs(mixed.client, ['trakt', 'anilist', 'letterboxd']);
  expect(mixedInputs.inputs.map((input) => input.source)).toEqual(['trakt', 'letterboxd']);
  expect(mixedInputs.errors).toEqual([{ provider: 'anilist', message: 'anilist down' }]);
  expect(mixedInputs.incomplete).toEqual([]);

  const fullPage = Array.from({ length: 28 }, (_, index) =>
    film(`lb-${index}`, `Film ${index}`, 2020),
  );
  const full = fakeClient({ letterboxdPages: [fullPage] });
  expect((await fetchWatchlistInputs(full.client, ['letterboxd'])).incomplete).toEqual([
    'letterboxd',
  ]);

  const failed = fakeClient({ failing: ['letterboxd'] });
  const failedInputs = await fetchWatchlistInputs(failed.client, ['letterboxd']);
  expect(failedInputs.errors.map((failure) => failure.provider)).toEqual(['letterboxd']);
  expect(failedInputs.incomplete).toEqual([]);
});

test('refreshWatchlistInputs marks every leg stale before refetching the gather', async () => {
  const calls: string[] = [];
  const client = {
    invalidateQueries: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      calls.push(`invalidate:${queryKey.join('/')}`);
      return Promise.resolve();
    },
    refetchQueries: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      calls.push(`refetch:${queryKey.join('/')}`);
      return Promise.resolve();
    },
  } as unknown as QueryClient;

  await refreshWatchlistInputs(client);

  expect(calls).toEqual([
    'invalidate:trakt/watchlist',
    'invalidate:anilist/current-anime-entries',
    'invalidate:anilist/current-manga-entries',
    'invalidate:simkl/all-items',
    'invalidate:hardcover/library',
    'invalidate:letterboxd/watchlist/gian',
    'invalidate:letterboxd/watchlist-pages/gian',
    'refetch:watchlist/inputs',
  ]);
});
