import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { AniZipEpisodeMap } from '@/lib/providers/mapping/anizip';
import type { NormalizedMediaItem } from '@/types/media';
import type { SimklDeps } from './deps';
import {
  addToSimklWatchlist,
  logToSimkl,
  removeFromSimklWatchlist,
  setSimklTrackingStatus,
  editSimklDate,
} from './writes';
import type { SimklLibraryEntry } from './normalize';

interface RecordedCall {
  url: URL;
  init?: RequestInit;
}

function makeDeps(handler: (url: string, init?: RequestInit) => Response): {
  deps: SimklDeps;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const deps: SimklDeps = {
    clientId: 'cid-1',
    fetch: async (input, init) => {
      calls.push({ url: new URL(String(input)), init });
      return handler(String(input), init);
    },
    tokens: {
      get: () => ({ accessToken: 'tok-1', refreshToken: 'rt-1' }),
      set: () => {},
      clear: () => {},
    },
  };
  return { deps, calls };
}

function item(overrides: Partial<NormalizedMediaItem>): NormalizedMediaItem {
  return {
    id: 'test-1',
    title: 'Test Item',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-31T00:00:00.000Z',
    externalIds: {},
    ...overrides,
  };
}

const movie = item({
  id: 'tmdb-603',
  title: 'The Matrix',
  externalIds: { tmdb: 603, imdb: 'tt0133093' },
});

const show = item({
  id: 'tmdb-1396',
  title: 'Breaking Bad',
  type: 'TV',
  externalIds: { tmdb: 1396 },
});

const anime = item({
  id: 'anilist-101922',
  title: 'Demon Slayer',
  type: 'ANIME',
  externalIds: { anilist: 101922, mal: 38000 },
});

const animeFilm = item({
  id: 'anilist-21519',
  title: 'Your Name.',
  type: 'ANIME',
  isFilm: true,
  externalIds: { anilist: 21519, mal: 32281, tmdb: 372058 },
});

function okHistoryResponse(): Response {
  return Response.json({
    added: { movies: 1, shows: 1, episodes: 2 },
    not_found: { movies: [], shows: [], episodes: [] },
  });
}

function requestBody(call: RecordedCall): Record<string, unknown> {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
}

function okAddToListResponse(): Response {
  return Response.json({
    added: { movies: [{ to: 'plantowatch', ids: { simkl: 1 } }], shows: [] },
    not_found: { movies: [], shows: [] },
  });
}

function okRemoveResponse(): Response {
  return Response.json({
    deleted: { movies: 1, shows: 0, episodes: 0 },
    not_found: { movies: [], shows: [] },
  });
}

const oneEpisodeMissed = () =>
  Response.json(
    {
      added: { movies: 0, shows: 0, episodes: 1 },
      not_found: {
        movies: [],
        shows: [],
        episodes: [
          {
            ids: { tmdb: 1396 },
            seasons: [{ number: 1, episodes: [{ number: 2 }] }],
            rating: null,
          },
        ],
      },
    },
    { status: 201 },
  );

