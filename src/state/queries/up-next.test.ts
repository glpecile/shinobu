import { QueryClient } from '@tanstack/react-query';
import { describe, expect, mock, setSystemTime, test } from 'bun:test';

import type { AniListCurrentEntry } from '@/lib/providers/anilist/normalize';
import type {
  SimklCalendarEntry,
  SimklLibrary,
  SimklLibraryEntry,
} from '@/lib/providers/simkl/normalize';
import type {
  TraktCalendarEpisode,
  TraktCalendarRelease,
  TraktShowProgressResult,
} from '@/lib/providers/trakt/normalize';
import type { NormalizedMediaItem } from '@/types/media';

// Import-time stubs only: MMKV, the native fetch client and react-native's
// entry point don't load under bun. Nothing the slot *does* is mocked — the
// provider seam is the query client itself (see `fakeClient`), which keeps
// these module mocks from leaking real behavior into other suites.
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
// `./up-next` imports `./mapping`, which imports `./simkl` (plan 0034 U7),
// whose auth re-export reaches expo-crypto — mirror the surface it consumes
// instead of loading the whole expo package under bun (the
// `state/queries/simkl.test.ts` pattern).
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const { fetchUpNextInputs, refreshUpNextInputs, upNextOptions } = await import('./up-next');

function show(traktId: number, lastUpdated: string): NormalizedMediaItem {
  return {
    id: `trakt-${traktId}`,
    title: `Show ${traktId}`,
    coverImage: '',
    type: 'TV',
    currentProgress: 1,
    progressUnit: 'episode',
    lastUpdated,
    externalIds: { trakt: traktId },
  };
}

function animeEntry(anilistId: number): AniListCurrentEntry {
  return {
    item: {
      id: `anilist-${anilistId}`,
      title: `Anime ${anilistId}`,
      coverImage: '',
      type: 'ANIME',
      currentProgress: 3,
      progressUnit: 'episode',
      lastUpdated: '2026-07-21T00:00:00.000Z',
      externalIds: { anilist: anilistId },
    },
    // The widened list read carries PLANNING entries too (plan 0030 R12); this
    // slot only forwards them, so the status the gate reads travels with the
    // entry rather than being re-derived downstream.
    status: 'CURRENT',
    nextAiring: null,
    totalEpisodes: 12,
  };
}

function movie(traktId: number): NormalizedMediaItem {
  return {
    id: `trakt-${traktId}`,
    title: `Film ${traktId}`,
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: { trakt: traktId },
  };
}

const PROGRESS: TraktShowProgressResult = {
  watchedKeys: new Set<string>(),
  nextEpisode: { season: 1, number: 2, firstAired: '2026-07-22T00:00:00.000Z' },
};

type CalendarType = 'shows' | 'movies' | 'streaming' | 'dvd';

type SimklLibraryStatus = 'watching' | 'plantowatch';
type SimklCalendarFileKind = 'tv' | 'anime' | 'movie_release';

function simklEntry(
  simklId: number,
  overrides: Omit<Partial<SimklLibraryEntry>, 'item'> & {
    item?: Partial<NormalizedMediaItem>;
  } = {},
): SimklLibraryEntry {
  const { item: itemOverrides, ...entryOverrides } = overrides;
  return {
    item: {
      id: `simkl-${simklId}`,
      title: `Simkl ${simklId}`,
      coverImage: '',
      type: 'TV',
      currentProgress: 4,
      progressUnit: 'episode',
      lastUpdated: '2026-07-21T00:00:00.000Z',
      externalIds: { simkl: simklId },
      ...itemOverrides,
    },
    status: 'watching',
    watchedKeys: new Set<string>(),
    watchedEpisodes: [],
    ...entryOverrides,
  };
}

function simklLibrary(partial: Partial<SimklLibrary> = {}): SimklLibrary {
  return { shows: [], movies: [], anime: [], ...partial };
}

function simklCalendarEntry(
  simklId: number,
  overrides: Partial<SimklCalendarEntry> = {},
): SimklCalendarEntry {
  return {
    simklId,
    date: '2026-08-03T20:00:00Z',
    title: `Simkl ${simklId}`,
    poster: '',
    externalIds: { simkl: simklId },
    episode: { season: 1, number: 4 },
    ...overrides,
  };
}

