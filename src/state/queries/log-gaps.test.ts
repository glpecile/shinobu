import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beforeEach, expect, mock, test } from 'bun:test';

import type { AniZipEpisodeMap } from '@/lib/providers/mapping/anizip';
import type { SeasonLayout } from '@/lib/providers/mapping/season-layout';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import { worstWriteOutcome, type ProviderWriteOutcome } from '@/features/log-media/fan-out';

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
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

/** Path fragment to its answer. A path with no row answers 500. */
let answers: Record<string, unknown> = {};
let posts: { url: string; body: any }[] = [];
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const body = init?.body == null ? undefined : JSON.parse(String(init.body));
  if (init?.method === 'POST' && !url.includes('graphql')) posts.push({ url, body });
  const path = Object.keys(answers).find((fragment) => url.includes(fragment));
  if (path == null) return new Response('', { status: 500 });
  const answer = answers[path];
  const value = typeof answer === 'function' ? answer(url, body) : answer;
  return value instanceof Response ? value : Response.json(value);
}
mock.module('@/lib/http/client', () => ({ httpFetch: fakeFetch }));
mock.module('@/lib/providers/serializd/transport', () => ({
  serializdFetch: fakeFetch,
  serializdBaseUrl: 'https://serializd.test',
}));

let layout: SeasonLayout | null = null;
let episodeMap: AniZipEpisodeMap | null = null;
const nothing = () => Promise.resolve(null);
mock.module('@/state/queries/mapping', () => ({
  cachedAniZipIds: nothing,
  cachedAniListFilmId: nothing,
  cachedAniListIdByTitle: nothing,
  cachedTraktLookup: nothing,
  cachedTraktTextSearch: nothing,
  cachedTmdbMovieIdByTitle: nothing,
  cachedAniZipEpisodeMap: () => Promise.resolve(episodeMap),
  cachedSeasonLayout: () => Promise.resolve(layout),
  cachedAniListPrequel: nothing,
  cachedSimklAnimeIds: nothing,
  cachedSimklNumbersMatchAniList: () => Promise.resolve(false),
  cachedTmdbAnimeMatch: nothing,
  cachedAniListLaterCours: () => Promise.resolve([]),
  cachedTmdbTvIdByTvdb: nothing,
}));

const { conflictingSources, findLogGaps, loadLogGaps, planGapWrites } = await import('./log-gaps');
const { writeLogPlan, logAdapters } = await import('@/features/log-media/use-log-media');
const { setProviderSession } = await import('@/state/session/tokens');
for (const id of ['trakt', 'simkl', 'serializd', 'anilist'] as const)
  setProviderSession(id, {
    accessToken: 'tok',
    refreshToken: 'refresh',
    expiresAt: Number.MAX_SAFE_INTEGER,
    username: 'tester',
  });
process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = 'test-client';

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const film: NormalizedMediaItem = {
  id: 'tmdb-movie-1',
  title: 'Heat',
  year: 1995,
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { tmdb: 949, imdb: 'tt0113277' },
};
const show: NormalizedMediaItem = {
  ...film,
  id: 'tmdb-show-1',
  title: 'Severance',
  year: 2022,
  type: 'TV',
  externalIds: { tmdb: 95396, trakt: 1 },
};
const watchedFilm = {
  plays: 1,
  last_watched_at: '2026-11-02T20:30:00.000Z',
  last_updated_at: '2026-11-02T20:30:00.000Z',
  movie: { title: 'Heat', year: 1995, ids: { trakt: 2, tmdb: 949, imdb: 'tt0113277' } },
};
const traktProgress = (dates: Record<number, string | null>) => ({
  aired: Object.keys(dates).length,
  seasons: [
    {
      number: 1,
      episodes: Object.entries(dates).map(([number, date]) => ({
        number: Number(number),
        completed: date != null,
        last_watched_at: date,
      })),
    },
  ],
});

beforeEach(() => {
  answers = {};
  posts = [];
  layout = [{ season: 1, episodeCount: 9 }];
  episodeMap = null;
});

async function sync(item: NormalizedMediaItem, connected: ProviderId[], provider: ProviderId) {
  const queryClient = client();
  const found = await loadLogGaps(queryClient, item, connected, 'fresh');
  const plans = await planGapWrites(queryClient, { ...found, connected, provider });
  for (const plan of plans) await writeLogPlan(queryClient, plan);
  return found.gaps;
}

