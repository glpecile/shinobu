import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { simklEpisodesOf } from '@/lib/providers/mapping/alignment';
import type { TokenStore } from '@/lib/providers/token-store';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import { cachedAlignment, simklAlignmentRead } from './alignment';
import { diaryPage, unbridgedFilmSlugs } from './diary/pages';
import type { CachedRead, MappingCache, ShinobuEnv } from './env';
import type { LogMediaVariables } from './log/fan-out';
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

test('the Letterboxd diary goes past RSS, and a challenge ends it at what was read', async () => {
  const diaryRow = (id: number, day: string) =>
    `<tr class="diary-entry-row" data-viewing-id="${id}"><td><a href="/gian/diary/films/for/2026/12/${day}/">1</a></td><td><div data-component-class="LazyPoster" data-item-name="Heat (1995)" data-item-slug="heat-1995"></div></td></tr>`;
  const rss =
    '<rss><item><guid>letterboxd-watch-9</guid><link>https://letterboxd.com/gian/film/heat-1995/</link><letterboxd:filmTitle>Heat</letterboxd:filmTitle><letterboxd:watchedDate>2026-12-25</letterboxd:watchedDate><tmdb:movieId>949</tmdb:movieId></item></rss>';
  const html = `${diaryRow(9, '25')}${diaryRow(8, '01')}<a class="next" href="/gian/diary/films/page/2/">Older</a>`;
  const read = async (page: number, platform: string, answer: () => Response, feed = rss) => {
    const requested: string[] = [];
    const { env } = fakeEnv({});
    const fetch = async (url: RequestInfo | URL) => {
      requested.push(String(url));
      return String(url).endsWith('/rss/') ? new Response(feed) : answer();
    };
    const { slices } = await Effect.runPromise(
      diaryPage(
        { ...env, platform, letterboxd: { fetch, username: 'gian' } },
        { letterboxd: page },
      ),
    );
    const { entries = [], ...rest } = slices.letterboxd ?? {};
    return { ids: entries.map(({ id }) => id.replace(/\D+/, '')), requested, ...rest };
  };
  const challenged = () => new Response('Just a moment...', { status: 403 });

  expect(await read(1, 'ios', () => new Response(html))).toMatchObject({
    ids: ['9', '9', '8'],
    next: 2,
    readTo: '2026-12-01',
  });
  const blocked = await read(1, 'android', challenged);
  expect(blocked).toMatchObject({ ids: ['9'], next: undefined });
  expect(blocked).not.toHaveProperty('error');
  for (const answer of [
    () => new Response('', { status: 500 }),
    () => new Response('', { status: 429 }),
    () => {
      throw new TypeError('Network request failed');
    },
  ]) {
    expect(await read(1, 'ios', answer)).toMatchObject({
      ids: ['9'],
      next: 1,
      error: expect.any(String),
    });
  }
  expect(await read(1, 'ios', () => new Response(html), 'bad feed')).toMatchObject({
    ids: ['9', '8'],
    next: 2,
  });
  expect(await read(1, 'android', challenged, 'bad feed')).toHaveProperty('error');
  const web = await read(1, 'web', () => new Response(html));
  expect(web).toMatchObject({ ids: ['9'], next: undefined });
  expect(web.requested).toEqual(['https://letterboxd.com/gian/rss/']);
  const later = await read(2, 'ios', challenged);
  expect(later).toMatchObject({ ids: [], next: undefined });
  expect(later).not.toHaveProperty('error');
  expect(await read(2, 'ios', () => new Response('', { status: 500 }))).toMatchObject({
    next: 2,
    error: expect.any(String),
  });
});

