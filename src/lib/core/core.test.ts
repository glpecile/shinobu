import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { TokenStore } from '@/lib/providers/token-store';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import { diaryPage } from './diary/pages';
import type { CachedRead, MappingCache, ShinobuEnv } from './env';
import { logMedia, planLog } from './log/plan';
import { letterboxdSlugRead } from './reads';
import { setTrackingStatus } from './tracking-status';
import { upNextInputs } from './up-next/inputs';
import { watchlistInputs } from './watchlist/inputs';
import { unwatchlistMedia, watchlistMedia } from './watchlist/writes';

interface Request {
  path: string;
  body: any;
}

function memoryCache(): MappingCache {
  const answers = new Map<string, unknown>();
  const getOrFetch = <A>(read: CachedRead<A>): Effect.Effect<A, unknown> =>
    Effect.suspend(() => {
      const key = JSON.stringify(read.key);
      if (answers.has(key) && read.staleMs !== 0) return Effect.succeed(answers.get(key) as A);
      return Effect.tap(read.run(), (answer) => Effect.sync(() => answers.set(key, answer)));
    });
  return {
    getOrFetch,
    getOrFetchPages: (read) =>
      Effect.map(getOrFetch({ key: read.key, run: () => read.page(1) }), (page) => [page]),
    peek: <A>(key: readonly unknown[]) => answers.get(JSON.stringify(key)) as A | undefined,
  };
}

function signedIn(): TokenStore {
  return {
    get: () => ({ accessToken: 'token', refreshToken: 'refresh', expiresAt: Infinity }),
    set() {},
    clear() {},
  };
}

function fakeEnv(answers: Record<string, unknown>) {
  const requests: Request[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = init?.body == null ? undefined : JSON.parse(String(init.body));
    requests.push({ path, body });
    const key = Object.keys(answers).find(
      (fragment) => path.includes(fragment) || body?.query?.includes(fragment) === true,
    );
    return key == null ? new Response('', { status: 500 }) : Response.json(answers[key]);
  };
  const env: ShinobuEnv = {
    http: fetch,
    trakt: {
      fetch,
      tokens: signedIn(),
      clientId: 'trakt',
      clientSecret: 'secret',
      refreshLock: (run) => run(),
    },
    anilist: { fetch, tokens: signedIn() },
    simkl: { fetch, tokens: signedIn(), clientId: 'simkl' },
    letterboxd: { fetch, username: null },
    serializd: { fetch, baseUrl: 'https://serializd.test', session: null },
    hardcover: {
      fetch,
      tokens: signedIn(),
      clientId: 'hardcover',
      refreshLock: (run) => run(),
    },
    tmdb: { fetch, token: '' },
    cache: memoryCache(),
    platform: 'node',
    letterboxdUserscript: () => false,
    anilistRevision: () => 0,
    loadedDiary: () => [],
  };
  return { env, requests };
}

const film: NormalizedMediaItem = {
  id: 'tmdb-movie-949',
  title: 'Heat',
  year: 1995,
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { trakt: 2, tmdb: 949, imdb: 'tt0113277' },
};
const BOTH: readonly ProviderId[] = ['trakt', 'simkl'];
const traktFilm = {
  plays: 1,
  last_watched_at: '2026-11-02T20:30:00.000Z',
  last_updated_at: '2026-11-02T20:30:00.000Z',
  movie: { title: 'Heat', year: 1995, ids: { trakt: 2, tmdb: 949, imdb: 'tt0113277' } },
};
const traktAdded = {
  added: { movies: 1, shows: 0, episodes: 0 },
  existing: { movies: 0, shows: 0 },
  not_found: { movies: [], shows: [], seasons: [], episodes: [] },
};
const simklAdded = { added: { movies: 1, shows: 0, episodes: 0 }, not_found: {} };
const animeFilm: NormalizedMediaItem = {
  ...film,
  type: 'ANIME',
  isFilm: true,
  externalIds: { ...film.externalIds, anilist: 9 },
};
const notOnAniList = { data: { Media: { type: 'ANIME', episodes: 1, mediaListEntry: null } } };
const saved = { data: { SaveMediaListEntry: { id: 1 } } };

test('logMedia writes one film to each provider and names each request it sends', async () => {
  const { env, requests } = fakeEnv({
    'watched/movies': [],
    'api.trakt.tv/sync/history': traktAdded,
    'api.simkl.com/sync/history': simklAdded,
  });
  const report = await Effect.runPromise(logMedia(env, { item: film }, BOTH));

  expect(report).toMatchObject({ succeeded: ['trakt', 'simkl'], failed: [], skipped: [] });
  const sent = requests.filter(({ body }) => body != null);
  expect(sent.map(({ path }) => new URL(path).host)).toEqual(['api.trakt.tv', 'api.simkl.com']);
  expect(sent[0].body.movies).toEqual([{ ids: film.externalIds }]);
});