test('a film on Trakt and not on Simkl goes to Simkl with the Trakt time', async () => {
  answers = {
    '/sync/watched/movies': [watchedFilm],
    '/sync/all-items': {},
    '/sync/history': { added: { movies: 1 } },
  };
  const gaps = await sync(film, ['trakt', 'simkl'], 'simkl');
  expect(gaps).toMatchObject([
    {
      missing: ['simkl'],
      sources: [{ provider: 'trakt', watchedAt: watchedFilm.last_watched_at }],
    },
  ]);
  expect(posts).toHaveLength(1);
  expect(posts[0].body.movies[0]).toMatchObject({
    ids: { tmdb: 949 },
    watched_at: watchedFilm.last_watched_at,
  });
  expect((await loadLogGaps(client(), film, ['trakt', 'simkl'])).gaps).toEqual([]);
});

test('a film shows no gap when the missing side is not certain', async () => {
  const unsure: Record<string, unknown>[] = [
    { '/sync/watched/movies': [watchedFilm] },
    {
      '/sync/watched/movies': [watchedFilm],
      '/sync/all-items': {
        movies: [{ status: 'completed', movie: { title: 'Heat', year: 1995, ids: { simkl: 5 } } }],
      },
    },
    {
      '/sync/watched/movies': [{ ...watchedFilm, last_watched_at: '1970-01-01T00:00:00.000Z' }],
      '/sync/all-items': {},
    },
    {
      '/sync/watched/movies': [{ ...watchedFilm, last_watched_at: new Date().toISOString() }],
      '/sync/all-items': {},
    },
  ];
  for (const row of unsure) {
    answers = row;
    expect((await loadLogGaps(client(), film, ['trakt', 'simkl'])).gaps).toEqual([]);
  }
});

test('episodes go to Trakt in one request, each with its own date', async () => {
  answers = {
    '/progress/watched': traktProgress({
      1: '2026-10-01T20:00:00.000Z',
      2: null,
      3: null,
      4: null,
    }),
    '/sync/all-items': {
      shows: [
        {
          status: 'watching',
          watched_episodes_count: 3,
          show: { title: 'Severance', year: 2022, ids: { simkl: 9, tmdb: 95396 } },
          seasons: [
            {
              number: 1,
              episodes: [
                { number: 1, watched_at: '2026-10-01T20:00:00Z' },
                { number: 2, watched_at: '2026-10-02T20:00:00Z' },
                { number: 3, watched_at: '2026-10-03T20:00:00Z' },
              ],
            },
          ],
        },
      ],
    },
    '/sync/history': {
      added: { movies: 0, episodes: 2 },
      not_found: { movies: [], shows: [], episodes: [] },
    },
  };
  const gaps = await sync(show, ['trakt', 'simkl'], 'trakt');
  expect(gaps.map((gap) => gap.episode?.number)).toEqual([2, 3]);
  expect(posts).toHaveLength(1);
  expect(posts[0].body.shows[0].seasons).toEqual([
    {
      number: 1,
      episodes: [
        { number: 2, watched_at: '2026-10-02T20:00:00.000Z' },
        { number: 3, watched_at: '2026-10-03T20:00:00.000Z' },
      ],
    },
  ]);

  layout = [{ season: 1, episodeCount: 2 }];
  expect((await loadLogGaps(client(), show, ['trakt', 'simkl'])).gaps).toEqual([]);
});

const review = (episodeNumber: number | null, backdate: string) => ({
  showId: 95396,
  episodeNumber,
  seasonName: 'Season 1',
  dateAdded: backdate,
  backdate,
});