test('only a Letterboxd film that shares its day with differently named films needs its page read', () => {
  const letterboxd = (slug: string, title: string, day: string) => ({
    id: slug,
    provider: 'letterboxd' as const,
    watchedAt: day,
    dateOnly: true,
    item: { ...film, id: slug, title, externalIds: { letterboxd: slug } },
  });
  const trakt = {
    id: 'trakt-1',
    provider: 'trakt' as const,
    watchedAt: new Date(2026, 11, 25, 23, 30).toISOString(),
    item: film,
  };
  const heat = letterboxd('heat-1995', 'Heat', '2026-12-25');
  const renamed = letterboxd('fuego', 'Fuego', '2026-12-25');
  const otherDay = letterboxd('ronin', 'Ronin', '2026-12-24');
  expect(unbridgedFilmSlugs([trakt, heat, renamed, otherDay])).toEqual(['fuego']);
  expect(unbridgedFilmSlugs([heat, renamed, otherDay])).toEqual([]);
  const late = { ...trakt, watchedAt: new Date(2026, 10, 1, 23, 30).toISOString() };
  expect(unbridgedFilmSlugs([late, { ...renamed, watchedAt: '2026-11-01' }])).toEqual(['fuego']);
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
  expect(await slug(502, [])).toBe('ProviderBlockedError');
  expect(await slug(502, ['heat-1995', 'heat-1986'])).toBe('ProviderBlockedError');
  expect(await slug(502, ['../sign-in'])).toBe('ProviderBlockedError');
  expect(await slug(500, ['heat-1995'])).toBe('ProviderNetworkError');
  expect(await slug(404, ['heat-1995'])).toBeNull();
});

test('a combined Simkl release keeps its last-episode rule beside a special and with parts 8 hours apart', async () => {
  const ids = { simkl: 70, anilist: '8001' };
  const { env } = fakeEnv({
    'api.simkl.com/search/id': [{ type: 'anime', title: 'Two Parts', ids }],
    'api.simkl.com/anime/episodes/70': [
      { type: 'episode', episode: 1, date: '2026-12-31T00:00:00+09:00' },
      { type: 'special', episode: 1, date: '2027-02-01T00:00:00+09:00' },
    ],
    'api.simkl.com/tv/70': { type: 'anime', title: 'Two Parts', ids },
    'api.ani.zip': { episodes: { 1: { length: 50 } } },
    airingSchedule: {
      data: {
        Media: {
          episodes: 2,
          duration: 24,
          airingSchedule: {
            pageInfo: { hasNextPage: false },
            edges: ['2026-12-31T04:00:00Z', '2026-12-31T12:00:00Z'].map((at, index) => ({
              node: { episode: index + 1, airingAt: Date.parse(at) / 1000 },
            })),
          },
        },
      },
    },
  });
  const item: NormalizedMediaItem = { ...film, type: 'ANIME', externalIds: { anilist: 8001 } };
  const plan = (episode: number) =>
    Effect.runPromise(planLog(env, { item, entryEpisodes: [episode] }, ['simkl']));

  expect((await plan(1)).mappingSkips.get('simkl')).toContain('Log episode 2');
  const last = await plan(2);
  expect([...last.mappingSkips]).toEqual([]);
  expect(last.simklEntryEpisodes).toEqual([1]);

  const first = await Effect.runPromise(logMedia(env, { item, entryEpisodes: [1] }, ['simkl']));
  expect(first.outcomes).toMatchObject([
    { provider: 'simkl', status: 'skipped', unfinished: { anilist: [1, 2] } },
  ]);

  const fromSimkl = await Effect.runPromise(
    planLog(
      env,
      {
        item: { ...item, externalIds: { simkl: 70, anilist: 8001 } },
        entryEpisodes: [1],
        entryEpisodeSource: 'simkl',
      },
      ['anilist', 'simkl'],
    ),
  );
  expect([...fromSimkl.mappingSkips]).toEqual([]);
  expect(fromSimkl.variables.entryEpisodes).toEqual([1, 2]);
  expect(fromSimkl.simklEntryEpisodes).toEqual([1]);
});

const DAY_S = 86_400;
const PREMIERE = Date.parse('2025-04-02T15:00:00Z') / 1000;
const isoDay = (n: number) => new Date((PREMIERE + n * 7 * DAY_S) * 1000).toISOString();

