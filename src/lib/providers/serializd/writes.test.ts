import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { NormalizedMediaItem } from '@/types/media';
import type { SerializdDeps, SerializdSession } from './deps';
import {
  addToSerializdWatchlist,
  editSerializdLog,
  logToSerializd,
  removeFromSerializdWatchlist,
} from './writes';

interface Recorded {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

const SESSION: SerializdSession = { accessToken: 'tok', username: 'gian' };

function fakeDeps(opts: {
  seasonId?: number | null;
  episodeLogStatus?: number;
  reviewStatus?: number;
  session?: SerializdSession | null;
  onRequest?: (r: Recorded) => void;
}): SerializdDeps {
  const seasonId = opts.seasonId === undefined ? 555 : opts.seasonId;
  return {
    baseUrl: 'https://api.test',
    session: opts.session === undefined ? SESSION : opts.session,
    fetch: async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body =
        init?.body != null ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      opts.onRequest?.({ url, method, body });
      if (url.includes('/season/')) return Response.json({ seasonId });
      if (url.endsWith('/episode_log/add')) {
        return new Response('{}', { status: opts.episodeLogStatus ?? 200 });
      }
      if (url.endsWith('/show/reviews/add')) {
        return new Response('{}', { status: opts.reviewStatus ?? 200 });
      }
      return new Response('{}', { status: 200 });
    },
  };
}

function tvShow(externalIds: NormalizedMediaItem['externalIds']): NormalizedMediaItem {
  return {
    id: 'trakt-1396',
    title: 'Breaking Bad',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-16T00:00:00.000Z',
    externalIds,
  };
}

describe('logToSerializd', () => {
  test('marks the episode watched, then adds the dated diary entry (order + payloads)', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ onRequest: (r) => requests.push(r) });

    const result = await Effect.runPromise(
      logToSerializd(deps, tvShow({ tmdb: 1396 }), {
        episode: { season: 1, number: 5 },
        watchedAt: '2026-07-15T20:00:00.000Z',
        tags: ['binge', ' late-night '],
        rewatch: true,
        liked: true,
      }),
    );
    expect(result).toEqual({ status: 'ok' });

    expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'GET /show/1396/season/1',
      'POST /episode_log/add',
      'POST /show/reviews/add',
      'GET /user/gian/paused_shows_page/1',
      'GET /user/gian/dropped_shows_page/1',
    ]);

    const episodeLog = requests[1].body!;
    expect(episodeLog).toMatchObject({
      episode_numbers: [5],
      season_id: 555,
      show_id: 1396,
      should_get_next_episode: false,
    });

    const diary = requests[2].body!;
    expect(diary).toMatchObject({
      show_id: 1396,
      season_id: 555,
      episode_number: 5,
      backdate: '2026-07-15T20:00:00.000Z',
      is_log: true,
      is_rewatch: true,
      like: true,
      tags: ['binge', 'late-night'],
    });

    const defaults: Recorded[] = [];
    await Effect.runPromise(
      logToSerializd(fakeDeps({ onRequest: (r) => defaults.push(r) }), tvShow({ tmdb: 1396 }), {
        episode: { season: 1, number: 1 },
      }),
    );
    expect(defaults[2].body).toMatchObject({ is_rewatch: false, like: false });

    const cached: Recorded[] = [];
    await Effect.runPromise(
      logToSerializd(fakeDeps({ onRequest: (r) => cached.push(r) }), tvShow({ tmdb: 1396 }), {
        episode: { season: 1, number: 5 },
        seasonIds: new Map([[1, 777]]),
      }),
    );
    expect(cached.some((r) => r.url.includes('/season/'))).toBe(false);
    expect(cached[0].body).toMatchObject({ season_id: 777 });
  });

  test('an unmappable log is a skipped value with no writes', async () => {
    const requests: Recorded[] = [];
    const nullSeason = await Effect.runPromise(
      logToSerializd(
        fakeDeps({ seasonId: null, onRequest: (r) => requests.push(r) }),
        tvShow({ tmdb: 1396 }),
        { episode: { season: 9, number: 1 } },
      ),
    );
    expect(nullSeason.status).toBe('skipped');
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/show/1396/season/9']);

    const noTmdb: Recorded[] = [];
    expect(
      await Effect.runPromise(
        logToSerializd(fakeDeps({ onRequest: (r) => noTmdb.push(r) }), tvShow({ trakt: 1 }), {
          episode: { season: 1, number: 1 },
        }),
      ),
    ).toEqual({ status: 'skipped', reason: expect.stringContaining('TMDB id') });
    expect(noTmdb).toHaveLength(0);

    const yearBased = await Effect.runPromise(
      logToSerializd(fakeDeps({}), tvShow({ tmdb: 1396 }), {
        episode: { season: 2019, number: 3 },
      }),
    );
    expect(yearBased.status).toBe('skipped');
  });

  test('a failed diary add after the episode log is a partial-write error, and a 401 is a reconnect', async () => {
    const requests: Recorded[] = [];
    const partial = await Effect.runPromise(
      Effect.flip(
        logToSerializd(
          fakeDeps({ reviewStatus: 500, onRequest: (r) => requests.push(r) }),
          tvShow({ tmdb: 1396 }),
          { episode: { season: 1, number: 5 } },
        ),
      ),
    );
    expect(requests.map((r) => new URL(r.url).pathname)).toContain('/episode_log/add');
    expect(partial._tag).toBe('ProviderNetworkError');

    const auth = await Effect.runPromise(
      Effect.flip(
        logToSerializd(fakeDeps({ episodeLogStatus: 401 }), tvShow({ tmdb: 1396 }), {
          episode: { season: 1, number: 5 },
        }),
      ),
    );
    expect(auth._tag).toBe('ProviderAuthError');
    expect(auth.message).toContain('serializd');
  });

  test('an episodes batch writes a season-level diary entry, and a one-episode batch an episode-level one', async () => {
    const requests: Recorded[] = [];
    const result = await Effect.runPromise(
      logToSerializd(fakeDeps({ onRequest: (r) => requests.push(r) }), tvShow({ tmdb: 1396 }), {
        episodes: [
          { season: 1, number: 1 },
          { season: 1, number: 2 },
        ],
      }),
    );
    expect(result).toEqual({ status: 'ok' });
    const paths = requests.map((r) => new URL(r.url).pathname);
    expect(paths).toContain('/episode_log/add');
    expect(paths).toContain('/show/reviews/add');
    expect(paths).not.toContain('/watched_v2');
    expect(requests.find((r) => r.url.endsWith('/episode_log/add'))!.body).toMatchObject({
      episode_numbers: [1, 2],
      season_id: 555,
      show_id: 1396,
    });
    const diary = requests.find((r) => r.url.endsWith('/show/reviews/add'))!.body!;
    expect(diary).toMatchObject({ show_id: 1396, season_id: 555, is_log: true });
    expect(diary.episode_number).toBeUndefined();

    const single: Recorded[] = [];
    await Effect.runPromise(
      logToSerializd(fakeDeps({ onRequest: (r) => single.push(r) }), tvShow({ tmdb: 1396 }), {
        episodes: [{ season: 1, number: 5 }],
      }),
    );
    expect(single.slice(0, 3).map((r) => new URL(r.url).pathname)).toEqual([
      '/show/1396/season/1',
      '/episode_log/add',
      '/show/reviews/add',
    ]);
    expect(single[2].body).toMatchObject({ episode_number: 5 });
  });
});