test('Serializd misses an episode only when its whole diary was read', async () => {
  const watched = traktProgress({ 1: '2026-10-01T20:00:00.000Z', 2: '2026-10-02T20:00:00.000Z' });
  const missing = async (reviews: unknown[], totalPages = 1) => {
    answers = {
      '/progress/watched': watched,
      '/diary': { reviews, totalPages },
      watchedpage_v2: { items: [], totalPages: 1 },
      '/season/1': { seasonId: 5 },
    };
    const { gaps } = await loadLogGaps(client(), show, ['trakt', 'serializd']);
    return gaps.map((gap) => gap.episode?.number);
  };
  expect(await missing([review(1, '2026-10-01T20:00:00Z')])).toEqual([2]);
  expect(await missing([review(null, '2026-10-02T20:00:00Z')])).toEqual([]);
  expect(await missing([review(9, '2026-11-20T20:00:00Z')], 50)).toEqual([]);
  expect(await missing([review(1, '2025-10-01T20:00:00Z')], 50)).toEqual([]);

  answers = {
    '/progress/watched': watched,
    '/diary': { reviews: [], totalPages: 1 },
    watchedpage_v2: { items: [], totalPages: 1 },
    '/season/1': { seasonId: 5 },
    episode_log: {},
    reviews: {},
  };
  await sync(show, ['trakt', 'serializd'], 'serializd');
  expect(
    posts
      .filter(({ body }) => body.backdate != null)
      .map(({ body }) => [body.episode_number, body.backdate]),
  ).toEqual([
    [1, '2026-10-01T20:00:00.000Z'],
    [2, '2026-10-02T20:00:00.000Z'],
  ]);
});

test('AniList takes only the episodes that follow its count', async () => {
  const anime: NormalizedMediaItem = {
    ...show,
    id: 'anilist-7',
    title: 'Frieren',
    type: 'ANIME',
    externalIds: { anilist: 7, tmdb: 95396, trakt: 1 },
  };
  episodeMap = new Map([1, 2, 3, 4, 5].map((number) => [number, { season: 1, number }]));
  const missing = async (status: string, dates: Record<number, string | null>) => {
    answers = {
      '/progress/watched': traktProgress(dates),
      graphql: {
        data: {
          Media: { type: 'ANIME', episodes: 5, mediaListEntry: { id: 1, status, progress: 1 } },
        },
      },
    };
    const { gaps } = await loadLogGaps(client(), anime, ['trakt', 'anilist']);
    return gaps.map((gap) => gap.entryEpisode);
  };
  const on = '2026-10-01T20:00:00.000Z';
  expect(await missing('CURRENT', { 1: on, 2: on, 3: on, 4: null, 5: on })).toEqual([2, 3]);
  expect(await missing('CURRENT', { 1: on, 2: null, 3: on })).toEqual([]);
  expect(await missing('DROPPED', { 1: on, 2: on })).toEqual([]);
});

test('dates conflict only when the local days differ', () => {
  const logs = (letterboxdDay: string) =>
    findLogGaps(
      [
        { provider: 'letterboxd', dates: new Map([['film', letterboxdDay]]), lacks: () => false },
        {
          provider: 'trakt',
          dates: new Map([['film', new Date(2026, 10, 2, 21).toISOString()]]),
          lacks: () => false,
        },
        { provider: 'simkl', dates: new Map(), lacks: () => true },
      ],
      Date.parse('2026-12-01T00:00:00Z'),
    );
  expect(conflictingSources(logs('2026-11-02'))).toEqual([]);
  expect(logs('2026-11-02')[0].sources[0].provider).toBe('trakt');
  expect(conflictingSources(logs('2026-11-01'))).toEqual(['trakt', 'letterboxd']);
});

test('a localized Simkl title with a matching IMDb id stays hidden', async () => {
  answers = {
    '/sync/watched/movies': [watchedFilm],
    '/sync/all-items': {
      movies: [
        {
          status: 'completed',
          last_watched_at: '2026-11-02T20:30:00Z',
          movie: { title: 'Fuego contra fuego', year: 1995, ids: { simkl: 5, imdb: 'tt0113277' } },
        },
      ],
    },
  };
  expect((await loadLogGaps(client(), film, ['trakt', 'simkl'], 'fresh')).gaps).toEqual([]);
});

test('a localized Simkl show with a matching TVDB id stays hidden', async () => {
  answers = {
    '/progress/watched': traktProgress({ 1: '2026-11-02T20:00:00Z' }),
    '/sync/all-items': {
      shows: [
        {
          status: 'completed',
          watched_episodes_count: 9,
          show: { title: 'Separacion', year: 2022, ids: { simkl: 9, tvdb: 371980 } },
        },
      ],
    },
  };
  const item = { ...show, externalIds: { ...show.externalIds, tvdb: 371980 } };
  expect((await loadLogGaps(client(), item, ['trakt', 'simkl'], 'fresh')).gaps).toEqual([]);
});