/** An anime of 3 episodes that every list has. `shifted` adds an episode 0 to ani.zip. */
function animeEnv(table: 'aligned' | 'shifted' | 'missing') {
  const ids = { simkl: 70, anilist: '8001', mal: '9001' };
  const first = table === 'shifted' ? 0 : 1;
  const zip = (n: number) => ({
    seasonNumber: n === 0 ? 0 : 2,
    episodeNumber: n === 0 ? 1 : n,
    airDate: isoDay(n - first).slice(0, 10),
  });
  const mappings = { anilist_id: 8001, mal_id: 9001, thetvdb_id: 500, themoviedb_id: '600' };
  const numbers = [1, 2, 3].map((n) => n - 1 + first);
  return fakeEnv({
    'api.simkl.com/search/id': [{ type: 'anime', title: 'Anime', ids }],
    'api.simkl.com/anime/episodes/70': numbers
      .filter((n) => n > 0)
      .map((n) => ({ type: 'episode', episode: n, date: isoDay(n - first) })),
    'api.simkl.com/tv/70': { type: 'anime', title: 'Anime', ids },
    'api.ani.zip': {
      mappings,
      episodes: table === 'missing' ? {} : Object.fromEntries(numbers.map((n) => [n, zip(n)])),
    },
    airingSchedule: {
      data: {
        Media: {
          episodes: 3,
          duration: 24,
          airingSchedule: {
            pageInfo: { hasNextPage: false },
            edges: [0, 1, 2].map((n) => ({
              node: { episode: n + 1, airingAt: PREMIERE + n * 7 * DAY_S },
            })),
          },
        },
      },
    },
    mediaListEntry: { data: { Media: { type: 'ANIME', episodes: 3, mediaListEntry: null } } },
  });
}

const anime = (id: string): NormalizedMediaItem => ({
  ...film,
  id,
  title: 'Anime',
  type: 'ANIME',
  totalEpisodes: 3,
  externalIds: { anilist: 8001, mal: 9001, simkl: 70, tvdb: 500, tmdb: 600 },
});

test('the alignment of a normal episode reads one list, and later reads come from the cache', async () => {
  const count = async (table: 'aligned' | 'missing') => {
    const { env, requests } = animeEnv(table);
    const show = table === 'aligned' ? { show: { tmdb: 600 } } : {};
    const request = { anilist: 8001, through: 2, total: 3, simkl: true, ...show };
    const alignment = await Effect.runPromise(cachedAlignment(env, request));
    expect(simklEpisodesOf(alignment, [2])).toEqual({ episodes: [2] });
    const sent = requests.map(({ path }) => new URL(path).host).sort();
    await Effect.runPromise(cachedAlignment(env, { ...request, through: 3 }));
    return { sent, again: requests.length - sent.length };
  };
  expect(await count('aligned')).toEqual({ sent: ['api.ani.zip'], again: 0 });
  expect(await count('missing')).toEqual({
    sent: [
      'api.ani.zip',
      'api.simkl.com',
      'api.simkl.com',
      'api.simkl.com',
      'graphql.anilist.co',
    ],
    again: 0,
  });
});

test('a library entry finds its combined release through its own Simkl id and a one-row table', async () => {
  const at = '2026-12-31T04:00:00Z';
  const simklList = {
    'api.simkl.com/anime/episodes/70': [{ type: 'episode', episode: 1, date: at }],
  };
  const answers = {
    'api.ani.zip': { episodes: { 1: { seasonNumber: 1, episodeNumber: 1, length: 50 } } },
    airingSchedule: {
      data: {
        Media: {
          episodes: 2,
          duration: 24,
          airingSchedule: {
            pageInfo: { hasNextPage: false },
            edges: [1, 2].map((episode) => ({
              node: { episode, airingAt: Date.parse(at) / 1000 },
            })),
          },
        },
      },
    },
  };
  const read = async (served: Record<string, unknown>) => {
    const { env, requests } = fakeEnv(served);
    const { run, staleMs } = simklAlignmentRead(env, 8001, 2, 70);
    const alignment = await Effect.runPromise(run());
    const fresh = typeof staleMs === 'function' ? staleMs(alignment) : staleMs;
    return { rows: alignment.map((row) => row.anilist), fresh, requests };
  };
  const { rows, fresh, requests } = await read({ ...simklList, ...answers });
  expect(rows).toEqual([[1, 2]]);
  expect(fresh).toBeGreaterThan(0);
  expect(requests.some(({ path }) => path.includes('/search/id'))).toBe(false);
  expect(await read(answers)).toMatchObject({ rows: [[1], [2]], fresh: 0 });
});