interface Scenario {
  shows?: NormalizedMediaItem[];
  anime?: AniListCurrentEntry[];
  calendarShows?: TraktCalendarEpisode[];
  calendarMovies?: Partial<Record<CalendarType, TraktCalendarRelease[]>>;
  simklLibraries?: Partial<Record<SimklLibraryStatus, SimklLibrary>>;
  simklCalendars?: Partial<Record<SimklCalendarFileKind, SimklCalendarEntry[]>>;
  failing?: Array<'trakt' | 'anilist'>;
  failingProgress?: number[];
  failingCalendars?: CalendarType[];
  failingSimkl?: Array<SimklLibraryStatus | SimklCalendarFileKind>;
}

/**
 * Every provider read reaches the network through `queryClient.fetchQuery`, so
 * a client that answers by query key is the whole seam — no module mocking, and
 * each cached read is observable (that is how the pool cap is asserted).
 */
function fakeClient(scenario: Scenario) {
  const progressRequests: number[] = [];
  const calendarKeys: unknown[][] = [];
  const simklRequests: string[] = [];
  const fetchQuery = async ({ queryKey }: { queryKey: readonly unknown[] }) => {
    const [root, kind, id] = queryKey as [string, string, number];
    if (root === 'simkl' && kind === 'all-items') {
      const status = queryKey[3] as SimklLibraryStatus;
      simklRequests.push(status);
      if (scenario.failingSimkl?.includes(status) === true) {
        throw new Error(`${status} snapshot down`);
      }
      return simklLibrary(scenario.simklLibraries?.[status]);
    }
    if (root === 'simkl' && kind === 'calendar') {
      const fileKind = queryKey[2] as SimklCalendarFileKind;
      simklRequests.push(fileKind);
      if (scenario.failingSimkl?.includes(fileKind) === true) {
        throw new Error(`${fileKind} calendar down`);
      }
      return scenario.simklCalendars?.[fileKind] ?? [];
    }
    if (root === 'trakt' && kind === 'my-calendar') {
      const type = queryKey[2] as CalendarType;
      calendarKeys.push([...queryKey]);
      if (scenario.failingCalendars?.includes(type) === true) {
        throw new Error(`${type} calendar down`);
      }
      return type === 'shows'
        ? (scenario.calendarShows ?? [])
        : (scenario.calendarMovies?.[type] ?? []);
    }
    if (root === 'trakt' && kind === 'watched-shows') {
      if (scenario.failing?.includes('trakt') === true) {
        throw new Error('watched shows down');
      }
      return scenario.shows ?? [];
    }
    if (root === 'trakt' && kind === 'show-progress') {
      progressRequests.push(id);
      if (scenario.failingProgress?.includes(id) === true) {
        throw new Error(`progress ${id} down`);
      }
      return PROGRESS;
    }
    if (root === 'anilist' && kind === 'current-anime-entries') {
      if (scenario.failing?.includes('anilist') === true) {
        throw new Error('anilist down');
      }
      return scenario.anime ?? [];
    }
    if (root === 'mapping') return null; // ani.zip miss — dedupe is best-effort
    // Letterboxd's release resolve — including its own settle — is exercised in
    // `letterboxd.test.ts`; here an empty watchlist is enough to prove the
    // source is wired into the fan without disturbing the others.
    if (root === 'letterboxd' && kind === 'watchlist') return [];
    throw new Error(`unexpected query: ${queryKey.join('/')}`);
  };
  return {
    client: { fetchQuery } as unknown as QueryClient,
    progressRequests,
    calendarKeys,
    simklRequests,
  };
}

