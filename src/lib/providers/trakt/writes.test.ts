import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { NormalizedMediaItem } from '@/types/media';
import type { ProviderSession } from '@/types/session';
import {
  addToTraktWatchlist,
  editTraktPlay,
  logToTrakt,
  removeFromTraktWatchlist,
  type TraktLogOptions,
} from './writes';
import type { TokenStore } from '@/lib/providers/token-store';
import type { TraktDeps } from './deps';

const SESSION: ProviderSession = {
  accessToken: 'tok',
  refreshToken: 'r',
  expiresAt: Number.MAX_SAFE_INTEGER,
};

const TOKENS: TokenStore = {
  get: () => SESSION,
  set: () => {},
  clear: () => {},
};

interface TraktEpisodeBody {
  number: number;
  watched_at?: string;
}
interface TraktSeasonBody {
  number: number;
  episodes: TraktEpisodeBody[];
}
interface TraktHistoryBody {
  shows: [{ seasons: TraktSeasonBody[] }];
}

function capturingDeps(captured: { body: unknown }) {
  const deps: TraktDeps = {
    tokens: TOKENS,
    clientId: 'id',
    clientSecret: 'secret',
    refreshLock: (refresh) => refresh(),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/sync/history' && init?.method === 'POST') {
        captured.body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            added: { movies: 0, episodes: 1 },
            not_found: { movies: [], shows: [], episodes: [] },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  return deps;
}

const TV_ITEM = {
  id: 'trakt-7',
  title: 'Snowpiercer',
  coverImage: '',
  type: 'TV' as const,
  currentProgress: 0,
  progressUnit: 'episode' as const,
  lastUpdated: '2026-07-10T00:00:00Z',
  externalIds: { trakt: 7, tmdb: 8 },
};

describe('logToTrakt TV batch', () => {
  test('one episode or a whole batch posts grouped by season in one request, and neither fails', async () => {
    const single = { body: null as unknown };
    await Effect.runPromise(
      logToTrakt(capturingDeps(single), TV_ITEM, { episode: { season: 1, number: 3 } }),
    );
    expect((single.body as TraktHistoryBody).shows[0].seasons).toEqual([
      { number: 1, episodes: [{ number: 3 }] },
    ]);

    const captured = { body: null as unknown };
    const options: TraktLogOptions = {
      episodes: [
        { season: 2, number: 1 },
        { season: 2, number: 2 },
        { season: 1, number: 5 },
      ],
      watchedAt: '2026-07-13T00:00:00Z',
    };
    await Effect.runPromise(logToTrakt(capturingDeps(captured), TV_ITEM, options));

    const body = captured.body as TraktHistoryBody;
    const byNumber = new Map(
      body.shows[0].seasons.map((s) => [s.number, s.episodes.map((e) => e.number)]),
    );
    expect(byNumber.get(1)).toEqual([5]);
    expect(byNumber.get(2)).toEqual([1, 2]);
    for (const season of body.shows[0].seasons) {
      for (const episode of season.episodes) {
        expect(episode.watched_at).toBe('2026-07-13T00:00:00Z');
      }
    }

    const empty = await Effect.runPromise(
      Effect.result(logToTrakt(capturingDeps({ body: null }), TV_ITEM, {})),
    );
    expect(empty._tag).toBe('Failure');
  });
});

function historyDeps(response: unknown): TraktDeps {
  return {
    tokens: TOKENS,
    clientId: 'id',
    clientSecret: 'secret',
    refreshLock: (refresh) => refresh(),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path !== '/sync/history' || init?.method !== 'POST') {
        throw new Error(`unexpected ${init?.method} ${path}`);
      }
      return new Response(JSON.stringify(response), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
}

describe("logToTrakt outcome read (the watchlist add's three-way, on history)", () => {
  const movie = {
    id: 'trakt-42',
    title: 'Sinners',
    coverImage: '',
    type: 'MOVIE' as const,
    currentProgress: 0,
    progressUnit: 'episode' as const,
    lastUpdated: '2026-07-10T00:00:00Z',
    externalIds: { trakt: 42, tmdb: 43 },
  };

  test('an added play is ok, a declined rewatch is a skip, and a non-empty not_found fails', async () => {
    const added = await Effect.runPromise(
      logToTrakt(
        historyDeps({
          added: { movies: 1, episodes: 0 },
          not_found: { movies: [], shows: [], episodes: [] },
        }),
        movie,
      ),
    );
    expect(added).toEqual({ status: 'ok' });

    const declined = await Effect.runPromise(
      logToTrakt(
        historyDeps({
          added: { movies: 0, episodes: 0 },
          not_found: { movies: [], shows: [], episodes: [] },
        }),
        movie,
      ),
    );
    expect(declined).toMatchObject({ status: 'skipped' });

    const notFound = await Effect.runPromise(
      Effect.flip(
        logToTrakt(
          historyDeps({
            added: { movies: 0, episodes: 0 },
            not_found: { movies: [{ ids: { tmdb: 43 } }], shows: [], episodes: [] },
          }),
          movie,
        ),
      ),
    );
    expect(notFound._tag).toBe('ProviderDecodeError');
    expect((notFound as { detail: string }).detail).toContain('not_found');
  });
});

const MOVIE_ITEM = {
  id: 'trakt-42',
  title: 'Sinners',
  coverImage: '',
  type: 'MOVIE' as const,
  currentProgress: 0,
  progressUnit: 'episode' as const,
  lastUpdated: '2026-07-10T00:00:00Z',
  externalIds: { trakt: 42, tmdb: 43 },
};

const EMPTY_NOT_FOUND = { movies: [], shows: [], seasons: [], episodes: [] };
const ZERO = { movies: 0, shows: 0, seasons: 0, episodes: 0 };

function watchlistDeps(responses: Array<() => Response>, calls: { bodies: unknown[] }) {
  const deps: TraktDeps = {
    tokens: TOKENS,
    clientId: 'id',
    clientSecret: 'secret',
    refreshLock: (refresh) => refresh(),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path !== '/sync/watchlist' || init?.method !== 'POST') {
        throw new Error(`unexpected ${init?.method} ${path}`);
      }
      calls.bodies.push(JSON.parse(String(init.body)));
      const next = responses[calls.bodies.length - 1];
      if (next == null) throw new Error('more calls than queued responses');
      return next();
    },
  };
  return deps;
}

