import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { normalizeAllItems } from '@/lib/providers/simkl/normalize';
import { simklEpisodeIsWatched } from '@/lib/providers/simkl/episode-state';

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
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const {
  fetchSimklLibrary,
  findLibraryEntry,
  findLibraryEpisodeState,
  findLibraryProgress,
  simklDeps,
  simklQueryKeys,
} = await import('./simkl');
const { clearProviderClientId, setProviderClientId } = await import('@/state/session/tokens');

// bun loads .env files — pin the env id per test so precedence is deterministic.
const ORIGINAL_SIMKL_ENV = process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID;

beforeEach(() => {
  store.clear();
  process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = ORIGINAL_SIMKL_ENV;
});

describe('simklDeps (plan 0034 U5)', () => {
  test('the bundled id wins over an id entered in the app, which may be a V1 id', () => {
    process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = 'env-client-id';
    setProviderClientId('simkl', 'entered-client-id');
    expect(simklDeps().clientId).toBe('env-client-id');
    process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = '';
    expect(simklDeps().clientId).toBe('entered-client-id');
    clearProviderClientId('simkl');
  });
});

const item = (
  id: string,
  type: 'MOVIE' | 'TV' | 'ANIME',
  ids: { simkl?: number; tmdb?: number; mal?: number; anilist?: number },
  extra: Record<string, unknown> = {},
) =>
  ({
    id,
    title: id,
    type,
    currentProgress: 1,
    progressUnit: 'episode',
    lastUpdated: '2026-05-22T21:00:00Z',
    externalIds: ids,
    ...extra,
  }) as never;

const entry = (
  id: string,
  type: 'MOVIE' | 'TV' | 'ANIME',
  ids: { simkl?: number; tmdb?: number; mal?: number; anilist?: number },
  extra: Record<string, unknown> = {},
) =>
  ({
    item: item(id, type, ids, extra),
    status: 'completed',
    lastWatchedAt: '2026-05-22T21:00:00Z',
    watchedKeys: new Set<string>(),
    watchedEpisodes: [],
  }) as never;

const library = (over: Record<string, unknown>) =>
  ({ shows: [], movies: [], anime: [], ...over }) as never;

test('a library read that two logs cancel reads the library again', async () => {
  const client = new QueryClient();
  const queryKey = simklQueryKeys.allItems();
  const before = new Promise<never>(() => {});
  const after = { shows: [], movies: [], anime: [] };
  const queryFn = mock()
    .mockReturnValueOnce(before)
    .mockReturnValueOnce(before)
    .mockResolvedValueOnce(after);
  const read = fetchSimklLibrary(client, { queryKey, queryFn });
  await client.cancelQueries({ queryKey }, { silent: true });
  await Bun.sleep(0);
  await client.cancelQueries({ queryKey }, { silent: true });
  expect(await read).toEqual(after);
  client.clear();
});