type ShowSeason = { id?: number; seasonNumber?: number };

function watchlistDeps(opts: {
  seasons?: ShowSeason[];
  showStatus?: number;
  writeStatus?: number;
  onRequest?: (r: Recorded) => void;
}): SerializdDeps {
  return {
    baseUrl: 'https://api.test',
    session: SESSION,
    fetch: async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body =
        init?.body != null ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      opts.onRequest?.({ url, method, body });

      if (method === 'GET') {
        return opts.showStatus != null && opts.showStatus !== 200
          ? new Response('{}', { status: opts.showStatus })
          : Response.json({ seasons: opts.seasons ?? [] });
      }
      return new Response('{}', { status: opts.writeStatus ?? 200 });
    },
  };
}

const THREE_SEASONS: ShowSeason[] = [
  { id: 11, seasonNumber: 1 },
  { id: 12, seasonNumber: 2 },
  { id: 13, seasonNumber: 3 },
];

function requestLines(requests: Recorded[]): string[] {
  return requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);
}

test('a watchlist removal names the seasons a fresh read returns, and an unlisted show sends nothing', async () => {
  const posts: unknown[] = [];
  const deps: SerializdDeps = {
    baseUrl: 'https://api.test',
    session: SESSION,
    fetch: async (input, init) => {
      if (init?.method === 'POST') {
        posts.push([String(input), JSON.parse(String(init.body))]);
        return Response.json({});
      }
      const page = Number(/watchlistpage_v2\/(\d+)/.exec(String(input))?.[1]);
      return Response.json({
        totalPages: 2,
        items: [
          {
            showId: page === 1 ? 1396 : 39651,
            showName: 'Show',
            seasonIds: page === 1 ? [3572] : [99528, 99529],
            dateAdded: '2026-10-27T13:11:59Z',
          },
        ],
      });
    },
  };
  expect(
    await Effect.runPromise(removeFromSerializdWatchlist(deps, tvShow({ tmdb: 39651 }))),
  ).toEqual({ status: 'ok' });
  expect(await Effect.runPromise(removeFromSerializdWatchlist(deps, tvShow({ tmdb: 1 })))).toEqual({
    status: 'skipped',
    reason: 'was not on your watchlist',
  });
  expect(posts).toEqual([
    [
      'https://api.test/watchlist/remove_v2',
      { show_id: 39651, season_ids: [99528, 99529], async: false },
    ],
  ]);
});