/**
 * Sub-second Retry-After purely so the bounded sleep doesn't slow the suite;
 * the assertions below are about the retry *count*, not the delay.
 */
const rateLimited = () => new Response('', { status: 429, headers: { 'Retry-After': '0.01' } });

function json(body: unknown, status = 201, headers: Record<string, string> = {}) {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
}

const added = (kind: 'movies' | 'shows') =>
  json({ added: { ...ZERO, [kind]: 1 }, existing: ZERO, not_found: EMPTY_NOT_FOUND });

describe('addToTraktWatchlist', () => {
  test('posts ids only, under `movies` for movies and anime films and `shows` for TV', async () => {
    for (const [item, kind, body] of [
      [MOVIE_ITEM, 'movies', { movies: [{ ids: { trakt: 42, tmdb: 43 } }] }],
      [TV_ITEM, 'shows', { shows: [{ ids: { trakt: 7, tmdb: 8 } }] }],
      [
        { ...MOVIE_ITEM, type: 'ANIME' as const, isFilm: true },
        'movies',
        { movies: [{ ids: { trakt: 42, tmdb: 43 } }] },
      ],
    ] as const) {
      const calls = { bodies: [] as unknown[] };
      const result = await Effect.runPromise(
        addToTraktWatchlist(watchlistDeps([added(kind)], calls), item),
      );
      expect(result).toEqual({ status: 'ok' });
      expect(calls.bodies).toEqual([body]);
    }
  });

  test('a re-add skips off `existing` in one request; not_found and all-zero responses fail', async () => {
    const existing = { bodies: [] as unknown[] };
    const skipped = await Effect.runPromise(
      addToTraktWatchlist(
        watchlistDeps(
          [json({ added: ZERO, existing: { ...ZERO, movies: 1 }, not_found: EMPTY_NOT_FOUND })],
          existing,
        ),
        MOVIE_ITEM,
      ),
    );
    expect(skipped).toEqual({ status: 'skipped', reason: 'already on your watchlist' });
    expect(existing.bodies).toHaveLength(1);

    const notFound = await Effect.runPromise(
      Effect.result(
        addToTraktWatchlist(
          watchlistDeps(
            [
              json({
                added: ZERO,
                existing: ZERO,
                not_found: { ...EMPTY_NOT_FOUND, movies: [{ ids: { tmdb: 43 } }] },
              }),
            ],
            { bodies: [] },
          ),
          MOVIE_ITEM,
        ),
      ),
    );
    expect(notFound._tag).toBe('Failure');
    if (notFound._tag === 'Failure') {
      expect(notFound.failure.message).toContain('Sinners');
    }

    const allZero = await Effect.runPromise(
      Effect.result(
        addToTraktWatchlist(
          watchlistDeps([json({ added: ZERO, existing: ZERO, not_found: EMPTY_NOT_FOUND })], {
            bodies: [],
          }),
          MOVIE_ITEM,
        ),
      ),
    );
    expect(allZero._tag).toBe('Failure');
  });

  test('an item with no usable id or a MANGA item fails before any request', async () => {
    for (const item of [
      { ...MOVIE_ITEM, externalIds: { anilist: 1 } },
      { ...MOVIE_ITEM, type: 'MANGA' as const },
    ]) {
      const calls = { bodies: [] as unknown[] };
      const result = await Effect.runPromise(
        Effect.result(addToTraktWatchlist(watchlistDeps([], calls), item)),
      );
      expect(result._tag).toBe('Failure');
      expect(calls.bodies).toHaveLength(0);
    }
  });

  test('a 420 account limit is never retried; a 429 retries exactly once', async () => {
    const limited = { bodies: [] as unknown[] };
    const limit = await Effect.runPromise(
      Effect.result(
        addToTraktWatchlist(
          watchlistDeps(
            [
              () =>
                new Response('', {
                  status: 420,
                  headers: { 'X-Account-Limit': '100', 'X-Upgrade-URL': 'https://trakt.tv/vip' },
                }),
            ],
            limited,
          ),
          MOVIE_ITEM,
        ),
      ),
    );
    expect(limit._tag).toBe('Failure');
    if (limit._tag === 'Failure') {
      expect(limit.failure.message).toContain('account limit');
      expect(limit.failure.message).toContain('100');
      expect(limit.failure.message).toContain('https://trakt.tv/vip');
    }
    expect(limited.bodies).toHaveLength(1);

    const retried = { bodies: [] as unknown[] };
    const ok = await Effect.runPromise(
      addToTraktWatchlist(
        watchlistDeps(
          [
            rateLimited,
            json({ added: { ...ZERO, movies: 1 }, existing: ZERO, not_found: EMPTY_NOT_FOUND }),
          ],
          retried,
        ),
        MOVIE_ITEM,
      ),
    );
    expect(ok).toEqual({ status: 'ok' });
    expect(retried.bodies).toHaveLength(2);

    const twice = { bodies: [] as unknown[] };
    const failed = await Effect.runPromise(
      Effect.result(
        addToTraktWatchlist(watchlistDeps([rateLimited, rateLimited], twice), MOVIE_ITEM),
      ),
    );
    expect(failed._tag).toBe('Failure');
    expect(twice.bodies).toHaveLength(2);
  });
});