test('a failed final provider read hides a candidate and blocks its write', async () => {
  for (const failure of [new Response('', { status: 500 }), Response.json({ broken: true })]) {
    let watchedReads = 0;
    answers = {
      '/sync/watched/movies': () => (++watchedReads === 1 ? [] : failure.clone()),
      '/sync/all-items': {
        movies: [
          {
            status: 'completed',
            last_watched_at: '2026-11-02T20:30:00Z',
            movie: { title: 'Heat', year: 1995, ids: { simkl: 5, tmdb: 949 } },
          },
        ],
      },
    };
    const queryClient = client();
    expect((await loadLogGaps(queryClient, film, ['trakt', 'simkl'], 'fresh')).gaps).toEqual([]);
    const plans = await planGapWrites(queryClient, {
      item: film,
      connected: ['trakt', 'simkl'],
      provider: 'trakt',
      gaps: [
        { missing: ['trakt'], sources: [{ provider: 'simkl', watchedAt: '2026-11-02T20:30:00Z' }] },
      ],
    });
    for (const plan of plans) expect((await writeLogPlan(queryClient, plan)).succeeded).toEqual([]);
    expect(posts).toEqual([]);
  }
});

test('a completed Simkl row with a partial episode list stays unknown', async () => {
  answers = {
    '/progress/watched': traktProgress({ 1: '2026-10-01T20:00:00Z', 2: '2026-10-02T20:00:00Z' }),
    '/sync/all-items': {
      shows: [
        {
          status: 'completed',
          watched_episodes_count: 9,
          show: { title: 'Severance', year: 2022, ids: { simkl: 9, tmdb: 95396 } },
          seasons: [{ number: 1, episodes: [{ number: 1, watched_at: '2026-10-01T20:00:00Z' }] }],
        },
      ],
    },
  };
  expect((await loadLogGaps(client(), show, ['trakt', 'simkl'], 'fresh')).gaps).toEqual([]);
});

test('same-time Serializd syncs keep one diary entry per episode', async () => {
  answers = {
    '/progress/watched': traktProgress({
      1: '2026-10-01T20:00:00Z',
      2: '2026-10-01T20:00:00Z',
      3: null,
    }),
    '/diary': { reviews: [], totalPages: 1 },
    watchedpage_v2: { items: [], totalPages: 1 },
    '/season/1': { seasonId: 5 },
    episode_log: {},
    reviews: {},
  };
  const queryClient = client();
  const found = await loadLogGaps(queryClient, show, ['trakt', 'serializd'], 'fresh');
  const plans = await planGapWrites(queryClient, {
    ...found,
    connected: ['trakt', 'serializd'],
    provider: 'serializd',
  });
  for (const plan of plans) await writeLogPlan(queryClient, plan);
  expect(
    posts
      .filter(({ body }) => body.backdate != null)
      .map(({ body }) => [body.episode_number, body.backdate]),
  ).toEqual([
    [1, '2026-10-01T20:00:00.000Z'],
    [2, '2026-10-01T20:00:00.000Z'],
  ]);
});

test('a later Simkl date group keeps its partial-success warning', async () => {
  answers = {
    '/sync/history': (_url: string, body: { shows: { watched_at?: string }[] }) =>
      body.shows.some((row) => row.watched_at === '2026-10-02T20:00:00Z')
        ? {
            not_found: {
              episodes: [
                { ids: { tmdb: 95396 }, seasons: [{ number: 1, episodes: [{ number: 3 }] }] },
              ],
            },
          }
        : { added: { episodes: 1 } },
  };
  const result = await logAdapters(client()).simkl!({
    item: show,
    episodes: [
      { season: 1, number: 1 },
      { season: 1, number: 2 },
      { season: 1, number: 3 },
    ],
    watchedAts: ['2026-10-01T20:00:00Z', '2026-10-02T20:00:00Z', '2026-10-02T20:00:00Z'],
  });
  expect(result.status).toBe('ok');
  expect(result.reason).toBeDefined();
});