describe('findLibraryEntry', () => {
  test('two lookups on one snapshot build one index', () => {
    let reads = 0;
    const movies = [entry('simkl-1', 'MOVIE', { simkl: 1, tmdb: 42 })];
    const snapshot = {
      shows: [],
      anime: [],
      get movies() {
        reads++;
        return movies;
      },
    } as never;
    findLibraryEntry(snapshot, item('a', 'MOVIE', { tmdb: 42 }));
    findLibraryEntry(snapshot, item('b', 'MOVIE', { tmdb: 43 }));
    expect(reads).toBe(1);
  });

  test('a movie is found in the movies bucket', () => {
    const found = findLibraryEntry(
      library({ movies: [entry('simkl-1', 'MOVIE', { simkl: 1, tmdb: 42 })] }),
      item('subject', 'MOVIE', { tmdb: 42 }),
    );
    expect(found?.item.id).toBe('simkl-1');
  });

  test('a TV item never cross-matches a movie sharing its TMDB id', () => {
    expect(
      findLibraryEntry(
        library({ movies: [entry('simkl-1', 'MOVIE', { tmdb: 42 })] }),
        item('subject', 'TV', { tmdb: 42 }),
      ),
    ).toBeNull();
  });

  test('an anime film is found in the anime bucket, not movies', () => {
    const film = entry('simkl-9', 'ANIME', { simkl: 9, tmdb: 42 }, { isFilm: true });
    const films = library({
      movies: [entry('simkl-8', 'MOVIE', { simkl: 8, tmdb: 42 })],
      anime: [film],
    });
    const found = findLibraryEntry(
      films,
      item('subject', 'ANIME', { simkl: 9, tmdb: 42 }, { isFilm: true }),
    );
    expect(found?.item.id).toBe('simkl-9');
    expect(findLibraryEntry(library({ anime: [film] }), item('film', 'MOVIE', { tmdb: 42 }))).toBe(
      film,
    );
  });

  test('an anime season never matches a sibling season sharing its TMDB id', () => {
    const seasons = library({
      anime: [
        entry('simkl-1', 'ANIME', { simkl: 1, tmdb: 42 }),
        entry('simkl-2', 'ANIME', { simkl: 2, tmdb: 42 }),
      ],
    });
    expect(findLibraryEntry(seasons, item('s3', 'ANIME', { simkl: 3, tmdb: 42 }))).toBeNull();
    expect(findLibraryEntry(seasons, item('s3', 'ANIME', { tmdb: 42 }))).toBeNull();
    expect(findLibraryEntry(seasons, item('s2', 'ANIME', { simkl: 2, tmdb: 42 }))?.item.id).toBe(
      'simkl-2',
    );
  });

  test('an anime season matches its AniList or MAL id', () => {
    const season = entry('simkl-2', 'ANIME', { simkl: 2, anilist: 20, mal: 30 });
    const seasons = library({ anime: [season] });
    expect(findLibraryEntry(seasons, item('a', 'ANIME', { anilist: 20 }))).toBe(season);
    expect(findLibraryEntry(seasons, item('m', 'ANIME', { mal: 30 }))).toBe(season);
  });

  test('ordinary shows prefer an exact ID before TMDB fallback and keep completed aired marks', () => {
    const first = entry('simkl-1', 'TV', { simkl: 1, tmdb: 42 });
    const second = entry('simkl-2', 'TV', { simkl: 2, tmdb: 42 });
    const shows = library({ shows: [first, second] });
    expect(findLibraryEntry(shows, item('tv', 'TV', { simkl: 2, tmdb: 42 }))).toBe(second);
    expect(findLibraryEntry(shows, item('tv', 'TV', { tmdb: 42 }))).toBe(first);
    const state = findLibraryEpisodeState(shows, item('tv', 'TV', { tmdb: 42 }));
    expect(simklEpisodeIsWatched(state, 2, 11, '2020-01-01')).toBe(true);
    expect(simklEpisodeIsWatched(state, 2, 12, '2999-01-01')).toBe(false);
  });
});