function removeDeps(responses: Array<() => Response>, calls: { bodies: unknown[] }) {
  const deps: TraktDeps = {
    tokens: TOKENS,
    clientId: 'id',
    clientSecret: 'secret',
    refreshLock: (refresh) => refresh(),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path !== '/sync/watchlist/remove' || init?.method !== 'POST') {
        throw new Error(`unexpected ${init?.method} ${path}`);
      }
      calls.bodies.push(JSON.parse(String(init.body)));
      const next = responses[calls.bodies.length - 1];
      if (next == null) throw new Error('more calls than queued responses');
      return next();
    },
  };
  return deps;
}

describe('removeFromTraktWatchlist (plan 0031 R34)', () => {
  test('a delete is ok posting ids only, nothing deleted is a skip, and not_found fails', async () => {
    const deleted = { bodies: [] as unknown[] };
    const ok = await Effect.runPromise(
      removeFromTraktWatchlist(
        removeDeps(
          [json({ deleted: { ...ZERO, movies: 1 }, not_found: EMPTY_NOT_FOUND })],
          deleted,
        ),
        MOVIE_ITEM,
      ),
    );
    expect(ok).toEqual({ status: 'ok' });
    expect(deleted.bodies[0]).toEqual({ movies: [{ ids: { trakt: 42, tmdb: 43 } }] });

    const absent = { bodies: [] as unknown[] };
    const skipped = await Effect.runPromise(
      removeFromTraktWatchlist(
        removeDeps([json({ deleted: ZERO, not_found: EMPTY_NOT_FOUND })], absent),
        MOVIE_ITEM,
      ),
    );
    expect(skipped).toEqual({ status: 'skipped', reason: 'was not on your watchlist' });
    expect(absent.bodies).toHaveLength(1);

    const notFound = await Effect.runPromise(
      Effect.result(
        removeFromTraktWatchlist(
          removeDeps(
            [
              json({
                deleted: ZERO,
                not_found: { ...EMPTY_NOT_FOUND, movies: [{ ids: { tmdb: 43 } }] },
              }),
            ],
            { bodies: [] },
          ),
          MOVIE_ITEM,
        ),
      ),
    );
    expect(notFound._tag).toBe('Failure');
    if (notFound._tag === 'Failure') {
      expect(notFound.failure.message).toContain('Sinners');
    }
  });
});