describe('logToSimkl', () => {
  test('a batch is one POST that routes movies, seasons, folded shows, simkl ids and anime films to their arrays', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const results = await Effect.runPromise(
      logToSimkl(deps, [
        { item: movie },
        { item: show, episodes: [{ season: 1, number: 2 }] },
        { item: anime, entryEpisodes: [3] },
      ]),
    );
    expect(results).toEqual([{ status: 'ok' }, { status: 'ok' }, { status: 'ok' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe('/sync/history');
    expect(calls[0]!.init?.method).toBe('POST');
    const mixed = requestBody(calls[0]!);
    expect(mixed.movies).toHaveLength(1);
    expect(mixed.shows).toHaveLength(1);
    expect(mixed.anime).toHaveLength(1);

    await Effect.runPromise(
      logToSimkl(deps, [
        {
          item: show,
          episodes: [
            { season: 1, number: 1 },
            { season: 1, number: 2 },
            { season: 2, number: 1 },
          ],
        },
      ]),
    );
    const seasons = requestBody(calls[1]!);
    expect(seasons.shows).toEqual([
      {
        ids: { tmdb: 1396 },
        seasons: [
          { number: 1, episodes: [{ number: 1 }, { number: 2 }] },
          { number: 2, episodes: [{ number: 1 }] },
        ],
      },
    ]);
    expect(seasons.movies).toBeUndefined();
    expect(seasons.anime).toBeUndefined();

    await Effect.runPromise(
      logToSimkl(deps, [
        { item: show, episode: { season: 1, number: 3 } },
        { item: show, episode: { season: 2, number: 1 } },
        { item: show, episode: { season: 1, number: 4 } },
        { item: show, episode: { season: 2, number: 2 }, watchedAt: '2026-09-01T00:00:00.000Z' },
      ]),
    );
    expect(requestBody(calls[2]!).shows).toEqual([
      {
        ids: { tmdb: 1396 },
        seasons: [
          { number: 1, episodes: [{ number: 3 }, { number: 4 }] },
          { number: 2, episodes: [{ number: 1 }] },
        ],
      },
      {
        ids: { tmdb: 1396 },
        seasons: [{ number: 2, episodes: [{ number: 2 }] }],
        watched_at: '2026-09-01T00:00:00.000Z',
      },
    ]);

    const withSimklId = item({
      ...movie,
      externalIds: { simkl: 472214, tmdb: 603, imdb: 'tt0133093' },
    });
    await Effect.runPromise(logToSimkl(deps, [{ item: withSimklId }]));
    expect((requestBody(calls[3]!).movies as Array<{ ids: unknown }>)[0]!.ids).toEqual({
      simkl: 472214,
    });

    await Effect.runPromise(
      logToSimkl(deps, [{ item: animeFilm, watchedAt: '2026-07-30T21:00:00.000Z' }]),
    );
    const film = requestBody(calls[4]!);
    expect(film.movies).toBeUndefined();
    expect(film.anime).toEqual([{ ids: { mal: 32281 }, watched_at: '2026-07-30T21:00:00.000Z' }]);
  });

  test('anime episodes pass AniDB numbers through, remap canonical ones via ani.zip, and skip without a full mapping', async () => {
    const episodeMap: AniZipEpisodeMap = new Map([
      [14, { season: 2, number: 2, absolute: 14 }],
      [15, { season: 2, number: 3, absolute: 15 }],
    ]);
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    await Effect.runPromise(logToSimkl(deps, [{ item: anime, entryEpisodes: [3, 4] }]));
    const passthrough = requestBody(calls[0]!);
    expect(passthrough.anime).toEqual([
      {
        ids: { mal: 38000 },
        seasons: [{ number: 1, episodes: [{ number: 3 }, { number: 4 }] }],
      },
    ]);
    expect(passthrough.shows).toBeUndefined();

    await Effect.runPromise(
      logToSimkl(deps, [{ item: anime, episodes: [{ season: 2, number: 3 }], episodeMap }]),
    );
    expect(requestBody(calls[1]!).anime).toEqual([
      {
        ids: { mal: 38000 },
        seasons: [{ number: 1, episodes: [{ number: 15 }] }],
      },
    ]);

    const [unmapped] = await Effect.runPromise(
      logToSimkl(deps, [{ item: anime, episodes: [{ season: 2, number: 3 }] }]),
    );
    expect(unmapped!.status).toBe('skipped');
    if (unmapped!.status === 'skipped') {
      expect(unmapped!.reason).toContain('ani.zip');
    }

    const [partial] = await Effect.runPromise(
      logToSimkl(deps, [
        {
          item: anime,
          episodes: [
            { season: 2, number: 3 },
            { season: 2, number: 9 },
          ],
          episodeMap: new Map([[15, { season: 2, number: 3 }]]),
        },
      ]),
    );
    expect(partial!.status).toBe('skipped');
    expect(calls).toHaveLength(2);
  });

  test('a missing session fails and an id-less entry skips, both before any request', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const [skipped] = await Effect.runPromise(
      logToSimkl(deps, [{ item: item({ title: 'Unidentified', externalIds: {} }) }]),
    );
    expect(skipped!.status).toBe('skipped');

    deps.tokens.get = () => null;
    const error = await Effect.runPromise(Effect.flip(logToSimkl(deps, [{ item: movie }])));
    expect(error._tag).toBe('ProviderAuthError');
    expect(calls).toHaveLength(0);
  });

  test('a not_found skip lands only on the entry it names', async () => {
    const episodeMiss = makeDeps(() =>
      Response.json({
        added: { movies: 0, shows: 0, episodes: 0 },
        not_found: {
          movies: [],
          shows: [],
          episodes: [{ ids: { tmdb: 1396 }, seasons: [{ number: 99, episodes: [{ number: 1 }] }] }],
        },
      }),
    );
    const [episodeResult] = await Effect.runPromise(
      logToSimkl(episodeMiss.deps, [{ item: show, episodes: [{ season: 99, number: 1 }] }]),
    );
    expect(episodeResult!.status).toBe('skipped');
    if (episodeResult!.status === 'skipped') {
      expect(episodeResult!.reason).toContain('match');
    }

    const showMiss = makeDeps(() =>
      Response.json({
        added: { movies: 1, shows: 0, episodes: 0 },
        not_found: { movies: [], shows: [{ ids: { tmdb: 1396 } }], episodes: [] },
      }),
    );
    expect(
      await Effect.runPromise(
        logToSimkl(showMiss.deps, [
          { item: item({ externalIds: { tmdb: 1396 } }) },
          { item: show, episodes: [{ season: 1, number: 2 }] },
          { item: item({ title: 'Unidentified', externalIds: {} }) },
        ]),
      ),
    ).toEqual([
      { status: 'ok' },
      { status: 'skipped', reason: expect.stringContaining('could not match') },
      { status: 'skipped', reason: expect.stringContaining('no Simkl-resolvable id') },
    ]);

    const namedAndUnnamed = makeDeps(() =>
      Response.json({
        not_found: { movies: [{ ids: { tmdb: 1396 } }], seasons: [{ ids: { tmdb: 1396 } }] },
      }),
    );
    const named = await Effect.runPromise(
      logToSimkl(namedAndUnnamed.deps, [
        { item: item({ externalIds: { tmdb: 1396 } }) },
        { item: show, episode: { season: 99, number: 1 } },
      ]),
    );
    expect(named.map((result) => result.status)).toEqual(['skipped', 'skipped']);

    const cour = (anilist: number) => item({ type: 'ANIME', externalIds: { anilist, tmdb: 100 } });
    const sharedId = makeDeps(() =>
      Response.json({ not_found: { shows: [{ ids: { anilist: 1, tmdb: 100 } }] } }),
    );
    const cours = await Effect.runPromise(
      logToSimkl(sharedId.deps, [
        { item: cour(1), entryEpisodes: [3] },
        { item: cour(2), entryEpisodes: [3] },
      ]),
    );
    expect(cours.map((result) => result.status)).toEqual(['skipped', 'ok']);
    const sent = requestBody(sharedId.calls[0]!).anime as Array<{ ids: unknown }>;
    expect(sent.map(({ ids }) => ids)).toEqual([{ anilist: 1 }, { anilist: 2 }]);
  });

  test('a partial miss keeps the landed entries ok and reports the miss', async () => {
    const folded = makeDeps(oneEpisodeMissed);
    const foldedResults = await Effect.runPromise(
      logToSimkl(
        folded.deps,
        [1, 2, 3].map((number) => ({ item: show, episode: { season: 1, number } })),
      ),
    );
    expect(requestBody(folded.calls[0]!).shows).toHaveLength(1);
    expect(foldedResults.map((result) => result.status)).toEqual(['ok', 'skipped', 'ok']);
    expect(foldedResults[0]).toEqual({ status: 'ok' });

    const single = makeDeps(oneEpisodeMissed);
    expect(
      await Effect.runPromise(
        logToSimkl(single.deps, [
          { item: show, episodes: [1, 2].map((number) => ({ season: 1, number })) },
        ]),
      ),
    ).toEqual([{ status: 'ok', reason: 'Simkl could not match 1 of 2 episodes' }]);

    const unnamed = makeDeps(() =>
      Response.json({ not_found: { movies: [], shows: [{ ids: { slug: 'x' } }], episodes: [] } }),
    );
    expect(
      await Effect.runPromise(
        logToSimkl(unnamed.deps, [{ item: movie }, { item: anime, entryEpisodes: [3] }]),
      ),
    ).toEqual([
      { status: 'ok', reason: 'Simkl could not match 1 of 2 submitted items' },
      { status: 'ok', reason: 'Simkl could not match 1 of 2 submitted items' },
    ]);
    const foldedUnnamed = await Effect.runPromise(
      logToSimkl(
        unnamed.deps,
        [1, 2].map((number) => ({ item: show, episode: { season: 1, number } })),
      ),
    );
    expect(foldedUnnamed.map((result) => result.status)).toEqual(['skipped', 'skipped']);
  });
});

describe('addToSimklWatchlist', () => {
  test('POSTs /sync/add-to-list with to: plantowatch, skips an all-not_found add, and refuses MANGA', async () => {
    const { deps, calls } = makeDeps(() => okAddToListResponse());
    const result = await Effect.runPromise(addToSimklWatchlist(deps, movie));
    expect(result.status).toBe('ok');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe('/sync/add-to-list');
    expect(requestBody(calls[0]!).movies).toEqual([
      { to: 'plantowatch', ids: { tmdb: 603, imdb: 'tt0133093' } },
    ]);

    const missed = makeDeps(() =>
      Response.json({
        added: { movies: [], shows: [] },
        not_found: { movies: [{ ids: { tmdb: 603 } }], shows: [] },
      }),
    );
    expect((await Effect.runPromise(addToSimklWatchlist(missed.deps, movie))).status).toBe(
      'skipped',
    );

    const manga = item({ title: 'Berserk', type: 'MANGA', externalIds: { anilist: 30002 } });
    const error = await Effect.runPromise(Effect.flip(addToSimklWatchlist(deps, manga)));
    expect(error._tag).toBe('ProviderDecodeError');
    expect(calls).toHaveLength(1);
  });
});

function planToWatchRow(
  media: { ids: Record<string, number | string>; title: string },
  watched = 0,
) {
  return {
    status: 'plantowatch',
    watched_episodes_count: watched,
    show: { ids: { simkl: 900_000, ...media.ids }, title: media.title },
  };
}

function makeRemoveDeps(
  library: Record<string, unknown>,
  removeResponse: () => Response = okRemoveResponse,
) {
  return makeDeps((url) =>
    new URL(url).pathname.startsWith('/sync/all-items') ? Response.json(library) : removeResponse(),
  );
}

describe('removeFromSimklWatchlist', () => {
  test('a reconnect as another account during the safety read sends no removal', async () => {
    let session = { accessToken: 'at-a', refreshToken: 'rt-a' };
    const removals: string[] = [];
    const deps: SimklDeps = {
      clientId: 'cid-1',
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.startsWith('/sync/all-items')) {
          session = { accessToken: 'at-b', refreshToken: 'rt-b' };
          return Response.json({
            movies: [planToWatchRow({ ids: { tmdb: 603 }, title: 'The Matrix' })],
          });
        }
        removals.push(new Headers(init?.headers).get('Authorization') ?? '');
        return okRemoveResponse();
      },
      tokens: { get: () => session, set: () => {}, clear: () => {} },
    };
    const error = await Effect.runPromise(Effect.flip(removeFromSimklWatchlist(deps, movie)));
    expect(error).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
    expect(removals).toEqual([]);
  });

  test('reads the live plantowatch list first, then removes movies and anime under their own arrays', async () => {
    const { deps, calls } = makeRemoveDeps({
      movies: [planToWatchRow({ ids: { tmdb: 603 }, title: 'The Matrix' })],
    });
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, movie));
    expect(result.status).toBe('ok');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.pathname).toBe('/sync/all-items/all/plantowatch');
    expect(calls[1]!.url.pathname).toBe('/sync/history/remove');
    expect(calls[1]!.init?.method).toBe('POST');
    expect(requestBody(calls[1]!).movies).toEqual([{ ids: { tmdb: 603, imdb: 'tt0133093' } }]);

    const animeRemove = makeRemoveDeps({
      anime: [planToWatchRow({ ids: { mal: 38000 }, title: 'Demon Slayer' })],
    });
    await Effect.runPromise(removeFromSimklWatchlist(animeRemove.deps, anime));
    expect(requestBody(animeRemove.calls[1]!).anime).toEqual([{ ids: { mal: 38000 } }]);

    const zeroDeleted = makeRemoveDeps(
      { movies: [planToWatchRow({ ids: { tmdb: 603 }, title: 'The Matrix' })] },
      () =>
        Response.json({
          deleted: { movies: 0, shows: 0, episodes: 0 },
          not_found: { movies: [], shows: [] },
        }),
    );
    expect(
      (await Effect.runPromise(removeFromSimklWatchlist(zeroDeleted.deps, movie))).status,
    ).toBe('ok');
  });

  test('skips without a POST when the row is absent, mis-shaped or holds history, unless allowDestructive', async () => {
    const absent = makeRemoveDeps({ movies: [] });
    expect((await Effect.runPromise(removeFromSimklWatchlist(absent.deps, movie))).status).toBe(
      'skipped',
    );
    expect(absent.calls).toHaveLength(1);

    const misShaped = makeRemoveDeps({
      shows: [planToWatchRow({ ids: { tmdb: 603 }, title: 'Some Series' })],
    });
    expect((await Effect.runPromise(removeFromSimklWatchlist(misShaped.deps, movie))).status).toBe(
      'skipped',
    );
    expect(misShaped.calls).toHaveLength(1);

    const watched = { shows: [planToWatchRow({ ids: { tmdb: 1396 }, title: 'Breaking Bad' }, 12)] };
    const refused = makeRemoveDeps(watched);
    expect((await Effect.runPromise(removeFromSimklWatchlist(refused.deps, show))).status).toBe(
      'skipped',
    );
    expect(refused.calls).toHaveLength(1);

    const confirmed = makeRemoveDeps(watched);
    const result = await Effect.runPromise(
      removeFromSimklWatchlist(confirmed.deps, show, { allowDestructive: true }),
    );
    expect(result.status).toBe('ok');
    expect(confirmed.calls).toHaveLength(2);

    const episodeMiss = makeRemoveDeps(
      { shows: [planToWatchRow({ ids: { tmdb: 1396 }, title: 'Breaking Bad' })] },
      () =>
        Response.json({
          deleted: { movies: 0, shows: 0, episodes: 0 },
          not_found: { movies: [], shows: [], episodes: [{ ids: { tmdb: 1396 } }] },
        }),
    );
    expect((await Effect.runPromise(removeFromSimklWatchlist(episodeMiss.deps, show))).status).toBe(
      'skipped',
    );
  });
});