describe('fetchUpNextInputs', () => {
  test('the Trakt progress pool caps its fan and drops only failed shows', async () => {
    const partial = fakeClient({
      shows: [
        show(1, '2026-07-20T00:00:00.000Z'),
        show(2, '2026-07-19T00:00:00.000Z'),
        show(3, '2026-07-18T00:00:00.000Z'),
      ],
      failingProgress: [2],
    });
    const partialInputs = await fetchUpNextInputs(partial.client, ['trakt']);
    expect(partialInputs.progress.map((input) => input.item.externalIds.trakt)).toEqual([1, 3]);
    expect(partialInputs.errors).toEqual([]);

    const allFailing = fakeClient({
      shows: [show(1, '2026-07-20T00:00:00.000Z'), show(2, '2026-07-19T00:00:00.000Z')],
      failingProgress: [1, 2],
    });
    expect(
      (await fetchUpNextInputs(allFailing.client, ['trakt'])).errors.map(
        (failure) => failure.provider,
      ),
    ).toEqual(['trakt']);

    const { client, progressRequests } = fakeClient({
      shows: Array.from({ length: 25 }, (_, index) =>
        show(index + 1, `2026-07-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`),
      ),
    });
    await fetchUpNextInputs(client, ['trakt']);
    expect(progressRequests).toHaveLength(20);
    expect(progressRequests).toContain(25);
    expect(progressRequests).not.toContain(1);
  });

  test('each provider settles alone and only connected providers are read', async () => {
    const failing = fakeClient({ failing: ['trakt'], anime: [animeEntry(1)] });
    const failingInputs = await fetchUpNextInputs(failing.client, ['trakt', 'anilist']);
    expect(failingInputs.anilist).toHaveLength(1);
    expect(failingInputs.progress).toEqual([]);
    expect(failingInputs.errors).toEqual([{ provider: 'trakt', message: 'watched shows down' }]);

    const unmapped = fakeClient({ shows: [], anime: [animeEntry(7)] });
    const unmappedInputs = await fetchUpNextInputs(unmapped.client, ['trakt', 'anilist']);
    expect(unmappedInputs.anilist).toHaveLength(1);
    expect(unmappedInputs.anilist[0].tmdbId).toBeUndefined();

    const none = fakeClient({});
    expect(await fetchUpNextInputs(none.client, [])).toEqual({
      progress: [],
      calendar: [],
      releases: [],
      anilist: [],
      errors: [],
    });
    expect(none.progressRequests).toHaveLength(0);
    expect(none.calendarKeys).toHaveLength(0);

    const untracked = fakeClient({ anime: [animeEntry(1)] });
    const untrackedInputs = await fetchUpNextInputs(untracked.client, ['anilist', 'letterboxd']);
    expect(untrackedInputs.anilist).toHaveLength(1);
    expect(untrackedInputs.progress).toEqual([]);
    expect(untrackedInputs.calendar).toEqual([]);
    expect(untrackedInputs.errors).toEqual([]);
    expect(untracked.simklRequests).toEqual([]);
    expect(untracked.progressRequests).toEqual([]);
  });

  test('Trakt calendars read the local week beside the pool, and each fails alone (U4/U5, R7)', async () => {
    const airing: TraktCalendarEpisode = {
      item: show(9, '2026-07-20T00:00:00.000Z'),
      episode: { season: 1, number: 1, firstAired: '2026-07-25T20:00:00.000Z' },
    };
    setSystemTime(new Date(2026, 6, 20, 12, 0, 0));
    try {
      const { client, calendarKeys } = fakeClient({
        shows: [show(1, '2026-07-20T00:00:00.000Z')],
        calendarShows: [airing],
        calendarMovies: {
          movies: [{ item: movie(10), kind: 'theatrical', date: '2026-07-24' }],
          streaming: [{ item: movie(11), kind: 'digital', date: '2026-07-26' }],
        },
      });
      const inputs = await fetchUpNextInputs(client, ['trakt']);
      expect(inputs.progress).toHaveLength(1);
      expect(inputs.calendar).toEqual([{ ...airing, source: 'trakt' }]);
      expect(inputs.releases).toEqual([
        { item: movie(10), kind: 'theatrical', date: '2026-07-24', source: 'trakt' },
        { item: movie(11), kind: 'digital', date: '2026-07-26', source: 'trakt' },
      ]);
      expect(calendarKeys.map((key) => key[2])).toEqual(['shows', 'movies', 'streaming']);
      for (const key of calendarKeys) {
        expect(key[3]).toBe('2026-07-20');
        expect(key[4]).toBe(7);
      }
    } finally {
      setSystemTime();
    }

    const showsDown = fakeClient({
      shows: [show(1, '2026-07-20T00:00:00.000Z')],
      calendarMovies: { streaming: [{ item: movie(12), kind: 'digital', date: '2026-07-26' }] },
      failingCalendars: ['shows'],
    });
    const showsDownInputs = await fetchUpNextInputs(showsDown.client, ['trakt']);
    expect(showsDownInputs.progress).toHaveLength(1);
    expect(showsDownInputs.calendar).toEqual([]);
    expect(showsDownInputs.releases).toHaveLength(1);
    expect(showsDownInputs.errors).toEqual([{ provider: 'trakt', message: 'shows calendar down' }]);

    const streamingDown = fakeClient({
      calendarShows: [airing],
      calendarMovies: { movies: [{ item: movie(14), kind: 'theatrical', date: '2026-07-30' }] },
      failingCalendars: ['streaming'],
    });
    const streamingDownInputs = await fetchUpNextInputs(streamingDown.client, ['trakt']);
    expect(streamingDownInputs.calendar).toEqual([{ ...airing, source: 'trakt' }]);
    expect(streamingDownInputs.releases).toEqual([
      { item: movie(14), kind: 'theatrical', date: '2026-07-30', source: 'trakt' },
    ]);
    expect(streamingDownInputs.errors).toEqual([
      { provider: 'trakt', message: 'streaming calendar down' },
    ]);
  });
});