describe('editTraktPlay', () => {
  const movie: NormalizedMediaItem = {
    id: 'trakt-10',
    title: 'Film',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-12-01T00:00:00.000Z',
    externalIds: { trakt: 10, tmdb: 20 },
  };
  const edit = (historyId: number) => ({
    historyId,
    item: movie,
    watchedAt: '2026-11-20T20:30:00.000Z',
  });

  function deps(opts: { addedFirst?: number; removeFails?: boolean; oldGone?: boolean }) {
    const calls: string[] = [];
    let removes = 0;
    const traktDeps: TraktDeps = {
      tokens: TOKENS,
      clientId: 'id',
      clientSecret: 'secret',
      refreshLock: (refresh) => refresh(),
      fetch: async (input, init) => {
        const url = new URL(String(input));
        calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname === '/sync/history') {
          return Response.json(
            {
              added: { movies: opts.addedFirst ?? 1, episodes: 0 },
              not_found: { movies: [], shows: [], episodes: [] },
            },
            { status: 201 },
          );
        }
        if (url.pathname === '/sync/history/remove') {
          removes += 1;
          if (opts.removeFails === true && removes === 1) return new Response('', { status: 500 });
          const body = JSON.parse(String(init?.body)) as { ids: number[] };
          return Response.json(
            opts.oldGone === true
              ? { deleted: { movies: 0, episodes: 0 }, not_found: { ids: body.ids } }
              : { deleted: { movies: 1, episodes: 0 }, not_found: { ids: [] } },
          );
        }
        throw new Error(`unexpected ${url.pathname}`);
      },
    };
    return { traktDeps, calls };
  }

  test('adds the play at the new date before it removes the old one, and removes nothing when the add is declined', async () => {
    const ok = deps({});
    expect(await Effect.runPromise(editTraktPlay(ok.traktDeps, edit(501)))).toEqual({
      status: 'ok',
    });
    expect(ok.calls).toEqual(['POST /sync/history', 'POST /sync/history/remove']);

    const declined = deps({ addedFirst: 0 });
    const exit = await Effect.runPromiseExit(editTraktPlay(declined.traktDeps, edit(502)));
    expect(exit._tag).toBe('Failure');
    expect(declined.calls).toEqual(['POST /sync/history']);
  });

  test('a failed or missed remove keeps the old play; a lost, gateway or unreadable add removes nothing; neither retries', async () => {
    for (const opts of [{ removeFails: true }, { oldGone: true }]) {
      const { traktDeps } = deps(opts);
      const result = await Effect.runPromise(editTraktPlay(traktDeps, edit(503)));
      expect(result).toMatchObject({ status: 'skipped' });
    }

    for (const answer of [
      () => {
        throw new TypeError('Network request failed');
      },
      () => new Response('', { status: 524 }),
      () => new Response('{"added":', { status: 201 }),
    ]) {
      const calls: string[] = [];
      const traktDeps: TraktDeps = {
        tokens: TOKENS,
        clientId: 'id',
        clientSecret: 'secret',
        refreshLock: (refresh) => refresh(),
        fetch: async (input) => {
          calls.push(new URL(String(input)).pathname);
          return answer();
        },
      };
      const result = await Effect.runPromise(editTraktPlay(traktDeps, edit(505)));
      expect(result).toMatchObject({ status: 'skipped' });
      expect(calls).not.toContain('/sync/history/remove');
    }
  });
});