const libraryRow = (status: SimklLibraryEntry['status']): SimklLibraryEntry => ({
  item: { ...show, externalIds: { simkl: 900_000, tmdb: 1396 } },
  status,
  watchedKeys: new Set(['1-1']),
  watchedEpisodes: [{ season: 1, number: 1 }],
});

describe('setSimklTrackingStatus', () => {
  test('a watching row moves to hold by its own ids, and a completed row is a skip', async () => {
    const { deps, calls } = makeDeps(() => okAddToListResponse());
    await Effect.runPromise(setSimklTrackingStatus(deps, libraryRow('watching'), 'paused'));
    const skipped = await Effect.runPromise(
      setSimklTrackingStatus(deps, libraryRow('completed'), 'dropped'),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe('/sync/add-to-list');
    expect(requestBody(calls[0]!).shows).toEqual([{ to: 'hold', ids: { simkl: 900_000 } }]);
    expect(skipped).toEqual({ status: 'skipped', reason: 'Simkl tracks this as completed' });
  });
});

describe('editSimklDate', () => {
  const at = '2026-11-20T20:30:00.000Z';

  test('sends a film date as a movie and an episode by its season, and reads a refusal or miss out of a 201', async () => {
    const { deps, calls } = makeDeps(() =>
      Response.json(
        { updated: { movies: 1, episodes: 0 }, not_found: {}, errors: [] },
        { status: 201 },
      ),
    );
    await Effect.runPromise(editSimklDate(deps, { item: movie, watchedAt: at }));
    await Effect.runPromise(
      editSimklDate(deps, { item: show, watchedAt: at, episode: { season: 2, number: 3 } }),
    );
    expect(calls[0].url.pathname).toBe('/sync/history/edit-dates');
    expect(requestBody(calls[0])).toEqual({
      movies: [{ ids: { tmdb: 603, imdb: 'tt0133093' }, watched_at: at }],
    });
    expect(requestBody(calls[1])).toEqual({
      shows: [
        {
          ids: { tmdb: 1396 },
          seasons: [{ number: 2, episodes: [{ number: 3, watched_at: at }] }],
        },
      ],
    });

    const refused = makeDeps(() =>
      Response.json(
        { updated: { movies: 0, episodes: 0 }, errors: [{ error: { code: 'not_completed' } }] },
        { status: 201 },
      ),
    );
    await expect(
      Effect.runPromise(editSimklDate(refused.deps, { item: movie, watchedAt: at })),
    ).rejects.toThrow('completed movie');
    const missed = makeDeps(() =>
      Response.json(
        { updated: { movies: 0, episodes: 0 }, not_found: { movies: [{ ids: { tmdb: 603 } }] } },
        { status: 201 },
      ),
    );
    await expect(
      Effect.runPromise(editSimklDate(missed.deps, { item: movie, watchedAt: at })),
    ).rejects.toThrow('no watched play');
  });
});