describe('fetchUpNextInputs — the Simkl legs (plan 0034 U8)', () => {
  test('progress pointers keep Simkl air instants verbatim and only trust counts that prove an airing', async () => {
    const { client } = fakeClient({
      simklLibraries: {
        watching: simklLibrary({
          shows: [
            simklEntry(1, {
              nextToWatch: {
                season: 1,
                episode: 5,
                title: 'Fifth',
                date: '2026-07-30T01:00:00+09:00',
              },
            }),
            simklEntry(2, {
              item: { totalEpisodes: 10 },
              notAiredEpisodes: 2,
              nextToWatch: { season: 1, episode: 5, date: null },
            }),
            simklEntry(3, {
              item: { currentProgress: 8, totalEpisodes: 10 },
              notAiredEpisodes: 2,
              nextToWatch: { season: 1, episode: 9, date: null },
            }),
            simklEntry(4, { nextToWatch: { season: 1, episode: 5, date: null } }),
            simklEntry(6, { watchedKeys: new Set(['1-4']) }),
          ],
          anime: [
            simklEntry(5, {
              item: { type: 'ANIME' },
              nextToWatch: { episode: 13, date: '2026-07-25T15:30:00Z' },
            }),
          ],
        }),
      },
      simklCalendars: {
        tv: [
          simklCalendarEntry(6, {
            episode: { season: 1, number: 6 },
            date: '2026-08-10T20:00:00Z',
          }),
          simklCalendarEntry(6, { episode: { season: 1, number: 5, title: 'Fifth' } }),
          simklCalendarEntry(6, { date: '2026-07-27T20:00:00Z' }),
        ],
      },
    });

    const inputs = await fetchUpNextInputs(client, ['simkl']);

    expect(inputs.errors).toEqual([]);
    const byId = new Map(inputs.progress.map((input) => [input.item.id, input]));
    expect(byId.get('simkl-1')).toEqual({
      item: simklEntry(1).item,
      source: 'simkl',
      nextEpisode: {
        season: 1,
        number: 5,
        title: 'Fifth',
        firstAired: '2026-07-30T01:00:00+09:00',
      },
    });
    expect(byId.get('simkl-2')?.nextEpisodeAiredByCount).toBe(true);
    expect(byId.get('simkl-3')?.nextEpisodeAiredByCount).toBeUndefined();
    expect(byId.get('simkl-4')?.nextEpisodeAiredByCount).toBeUndefined();
    expect(byId.get('simkl-6')?.nextEpisode).toEqual({
      season: 1,
      number: 5,
      title: 'Fifth',
      firstAired: '2026-08-03T20:00:00Z',
    });
    expect(byId.get('simkl-5')?.nextEpisode).toEqual({
      number: 13,
      firstAired: '2026-07-25T15:30:00Z',
    });
  });

  test('a plantowatch show reaches Continue Watching only once started or just premiered', async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const planned = simklEntry(11, { status: 'plantowatch', item: { currentProgress: 0 } });
    const premiered = simklEntry(14, {
      status: 'plantowatch',
      nextToWatch: { season: 1, episode: 1, date: twoDaysAgo },
      item: { currentProgress: 0, totalEpisodes: 16 },
    });
    const backlog = simklEntry(15, {
      status: 'plantowatch',
      nextToWatch: { season: 1, episode: 1, date: monthAgo },
      item: { currentProgress: 0, totalEpisodes: 16 },
    });
    const parked = simklEntry(12, {
      status: 'plantowatch',
      nextToWatch: { season: 2, episode: 1, date: '2026-07-20T00:00:00Z' },
      item: { currentProgress: 10, totalEpisodes: 20 },
    });
    const { client } = fakeClient({
      simklLibraries: {
        plantowatch: simklLibrary({ shows: [planned, premiered, backlog, parked] }),
      },
      simklCalendars: { tv: [simklCalendarEntry(11)] },
    });

    const inputs = await fetchUpNextInputs(client, ['simkl']);

    expect(inputs.calendar).toHaveLength(1);
    expect(inputs.calendar[0].item.id).toBe('simkl-11');
    expect(inputs.progress.map((input) => [input.item.id, input.nextEpisode?.number])).toEqual([
      ['simkl-14', 1],
      ['simkl-12', 1],
    ]);
  });

  test('calendar files intersect with tracked items and each leg fails alone (KTD-4, R7)', async () => {
    const tracked = simklEntry(10);
    const wantedMovie = simklEntry(20, { status: 'plantowatch', item: { type: 'MOVIE' } });
    const { client } = fakeClient({
      simklLibraries: {
        watching: simklLibrary({ shows: [tracked] }),
        plantowatch: simklLibrary({ movies: [wantedMovie] }),
      },
      simklCalendars: {
        tv: [simklCalendarEntry(10, { finaleType: 'season' }), simklCalendarEntry(9999)],
        movie_release: [
          simklCalendarEntry(20, { date: '2026-08-05T04:00:00Z', episode: undefined }),
          simklCalendarEntry(8888, { episode: undefined }),
        ],
      },
    });
    const inputs = await fetchUpNextInputs(client, ['simkl']);
    expect(inputs.calendar).toEqual([
      {
        item: tracked.item,
        source: 'simkl',
        episode: { season: 1, number: 4, firstAired: '2026-08-03T20:00:00Z' },
        finale: 'season',
      },
    ]);
    expect(inputs.releases).toEqual([
      { item: wantedMovie.item, kind: 'theatrical', date: '2026-08-05', source: 'simkl' },
    ]);

    const nothingTracked = fakeClient({ failingSimkl: ['tv', 'anime', 'movie_release'] });
    const emptyInputs = await fetchUpNextInputs(nothingTracked.client, ['simkl']);
    expect(emptyInputs.calendar).toEqual([]);
    expect(emptyInputs.releases).toEqual([]);
    expect(emptyInputs.errors).toEqual([]);

    const watching = simklLibrary({
      shows: [
        simklEntry(30, { nextToWatch: { season: 1, episode: 2, date: '2026-07-20T20:00:00Z' } }),
      ],
    });
    const tvDown = fakeClient({ simklLibraries: { watching }, failingSimkl: ['tv'] });
    const tvDownInputs = await fetchUpNextInputs(tvDown.client, ['simkl']);
    expect(tvDownInputs.progress).toHaveLength(1);
    expect(tvDownInputs.errors).toEqual([{ provider: 'simkl', message: 'tv calendar down' }]);

    const planDown = fakeClient({ simklLibraries: { watching }, failingSimkl: ['plantowatch'] });
    const planDownInputs = await fetchUpNextInputs(planDown.client, ['simkl']);
    expect(planDownInputs.progress.map((input) => input.item.id)).toEqual(['simkl-30']);
    expect(planDownInputs.errors.some((failure) => failure.provider === 'simkl')).toBe(true);
  });
});