test('a headless host treats Letterboxd as manual without blocking other writes', async () => {
  const { env, requests } = fakeEnv({
    'watched/movies': [],
    'api.trakt.tv/sync/history': traktAdded,
    'api.trakt.tv/sync/watchlist': traktAdded,
  });
  const item = { ...film, externalIds: { ...film.externalIds, letterboxd: 'heat-1995' } };
  const connected = ['trakt', 'letterboxd'] as const;

  const log = await Effect.runPromise(logMedia(env, { item }, connected));
  expect(log).toMatchObject({ succeeded: ['trakt'], failed: [] });
  expect(log.outcomes.map(({ provider }) => provider)).toEqual(['trakt']);

  const add = await Effect.runPromise(watchlistMedia(env, item, connected));
  expect(add).toMatchObject({ succeeded: ['trakt'], failed: [], manual: ['letterboxd'] });

  const remove = await Effect.runPromise(
    unwatchlistMedia(env, { id: item.id, item, sources: ['letterboxd'], sourceIds: [] }, [
      'letterboxd',
    ]),
  );
  expect(remove).toMatchObject({ succeeded: [], failed: [], manual: ['letterboxd'] });
  expect(requests.every(({ path }) => new URL(path).host === 'api.trakt.tv')).toBe(true);
});

test('a provider that already has the watch is skipped, and the others still get it', async () => {
  const { env, requests } = fakeEnv({
    'watched/movies': [traktFilm],
    mutation: saved,
    mediaListEntry: notOnAniList,
  });
  const connected: ProviderId[] = ['trakt', 'anilist'];
  const plan = await Effect.runPromise(planLog(env, { item: animeFilm }, connected));
  expect(plan).toMatchObject({ skipped: ['trakt'], writeTargets: ['anilist'], rewatch: false });
  expect(requests.some(({ body }) => body?.query?.includes('mutation'))).toBe(false);

  const report = await Effect.runPromise(logMedia(env, { item: animeFilm }, connected));
  expect(report.outcomes).toEqual([
    { provider: 'trakt', status: 'skipped' },
    { provider: 'anilist', status: 'ok' },
  ]);
  expect(report.skipped).toEqual(['trakt']);
  expect(requests.some(({ path }) => path.includes('trakt.tv/sync/history'))).toBe(false);
});

test('a write with no provider to take it fails and sends nothing', async () => {
  const { env, requests } = fakeEnv({});
  const writes = [
    logMedia(env, { item: film }, []),
    watchlistMedia(env, film, []),
    unwatchlistMedia(env, { id: film.id, item: film, sources: [], sourceIds: [] }, []),
    setTrackingStatus(env, film, [], { status: 'paused', providers: [] }),
  ];
  for (const write of writes) {
    expect(await Effect.runPromise(Effect.flip(write))).toEqual(
      expect.objectContaining({ message: expect.stringContaining('No connected provider can') }),
    );
  }
  expect(requests).toEqual([]);
});

test('one failed provider costs only its own part of a watchlist write or a gather', async () => {
  const { env } = fakeEnv({
    'api.trakt.tv/sync/watchlist': traktAdded,
  });
  expect(await Effect.runPromise(watchlistMedia(env, film, BOTH))).toMatchObject({
    succeeded: ['trakt'],
    failed: ['simkl'],
  });

  const reads = fakeEnv({ 'sync/watchlist': [], 'calendars/my': [], 'sync/watched/shows': [] });
  const watchlist = await Effect.runPromise(watchlistInputs(reads.env, BOTH));
  expect(watchlist.errors.map(({ provider }) => provider)).toEqual(['simkl']);
  const upNext = await Effect.runPromise(upNextInputs(reads.env, ['trakt', 'anilist']));
  expect(upNext.errors.map(({ provider }) => provider)).toEqual(['anilist']);
});

test('a diary page reads each provider and settles the one that fails', async () => {
  const { env } = fakeEnv({ 'trakt.tv/sync/history': [] });
  const page = await Effect.runPromise(diaryPage(env, { trakt: 1, simkl: 1 }));
  expect(page.slices.trakt).toEqual({ entries: [], next: undefined });
  expect(page.slices.simkl?.error).toBeDefined();
});

test('a challenged slug read asks Wikidata, and never reports the film as missing', async () => {
  const slug = (status: number, rows: readonly string[]) => {
    const { env } = fakeEnv({});
    return Effect.runPromise(
      letterboxdSlugRead(
        {
          ...env,
          letterboxd: { ...env.letterboxd, fetch: async () => new Response('', { status }) },
          http: async (url) => {
            expect(new URL(String(url)).searchParams.get('query')).toContain('wdt:P4947 "949"');
            const bindings = rows.map((value) => ({ slug: { value } }));
            return Response.json({ results: { bindings } });
          },
        },
        949,
      )
        .run()
        .pipe(Effect.catch((error) => Effect.succeed(error._tag))),
    );
  };

  expect(await slug(403, ['heat-1995'])).toBe('heat-1995');
  expect(await slug(502, ['heat-1995'])).toBe('heat-1995');
  expect(await slug(502, [])).toBe('ProviderNetworkError');
  expect(await slug(502, ['heat-1995', 'heat-1986'])).toBe('ProviderNetworkError');
  expect(await slug(502, ['../sign-in'])).toBe('ProviderNetworkError');
  expect(await slug(500, ['heat-1995'])).toBe('ProviderNetworkError');
  expect(await slug(404, ['heat-1995'])).toBeNull();
});