test('a premiere with one Simkl episode links by date when ani.zip does not answer', async () => {
  const { env } = fakeEnv({
    'api.simkl.com/anime/episodes/70': [{ type: 'episode', episode: 1, date: isoDay(0) }],
    airingSchedule: {
      data: {
        Media: {
          episodes: 3,
          duration: 24,
          airingSchedule: {
            pageInfo: { hasNextPage: false },
            edges: [0, 1, 2].map((n) => ({
              node: { episode: n + 1, airingAt: PREMIERE + n * 7 * DAY_S },
            })),
          },
        },
      },
    },
  });
  const alignment = await Effect.runPromise(simklAlignmentRead(env, 8001, 3, 70).run());
  expect(simklEpisodesOf(alignment, [1])).toEqual({ episodes: [1] });
});

test('a release that can be combined has no Simkl link when its length cannot be read', async () => {
  const at = Date.parse('2026-12-31T04:00:00Z');
  const { env } = fakeEnv({
    'api.simkl.com/anime/episodes/70': [
      { type: 'episode', episode: 1, date: new Date(at).toISOString() },
    ],
    airingSchedule: {
      data: {
        Media: {
          episodes: 2,
          duration: 24,
          airingSchedule: {
            pageInfo: { hasNextPage: false },
            edges: [0, 8].map((hours, index) => ({
              node: { episode: index + 1, airingAt: at / 1000 + hours * 3600 },
            })),
          },
        },
      },
    },
  });
  const alignment = await Effect.runPromise(simklAlignmentRead(env, 8001, 2, 70).run());
  expect(simklEpisodesOf(alignment, [1])).toEqual({ unknown: 'no-simkl-match' });
});

test('a stored log of each older shape plans the same writes when it sends', async () => {
  const replay = async (
    table: 'aligned' | 'shifted' | 'missing',
    stored: Omit<LogMediaVariables, 'replay'>,
  ) => {
    const { env } = animeEnv(table);
    const variables = { ...JSON.parse(JSON.stringify(stored)), replay: 'r1' } as LogMediaVariables;
    const plan = await Effect.runPromise(planLog(env, variables, ['anilist', 'simkl']));
    const { entryEpisodes } = plan.variables;
    return {
      anilist: plan.mappingSkips.has('anilist') ? 'skip' : entryEpisodes,
      simkl: plan.mappingSkips.has('simkl') ? 'skip' : (plan.simklEntryEpisodes ?? entryEpisodes),
    };
  };

  const canonical = { item: anime('anilist-8001'), episode: { season: 2, number: 2 } };
  expect(await replay('aligned', canonical)).toEqual({ anilist: [2], simkl: [2] });
  expect(await replay('shifted', canonical)).toEqual({ anilist: [3], simkl: [2] });
  expect(await replay('missing', canonical)).toEqual({ anilist: 'skip', simkl: 'skip' });

  const batch = { item: canonical.item, episodes: [1, 2].map((n) => ({ season: 2, number: n })) };
  expect(await replay('aligned', batch)).toEqual({ anilist: [1, 2], simkl: [1, 2] });
  expect(await replay('shifted', batch)).toEqual({ anilist: [2, 3], simkl: [1, 2] });

  const entry = { item: anime('anilist-8001'), entryEpisodes: [2] };
  expect(await replay('aligned', entry)).toEqual({ anilist: [2], simkl: [2] });
  expect(await replay('shifted', entry)).toEqual({ anilist: [2], simkl: [1] });
  expect(await replay('missing', entry)).toEqual({ anilist: [2], simkl: [2] });

  const beforeSource = { item: anime('simkl-70'), entryEpisodes: [2] };
  expect(await replay('aligned', beforeSource)).toEqual({ anilist: [2], simkl: [2] });
  expect(await replay('shifted', beforeSource)).toEqual({ anilist: 'skip', simkl: 'skip' });
  expect(await replay('missing', beforeSource)).toEqual({ anilist: 'skip', simkl: 'skip' });

  const fromSimkl = { ...beforeSource, entryEpisodeSource: 'simkl' as const };
  expect(await replay('aligned', fromSimkl)).toEqual({ anilist: [2], simkl: [2] });
  expect(await replay('shifted', fromSimkl)).toEqual({ anilist: [3], simkl: [2] });
  expect(await replay('missing', fromSimkl)).toEqual({ anilist: [2], simkl: [2] });
});