test('refreshUpNextInputs marks every leg stale before refetching the gather', async () => {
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
  const { setProviderSession } = await import('@/state/session/tokens');
  setProviderSession('letterboxd', { accessToken: '', username: 'gian' });

  await refreshUpNextInputs(client);

  // The CDN calendar files are absent on purpose: they keep their hour.
  expect(calls).toEqual([
    'invalidate:trakt/watched-shows',
    'invalidate:trakt/show-progress',
    'invalidate:trakt/my-calendar',
    'invalidate:simkl/all-items',
    'invalidate:anilist/current-anime-entries',
    'invalidate:letterboxd/watchlist/gian',
    'refetch:up-next/inputs',
  ]);
});

test('up-next and watchlist gathers do not repopulate a purged cache when a provider finishes late', async () => {
  const { watchlistOptions } = await import('./watchlist');
  const { setProviderSession } = await import('@/state/session/tokens');
  for (const name of ['up-next', 'watchlist'] as const) {
    setProviderSession('anilist', { accessToken: 'a' });
    // The gathers read sessions only on the client (`currentUsableProviders`).
    (globalThis as { window?: unknown }).window = {};
    const late = Promise.withResolvers<AniListCurrentEntry[]>();
    const legs = { fetchQuery: () => late.promise } as unknown as QueryClient;
    const options = name === 'up-next' ? upNextOptions(legs) : watchlistOptions(legs);
    const client = new QueryClient();
    const pending = client.fetchQuery<unknown>(options).catch(() => undefined);
    await Promise.resolve();
    client.removeQueries({ queryKey: options.queryKey });
    late.resolve([animeEntry(1)]);
    await pending;
    // Drain the cancelled stream, which still owns the in-flight provider read.
    await Bun.sleep(0);
    expect(client.getQueryData(options.queryKey)).toBeUndefined();
    client.clear();
    delete (globalThis as { window?: unknown }).window;
    store.clear();
  }
});
