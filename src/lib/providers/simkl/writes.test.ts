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
  type SimklLogEntry,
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

describe('logToSimkl', () => {
  test('a mixed batch (movie + TV episode + anime episode) is EXACTLY ONE POST with three arrays', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const entries: SimklLogEntry[] = [
      { item: movie },
      { item: show, episodes: [{ season: 1, number: 2 }] },
      { item: anime, entryEpisodes: [3] },
    ];
    const results = await Effect.runPromise(logToSimkl(deps, entries));

    expect(results).toEqual([{ status: 'ok' }, { status: 'ok' }, { status: 'ok' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe('/sync/history');
    expect(calls[0]!.init?.method).toBe('POST');
    const body = requestBody(calls[0]!);
    expect(body.movies).toHaveLength(1);
    expect(body.shows).toHaveLength(1);
    expect(body.anime).toHaveLength(1);
  });

  test('a missing session fails as ProviderAuthError before any request', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    deps.tokens.get = () => null;
    const error = await Effect.runPromise(Effect.flip(logToSimkl(deps, [{ item: movie }])));
    expect(error._tag).toBe('ProviderAuthError');
    expect(calls).toHaveLength(0);
  });

  test('TV episodes group by season under shows[], keyed by tmdb', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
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
    const body = requestBody(calls[0]!);
    expect(body.shows).toEqual([
      {
        ids: { tmdb: 1396 },
        seasons: [
          { number: 1, episodes: [{ number: 1 }, { number: 2 }] },
          { number: 2, episodes: [{ number: 1 }] },
        ],
      },
    ]);
    expect(body.movies).toBeUndefined();
    expect(body.anime).toBeUndefined();
  });

  test('entries for the same show fold into one item (plan 0037 coalesced chain)', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    await Effect.runPromise(
      logToSimkl(deps, [
        { item: show, episode: { season: 1, number: 3 } },
        { item: show, episode: { season: 2, number: 1 } },
        { item: show, episode: { season: 1, number: 4 } },
        { item: show, episode: { season: 2, number: 2 }, watchedAt: '2026-09-01T00:00:00.000Z' },
      ]),
    );
    const body = requestBody(calls[0]!);
    expect(body.shows).toEqual([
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
  });

  test('ids prefer simkl over every external id', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const withSimklId = item({
      ...movie,
      externalIds: { simkl: 472214, tmdb: 603, imdb: 'tt0133093' },
    });
    await Effect.runPromise(logToSimkl(deps, [{ item: withSimklId }]));
    const body = requestBody(calls[0]!);
    expect((body.movies as Array<{ ids: unknown }>)[0]!.ids).toEqual({ simkl: 472214 });
  });

  test('an anime series episode passes through the AniDB-domain entry numbers verbatim', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    await Effect.runPromise(logToSimkl(deps, [{ item: anime, entryEpisodes: [3, 4] }]));
    const body = requestBody(calls[0]!);
    expect(body.anime).toEqual([
      {
        ids: { mal: 38000 },
        seasons: [{ number: 1, episodes: [{ number: 3 }, { number: 4 }] }],
      },
    ]);
    expect(body.shows).toBeUndefined();
  });

  test('a canonically-numbered anime episode remaps through the ani.zip table', async () => {
    const episodeMap: AniZipEpisodeMap = new Map([
      [14, { season: 2, number: 2, absolute: 14 }],
      [15, { season: 2, number: 3, absolute: 15 }],
    ]);
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    await Effect.runPromise(
      logToSimkl(deps, [{ item: anime, episodes: [{ season: 2, number: 3 }], episodeMap }]),
    );
    const body = requestBody(calls[0]!);
    expect(body.anime).toEqual([
      {
        ids: { mal: 38000 },
        seasons: [{ number: 1, episodes: [{ number: 15 }] }],
      },
    ]);
  });

  test('a canonically-numbered anime episode with no mapping table is a reasoned skip, not a guess', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const [result] = await Effect.runPromise(
      logToSimkl(deps, [{ item: anime, episodes: [{ season: 2, number: 3 }] }]),
    );
    expect(result!.status).toBe('skipped');
    if (result!.status === 'skipped') {
      expect(result!.reason).toContain('ani.zip');
    }
    expect(calls).toHaveLength(0);
  });

  test('a canonical anime episode absent from the table skips the whole entry (all-or-nothing)', async () => {
    const episodeMap: AniZipEpisodeMap = new Map([[15, { season: 2, number: 3 }]]);
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const [result] = await Effect.runPromise(
      logToSimkl(deps, [
        {
          item: anime,
          episodes: [
            { season: 2, number: 3 },
            { season: 2, number: 9 },
          ],
          episodeMap,
        },
      ]),
    );
    expect(result!.status).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  test('an anime film lands in anime[] with its mal id — never movies[]', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    await Effect.runPromise(
      logToSimkl(deps, [{ item: animeFilm, watchedAt: '2026-07-30T21:00:00.000Z' }]),
    );
    const body = requestBody(calls[0]!);
    expect(body.movies).toBeUndefined();
    expect(body.anime).toEqual([{ ids: { mal: 32281 }, watched_at: '2026-07-30T21:00:00.000Z' }]);
  });

  test('an entry with no Simkl-resolvable id is a reasoned skip', async () => {
    const { deps, calls } = makeDeps(() => okHistoryResponse());
    const bare = item({ title: 'Unidentified', externalIds: {} });
    const [result] = await Effect.runPromise(logToSimkl(deps, [{ item: bare }]));
    expect(result!.status).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  test('an episode-level not_found (unmatched episodes, nothing else) is the not-found skip, not a bare ok', async () => {
    const { deps } = makeDeps(() =>
      Response.json({
        added: { movies: 0, shows: 0, episodes: 0 },
        not_found: {
          movies: [],
          shows: [],
          episodes: [{ ids: { tmdb: 1396 }, seasons: [{ number: 99, episodes: [{ number: 1 }] }] }],
        },
      }),
    );
    const [result] = await Effect.runPromise(
      logToSimkl(deps, [{ item: show, episodes: [{ season: 99, number: 1 }] }]),
    );
    expect(result!.status).toBe('skipped');
    if (result!.status === 'skipped') {
      expect(result!.reason).toContain('match');
    }
  });

  test('each entry of a batch reports its own outcome', async () => {
    const { deps } = makeDeps(() =>
      Response.json({
        added: { movies: 1, shows: 0, episodes: 0 },
        not_found: { movies: [], shows: [{ ids: { tmdb: 1396 } }], episodes: [] },
      }),
    );
    const sameTmdbMovie = item({ externalIds: { tmdb: 1396 } });
    const bare = item({ title: 'Unidentified', externalIds: {} });
    const results = await Effect.runPromise(
      logToSimkl(deps, [
        { item: sameTmdbMovie },
        { item: show, episodes: [{ season: 1, number: 2 }] },
        { item: bare },
      ]),
    );
    expect(results).toEqual([
      { status: 'ok' },
      { status: 'skipped', reason: expect.stringContaining('could not match') },
      { status: 'skipped', reason: expect.stringContaining('no Simkl-resolvable id') },
    ]);
  });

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

  test('one missed episode of a folded show does not report the landed ones as skipped', async () => {
    const { deps, calls } = makeDeps(oneEpisodeMissed);
    const results = await Effect.runPromise(
      logToSimkl(
        deps,
        [1, 2, 3].map((number) => ({ item: show, episode: { season: 1, number } })),
      ),
    );
    expect(requestBody(calls[0]!).shows).toHaveLength(1);
    expect(results.map((result) => result.status)).toEqual(['ok', 'skipped', 'ok']);
    expect(results[0]).toEqual({ status: 'ok' });
  });

  test('a missed episode inside one entry is an ok with a reason', async () => {
    const { deps } = makeDeps(oneEpisodeMissed);
    const results = await Effect.runPromise(
      logToSimkl(deps, [{ item: show, episodes: [1, 2].map((number) => ({ season: 1, number })) }]),
    );
    expect(results).toEqual([{ status: 'ok', reason: 'Simkl could not match 1 of 2 episodes' }]);
  });

  test('a miss that names no entry still shows on the whole batch', async () => {
    const { deps } = makeDeps(() =>
      Response.json({ not_found: { movies: [], shows: [{ ids: { slug: 'x' } }], episodes: [] } }),
    );
    const results = await Effect.runPromise(
      logToSimkl(deps, [{ item: movie }, { item: anime, entryEpisodes: [3] }]),
    );
    expect(results).toEqual([
      { status: 'ok', reason: 'Simkl could not match 1 of 2 submitted items' },
      { status: 'ok', reason: 'Simkl could not match 1 of 2 submitted items' },
    ]);
    const folded = await Effect.runPromise(
      logToSimkl(
        deps,
        [1, 2].map((number) => ({ item: show, episode: { season: 1, number } })),
      ),
    );
    expect(folded.map((result) => result.status)).toEqual(['skipped', 'skipped']);
  });

  test('a miss that names its entry does not hide one that names none', async () => {
    const { deps } = makeDeps(() =>
      Response.json({
        not_found: { movies: [{ ids: { tmdb: 1396 } }], seasons: [{ ids: { tmdb: 1396 } }] },
      }),
    );
    const results = await Effect.runPromise(
      logToSimkl(deps, [
        { item: item({ externalIds: { tmdb: 1396 } }) },
        { item: show, episode: { season: 99, number: 1 } },
      ]),
    );
    expect(results.map((result) => result.status)).toEqual(['skipped', 'skipped']);
  });

  test('a miss is not charged to an entry that shares only one of its ids', async () => {
    const cour = (anilist: number) => item({ type: 'ANIME', externalIds: { anilist, tmdb: 100 } });
    const { deps } = makeDeps(() =>
      Response.json({ not_found: { shows: [{ ids: { anilist: 1, tmdb: 100 } }] } }),
    );
    const results = await Effect.runPromise(
      logToSimkl(deps, [
        { item: cour(1), entryEpisodes: [3] },
        { item: cour(2), entryEpisodes: [3] },
      ]),
    );
    expect(results.map((result) => result.status)).toEqual(['skipped', 'ok']);
  });
});

describe('addToSimklWatchlist', () => {
  test('POSTs /sync/add-to-list with a per-item to: plantowatch', async () => {
    const { deps, calls } = makeDeps(() => okAddToListResponse());
    const result = await Effect.runPromise(addToSimklWatchlist(deps, movie));
    expect(result.status).toBe('ok');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe('/sync/add-to-list');
    const body = requestBody(calls[0]!);
    expect(body.movies).toEqual([{ to: 'plantowatch', ids: { tmdb: 603, imdb: 'tt0133093' } }]);
  });

  test('an all-not_found add is a reasoned skip', async () => {
    const { deps } = makeDeps(() =>
      Response.json({
        added: { movies: [], shows: [] },
        not_found: { movies: [{ ids: { tmdb: 603 } }], shows: [] },
      }),
    );
    const result = await Effect.runPromise(addToSimklWatchlist(deps, movie));
    expect(result.status).toBe('skipped');
  });

  test('MANGA fails loudly — routing should never have sent it here', async () => {
    const { deps, calls } = makeDeps(() => okAddToListResponse());
    const manga = item({ title: 'Berserk', type: 'MANGA', externalIds: { anilist: 30002 } });
    const error = await Effect.runPromise(Effect.flip(addToSimklWatchlist(deps, manga)));
    expect(error._tag).toBe('ProviderDecodeError');
    expect(calls).toHaveLength(0);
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

  test('reads the live plantowatch list first, then hits POST /sync/history/remove', async () => {
    const { deps, calls } = makeRemoveDeps({
      movies: [planToWatchRow({ ids: { tmdb: 603 }, title: 'The Matrix' })],
    });
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, movie));
    expect(result.status).toBe('ok');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.pathname).toBe('/sync/all-items/all/plantowatch');
    expect(calls[1]!.url.pathname).toBe('/sync/history/remove');
    expect(calls[1]!.init?.method).toBe('POST');
    const body = requestBody(calls[1]!);
    expect(body.movies).toEqual([{ ids: { tmdb: 603, imdb: 'tt0133093' } }]);
  });

  test('an anime removes under anime[] with its mal id', async () => {
    const { deps, calls } = makeRemoveDeps({
      anime: [planToWatchRow({ ids: { mal: 38000 }, title: 'Demon Slayer' })],
    });
    await Effect.runPromise(removeFromSimklWatchlist(deps, anime));
    expect(requestBody(calls[1]!).anime).toEqual([{ ids: { mal: 38000 } }]);
  });

  test('absent from the fresh plantowatch list is a reasoned skip with no POST', async () => {
    const { deps, calls } = makeRemoveDeps({ movies: [] });
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, movie));
    expect(result.status).toBe('skipped');
    expect(calls).toHaveLength(1);
  });

  test('a plan-to-watch row that still holds watch history refuses without an explicit confirm', async () => {
    const { deps, calls } = makeRemoveDeps({
      shows: [planToWatchRow({ ids: { tmdb: 1396 }, title: 'Breaking Bad' }, 12)],
    });
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, show));
    expect(result.status).toBe('skipped');
    expect(calls).toHaveLength(1);
  });

  test('…and removes it once allowDestructive is passed', async () => {
    const { deps, calls } = makeRemoveDeps({
      shows: [planToWatchRow({ ids: { tmdb: 1396 }, title: 'Breaking Bad' }, 12)],
    });
    const result = await Effect.runPromise(
      removeFromSimklWatchlist(deps, show, { allowDestructive: true }),
    );
    expect(result.status).toBe('ok');
    expect(calls).toHaveLength(2);
  });

  test('a clean removal reporting deleted: 0 is still ok, not a skip', async () => {
    const { deps } = makeRemoveDeps(
      { movies: [planToWatchRow({ ids: { tmdb: 603 }, title: 'The Matrix' })] },
      () =>
        Response.json({
          deleted: { movies: 0, shows: 0, episodes: 0 },
          not_found: { movies: [], shows: [] },
        }),
    );
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, movie));
    expect(result.status).toBe('ok');
  });

  test('an episode-level not_found on remove is a reasoned skip too', async () => {
    const { deps } = makeRemoveDeps(
      { shows: [planToWatchRow({ ids: { tmdb: 1396 }, title: 'Breaking Bad' })] },
      () =>
        Response.json({
          deleted: { movies: 0, shows: 0, episodes: 0 },
          not_found: { movies: [], shows: [], episodes: [{ ids: { tmdb: 1396 } }] },
        }),
    );
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, show));
    expect(result.status).toBe('skipped');
  });

  test('a film-shaped row never matches a series-shaped one on a shared TMDB number', async () => {
    const { deps, calls } = makeRemoveDeps({
      shows: [planToWatchRow({ ids: { tmdb: 603 }, title: 'Some Series' })],
    });
    const result = await Effect.runPromise(removeFromSimklWatchlist(deps, movie));
    expect(result.status).toBe('skipped');
    expect(calls).toHaveLength(1);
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

  test('sends a film date as a movie and an episode by its season and number', async () => {
    const { deps, calls } = makeDeps(() =>
      Response.json({ updated: { movies: 1, episodes: 0 }, not_found: {}, errors: [] }, { status: 201 }),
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
  });

  test('reads a refusal from errors and a miss from not_found, though both are 201', async () => {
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