test('season-plan reports keep warnings after a clean success', () => {
  const clean: ProviderWriteOutcome = { provider: 'simkl', status: 'ok' };
  const warning: ProviderWriteOutcome = {
    provider: 'simkl',
    status: 'ok',
    reason: 'One episode did not match',
  };
  const skipped: ProviderWriteOutcome = {
    provider: 'simkl',
    status: 'skipped',
    reason: 'No matching season',
  };
  const failed: ProviderWriteOutcome = {
    provider: 'simkl',
    status: 'error',
    message: 'Unavailable',
  };
  expect(worstWriteOutcome([clean, warning])).toEqual(warning);
  expect(worstWriteOutcome([clean, warning, skipped])).toEqual(skipped);
  expect(worstWriteOutcome([clean, warning, skipped, failed])).toEqual(failed);
});

test('a film with no Simkl write identity stays hidden', async () => {
  const { letterboxdDiaryQuery } = await import('@/state/queries/use-diary-feed');
  setProviderSession('letterboxd', { accessToken: '', username: 'fixture' });
  const queryClient = client();
  const slugOnly = {
    ...film,
    id: 'letterboxd-heat-1995',
    externalIds: { letterboxd: 'heat-1995' },
  };
  queryClient.setQueryData(letterboxdDiaryQuery().queryKey, [
    {
      id: 'watch-1',
      provider: 'letterboxd',
      item: slugOnly,
      watchedAt: '2026-11-02',
      rewatch: false,
    },
  ]);
  answers = { '/sync/all-items': {} };
  expect((await loadLogGaps(queryClient, slugOnly, ['letterboxd', 'simkl'])).gaps).toEqual([]);
});

test('a fresh Serializd check refetches its watched-show guard', async () => {
  const { serializdWatchedShowsQuery } = await import('@/state/queries/serializd');
  const queryClient = client();
  queryClient.setQueryData(serializdWatchedShowsQuery('tester').queryKey, []);
  let reads = 0;
  answers = {
    '/progress/watched': traktProgress({ 1: '2026-10-01T20:00:00Z' }),
    '/diary': { reviews: [], totalPages: 1 },
    watchedpage_v2: () => {
      reads += 1;
      return {
        items: [{ showId: 95396, showName: 'Severance', seasonIds: [5], dateAdded: '2026-10-01' }],
        totalPages: 1,
      };
    },
    '/season/1': { seasonId: 5 },
  };
  expect((await loadLogGaps(queryClient, show, ['trakt', 'serializd'], 'fresh')).gaps).toEqual([]);
  expect(reads).toBeGreaterThan(0);
});

test('all queued Simkl date groups settle before a failure is reported', async () => {
  let completed = 0;
  answers = {
    '/sync/history': (_url: string, body: { shows: unknown[] }) => {
      const first = completed === 0;
      completed += body.shows.length;
      return first ? new Response('', { status: 400 }) : { added: { episodes: 1 } };
    },
  };
  const result = logAdapters(client()).simkl!({
    item: show,
    episodes: [
      { season: 1, number: 1 },
      { season: 1, number: 2 },
    ],
    watchedAts: ['2026-10-01T20:00:00Z', '2026-10-02T20:00:00Z'],
  });
  await expect(result).rejects.toBeDefined();
  expect(completed).toBe(2);
});

test('refreshing one title does not refetch another retained gap query', async () => {
  const { logGapsItemKey } = await import('@/features/log-media/use-log-gaps');
  const queryClient = client();
  const calls = [0, 0];
  const observers = [film, show].map(
    (item, index) =>
      new QueryObserver(queryClient, {
        queryKey: [...logGapsItemKey(item), 'fixture'],
        queryFn: async () => {
          calls[index] += 1;
          return [];
        },
        staleTime: Infinity,
      }),
  );
  const unsubscribes = observers.map((observer) => observer.subscribe(() => {}));
  try {
    await Promise.all(observers.map((observer) => observer.refetch()));
    calls.fill(0);
    await queryClient.refetchQueries({ queryKey: logGapsItemKey(film), type: 'active' });
    expect(calls).toEqual([1, 0]);
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
  }
});

test('a Simkl planning film with a recorded watch stays hidden', async () => {
  answers = {
    '/sync/watched/movies': [watchedFilm],
    '/sync/all-items': {
      movies: [
        {
          status: 'plantowatch',
          last_watched_at: '2025-09-01T20:00:00Z',
          movie: { title: 'Heat', year: 1995, ids: { simkl: 5, tmdb: 949 } },
        },
      ],
    },
  };
  expect((await loadLogGaps(client(), film, ['trakt', 'simkl'], 'fresh')).gaps).toEqual([]);
});