describe('addToSerializdWatchlist', () => {
  test('sends only numbered, non-special, non-year seasons', async () => {
    const cases: [ShowSeason[], number[]][] = [
      [
        [{ id: 10, seasonNumber: 0 }, ...THREE_SEASONS],
        [11, 12, 13],
      ],
      [
        [
          { id: 11, seasonNumber: 1 },
          { id: 90, seasonNumber: 2019 },
        ],
        [11],
      ],
      [[{ seasonNumber: 1 }, { id: 12 }, { id: 13, seasonNumber: 3 }], [13]],
    ];
    for (const [seasons, seasonIds] of cases) {
      const requests: Recorded[] = [];
      const result = await Effect.runPromise(
        addToSerializdWatchlist(
          watchlistDeps({ seasons, onRequest: (r) => requests.push(r) }),
          tvShow({ tmdb: 1396 }),
        ),
      );
      expect(requests[1].body).toEqual({ show_id: 1396, season_ids: seasonIds });
      expect(result).toEqual({ status: 'ok' });
    }
  });

  test('a show with nothing to send is a skip or an error, never a POST', async () => {
    const nothing = await Effect.runPromise(
      addToSerializdWatchlist(
        watchlistDeps({ seasons: [{ id: 10, seasonNumber: 0 }] }),
        tvShow({ tmdb: 1396 }),
      ),
    );
    expect(nothing).toEqual({
      status: 'skipped',
      reason: 'Serializd lists no watchlistable season for this show yet',
    });

    const failed: Recorded[] = [];
    const error = await Effect.runPromise(
      Effect.flip(
        addToSerializdWatchlist(
          watchlistDeps({ showStatus: 500, onRequest: (r) => failed.push(r) }),
          tvShow({ tmdb: 1396 }),
        ),
      ),
    );
    expect(error._tag).toBe('ProviderNetworkError');
    expect(requestLines(failed)).toEqual(['GET /show/1396']);

    const noTmdb: Recorded[] = [];
    expect(
      await Effect.runPromise(
        addToSerializdWatchlist(
          watchlistDeps({ seasons: THREE_SEASONS, onRequest: (r) => noTmdb.push(r) }),
          tvShow({ trakt: 1 }),
        ),
      ),
    ).toEqual({ status: 'skipped', reason: expect.stringContaining('TMDB id') });
    expect(noTmdb).toHaveLength(0);
  });
});

function editDeps(stored: Record<string, unknown>, recorded: Recorded[]): SerializdDeps {
  return {
    baseUrl: 'https://api.test',
    session: SESSION,
    fetch: async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      recorded.push({
        url,
        method,
        body:
          init?.body != null
            ? (JSON.parse(String(init.body)) as Record<string, unknown>)
            : undefined,
      });
      if (url.endsWith('/review/41')) return Response.json(stored);
      if (url.endsWith('/review/41/tags')) return Response.json({ tags: ['shinobu'] });
      return Response.json({ id: 41 });
    },
  };
}

describe('editSerializdLog', () => {
  const review = {
    id: 41,
    showId: 1396,
    dateAdded: '2026-12-01T20:00:00Z',
    backdate: '2026-12-01T20:00:00Z',
    reviewText: 'Great episode',
    rating: 8,
    containsSpoiler: true,
    isRewatch: false,
    isLog: true,
    allowsComments: false,
    episodeNumber: 3,
    like: true,
  };

  test('sends back every field it read, applies tag changes, and sends nothing when a field is missing', async () => {
    const recorded: Recorded[] = [];
    await Effect.runPromise(
      editSerializdLog(editDeps(review, recorded), {
        reviewId: 41,
        watchedAt: '2026-11-20T20:00:00.000Z',
      }),
    );
    const update = recorded.find((call) => call.url.endsWith('/show/reviews/update'));
    expect(update?.body).toEqual({
      review_id: 41,
      review_text: 'Great episode',
      rating: 8,
      contains_spoiler: true,
      backdate: '2026-11-20T20:00:00.000Z',
      is_log: true,
      is_rewatch: false,
      episode_number: 3,
      tags: ['shinobu'],
      allows_comments: false,
      like: true,
    });

    const tagged: Recorded[] = [];
    await Effect.runPromise(
      editSerializdLog(editDeps(review, tagged), {
        reviewId: 41,
        watchedAt: null,
        tags: { add: ['cosy'], remove: ['gone'] },
      }),
    );
    const tagUpdate = tagged.find((call) => call.url.endsWith('/show/reviews/update'));
    expect(tagUpdate?.body?.tags).toEqual(['shinobu', 'cosy']);

    const partial: Recorded[] = [];
    const { rating: _rating, ...withoutRating } = review;
    await expect(
      Effect.runPromise(
        editSerializdLog(editDeps(withoutRating, partial), {
          reviewId: 41,
          watchedAt: null,
          liked: false,
        }),
      ),
    ).rejects.toThrow('nothing was sent');
    expect(partial.some((call) => call.method === 'POST')).toBe(false);
  });
});