describe('canonical Simkl episode state', () => {
  test('TV progress combines completed anime cours while a cour page keeps its own count', () => {
    const snapshot = normalizeAllItems(
      {
        anime: [
          {
            status: 'completed',
            watched_episodes_count: 12,
            show: { title: 'You and I Are Polar Opposites', ids: { simkl: 1, tmdb: 42 } },
          },
          {
            status: 'completed',
            watched_episodes_count: 12,
            show: { title: 'You and I Are Polar Opposites Part 2', ids: { simkl: 2, tmdb: 42 } },
          },
          {
            status: 'completed',
            anime_type: 'movie',
            watched_episodes_count: 1,
            show: { title: 'Unrelated film', ids: { simkl: 3, tmdb: 42 } },
          },
        ],
      },
      '2026-09-30T00:00:00Z',
    );
    expect(findLibraryProgress(snapshot, item('show', 'TV', { simkl: 1, tmdb: 42 }))).toBe(24);
    expect(findLibraryProgress(snapshot, item('cour', 'ANIME', { simkl: 1, tmdb: 42 }))).toBe(12);
    expect(findLibraryProgress(snapshot, item('unknown', 'TV', { tmdb: 99 }))).toBeNull();
    const withParallel = {
      ...snapshot,
      shows: [
        ...snapshot.shows,
        normalizeAllItems(
          {
            shows: [
              {
                status: 'completed',
                watched_episodes_count: 24,
                show: { title: 'Parallel TV entry', ids: { simkl: 4, tmdb: 42 } },
              },
            ],
          },
          '2026-09-30T00:00:00Z',
        ).shows[0]!,
      ],
    };
    expect(findLibraryProgress(withParallel, item('show', 'TV', { tmdb: 42 }))).toBe(24);
  });

  test('Saga of Tanya the Evil S2E11 stays unwatched when only season 1 is complete', () => {
    const snapshot = normalizeAllItems(
      {
        anime: [
          {
            status: 'completed',
            mapped_tvdb_seasons: [1],
            watched_episodes_count: 12,
            show: { title: 'Youjo Senki', ids: { simkl: 555226, tmdb: 69346 } },
          },
          {
            status: 'watching',
            mapped_tvdb_seasons: [2],
            show: { title: 'Youjo Senki II', ids: { simkl: 1670325, tmdb: 69346 } },
            seasons: [
              {
                number: 1,
                episodes: [
                  {
                    number: 1,
                    tvdb: { season: 2, episode: 1 },
                    watched_at: '2026-09-01T00:00:00Z',
                  },
                  { number: 11 },
                ],
              },
            ],
          },
          {
            status: 'completed',
            mapped_tvdb_seasons: [0],
            show: { title: 'ONA', ids: { simkl: 3, tmdb: 69346 } },
          },
          {
            status: 'completed',
            anime_type: 'movie',
            mapped_tvdb_seasons: [2],
            show: { title: 'Unrelated film ID collision', ids: { simkl: 4, tmdb: 69346 } },
          },
        ],
      },
      '2026-09-27T00:00:00Z',
    );
    for (const ids of [{ tmdb: 69346 }, { tmdb: 69346, simkl: 555226 }]) {
      const state = findLibraryEpisodeState(snapshot, item('tanya', 'TV', ids));
      expect(simklEpisodeIsWatched(state, 1, 11, '2017-01-01')).toBe(true);
      expect(simklEpisodeIsWatched(state, 2, 11, '2026-09-01')).toBe(false);
      expect(simklEpisodeIsWatched(state, 2, 1, '2026-09-01')).toBe(true);
      expect(state?.watchedEpisodes).toEqual([
        { season: 2, number: 1, watchedAt: '2026-09-01T00:00:00Z' },
      ]);
      expect(simklEpisodeIsWatched(state, 1, 13, '2999-01-01')).toBe(false);
    }
    const cour = findLibraryEpisodeState(
      snapshot,
      item('cour', 'ANIME', { simkl: 1670325, tmdb: 69346 }),
    );
    expect(simklEpisodeIsWatched(cour, 1, 11, '2017-01-01')).toBe(false);
  });

  test('unmapped completed anime cannot imply a whole show, and overlapping incomplete cours block season inference', () => {
    const snapshot = normalizeAllItems(
      {
        anime: [
          { status: 'completed', show: { title: 'Unmapped', ids: { simkl: 1, tmdb: 42 } } },
          {
            status: 'completed',
            mapped_tvdb_seasons: [2],
            show: { title: 'Part 1', ids: { simkl: 2, tmdb: 42 } },
          },
          {
            status: 'watching',
            mapped_tvdb_seasons: [2],
            show: { title: 'Part 2', ids: { simkl: 3, tmdb: 42 } },
            seasons: [{ number: 1, episodes: [{ number: 1, tvdb: { season: 2, episode: 13 } }] }],
          },
        ],
      },
      '2026-09-27T00:00:00Z',
    );
    const state = findLibraryEpisodeState(snapshot, item('show', 'TV', { tmdb: 42 }));
    expect(simklEpisodeIsWatched(state, 1, 1, '2020-01-01')).toBe(false);
    expect(simklEpisodeIsWatched(state, 2, 14, '2020-01-01')).toBe(false);
    expect(simklEpisodeIsWatched(state, 2, 13, '2020-01-01')).toBe(true);
    expect(state?.watchedKeys.has('1-1')).toBe(false);
  });
});