test('AniList planning films with prior-watch evidence stay hidden', async () => {
  for (const history of [
    { progress: 1 },
    { repeat: 1 },
    { completedAt: { year: 2025, month: 9, day: 1 } },
  ]) {
    answers = {
      '/sync/watched/movies': [watchedFilm],
      graphql: {
        data: {
          Media: {
            type: 'ANIME',
            episodes: 1,
            mediaListEntry: {
              id: 1,
              status: 'PLANNING',
              progress: 0,
              repeat: 0,
              ...history,
            },
          },
        },
      },
    };
    const item = { ...film, externalIds: { ...film.externalIds, anilist: 7 } };
    expect((await loadLogGaps(client(), item, ['trakt', 'anilist'], 'fresh')).gaps).toEqual([]);
  }
});

test('AniList reset progress with prior completion evidence stays hidden', async () => {
  episodeMap = new Map([1, 2, 3].map((number) => [number, { season: 1, number }]));
  for (const history of [{ repeat: 1 }, { completedAt: { year: 2025, month: 9, day: 1 } }]) {
    answers = {
      '/progress/watched': traktProgress({ 2: '2026-10-01T20:00:00Z' }),
      graphql: {
        data: {
          Media: {
            type: 'ANIME',
            episodes: 3,
            mediaListEntry: {
              id: 1,
              status: 'CURRENT',
              progress: 1,
              repeat: 0,
              ...history,
            },
          },
        },
      },
    };
    const item: NormalizedMediaItem = {
      ...show,
      type: 'ANIME',
      externalIds: { ...show.externalIds, anilist: 7 },
    };
    expect((await loadLogGaps(client(), item, ['trakt', 'anilist'], 'fresh')).gaps).toEqual([]);
  }
});

test('a Simkl planning film with undated watch progress stays hidden', async () => {
  const item: NormalizedMediaItem = {
    ...film,
    type: 'ANIME',
    isFilm: true,
    externalIds: { ...film.externalIds, simkl: 9, anilist: 7 },
  };
  for (const progress of [
    { watched_episodes_count: 1 },
    { seasons: [{ number: 1, episodes: [{ number: 1 }] }] },
  ]) {
    answers = {
      '/sync/watched/movies': [watchedFilm],
      '/sync/all-items': {
        anime: [
          {
            status: 'plantowatch',
            anime_type: 'movie',
            ...progress,
            show: { title: 'Heat', year: 1995, ids: { simkl: 9 } },
          },
        ],
      },
    };
    expect((await loadLogGaps(client(), item, ['trakt', 'simkl'], 'fresh')).gaps).toEqual([]);
  }
});

test('a Serializd watched season hides gaps even when the diary has another episode', async () => {
  answers = {
    '/progress/watched': traktProgress({ 1: '2026-10-01T20:00:00Z', 2: '2026-10-02T20:00:00Z' }),
    '/diary': { reviews: [review(1, '2026-10-01T20:00:00Z')], totalPages: 1 },
    watchedpage_v2: {
      items: [{ showId: 95396, showName: 'Severance', seasonIds: [5], dateAdded: '2026-10-01' }],
      totalPages: 1,
    },
    '/season/1': { seasonId: 5 },
  };
  expect((await loadLogGaps(client(), show, ['trakt', 'serializd'], 'fresh')).gaps).toEqual([]);
});

test('a Serializd diary date fills another provider while the show is on the watched list', async () => {
  answers = {
    '/progress/watched': traktProgress({
      1: '2026-10-01T20:00:00Z',
      2: null,
      3: '2026-10-03T20:00:00Z',
    }),
    '/diary': { reviews: [review(2, '2026-10-02T20:00:00Z')], totalPages: 1 },
    watchedpage_v2: {
      items: [{ showId: 95396, showName: 'Severance', seasonIds: [5], dateAdded: '2026-10-02' }],
      totalPages: 1,
    },
    '/season/1': { seasonId: 5 },
  };
  expect((await loadLogGaps(client(), show, ['trakt', 'serializd'], 'fresh')).gaps).toEqual([
    {
      episode: { season: 1, number: 2 },
      missing: ['trakt'],
      sources: [{ provider: 'serializd', watchedAt: '2026-10-02T20:00:00Z' }],
    },
  ]);
});
