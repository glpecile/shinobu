import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { NormalizedMediaItem } from '@/types/media';
import type { SerializdDeps, SerializdSession } from './deps';
import { addToSerializdWatchlist, editSerializdLog, logToSerializd } from './writes';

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

    // GET season, then POST episode_log/add, then POST reviews/add — order matters (R8).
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
  });

  test('does not mark a rewatch by default', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ onRequest: (r) => requests.push(r) });
    await Effect.runPromise(
      logToSerializd(deps, tvShow({ tmdb: 1396 }), { episode: { season: 1, number: 1 } }),
    );
    expect(requests[2].body).toMatchObject({ is_rewatch: false, like: false });
  });

  test('a season id the caller already read is not read again', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ onRequest: (r) => requests.push(r) });
    await Effect.runPromise(
      logToSerializd(deps, tvShow({ tmdb: 1396 }), {
        episode: { season: 1, number: 5 },
        seasonIds: new Map([[1, 777]]),
      }),
    );
    expect(requests.some((r) => r.url.includes('/season/'))).toBe(false);
    expect(requests[0].body).toMatchObject({ season_id: 777 });
  });

  test('a null seasonId is a skipped value — not a throw, not ok — and skips the writes', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ seasonId: null, onRequest: (r) => requests.push(r) });

    const result = await Effect.runPromise(
      logToSerializd(deps, tvShow({ tmdb: 1396 }), { episode: { season: 9, number: 1 } }),
    );
    expect(result.status).toBe('skipped');
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/show/1396/season/9']);
  });

  test('an item without a tmdb id is skipped with a no-tmdb reason', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ onRequest: (r) => requests.push(r) });

    const result = await Effect.runPromise(
      logToSerializd(deps, tvShow({ trakt: 1 }), { episode: { season: 1, number: 1 } }),
    );
    expect(result).toEqual({
      status: 'skipped',
      reason: expect.stringContaining('TMDB id'),
    });
    expect(requests).toHaveLength(0);
  });

  test('a year-based season number is a permanent skip', async () => {
    const result = await Effect.runPromise(
      logToSerializd(fakeDeps({}), tvShow({ tmdb: 1396 }), {
        episode: { season: 2019, number: 3 },
      }),
    );
    expect(result.status).toBe('skipped');
  });

  test('episode-log ok but diary-add failure is a partial-write error, not ok', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ reviewStatus: 500, onRequest: (r) => requests.push(r) });

    const error = await Effect.runPromise(
      Effect.flip(
        logToSerializd(deps, tvShow({ tmdb: 1396 }), { episode: { season: 1, number: 5 } }),
      ),
    );
    // The episode WAS marked watched, so this is a genuine partial write — the
    // diary entry is absent and reconcile must re-attempt it (R8/R12).
    expect(requests.map((r) => new URL(r.url).pathname)).toContain('/episode_log/add');
    expect(error._tag).toBe('ProviderNetworkError');
  });

  test('a 401 mid-write is a reconnect auth error naming Serializd', async () => {
    const deps = fakeDeps({ episodeLogStatus: 401 });
    const error = await Effect.runPromise(
      Effect.flip(
        logToSerializd(deps, tvShow({ tmdb: 1396 }), { episode: { season: 1, number: 5 } }),
      ),
    );
    expect(error._tag).toBe('ProviderAuthError');
    expect(error.message).toContain('serializd');
  });

  test('a whole-season batch marks episodes watched AND writes a season-level diary entry', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ onRequest: (r) => requests.push(r) });

    const result = await Effect.runPromise(
      logToSerializd(deps, tvShow({ tmdb: 1396 }), {
        episodes: [
          { season: 1, number: 1 },
          { season: 1, number: 2 },
        ],
      }),
    );
    expect(result).toEqual({ status: 'ok' });
    const paths = requests.map((r) => new URL(r.url).pathname);
    // A whole-season log still produces a diary entry (the reported bug: it
    // used to only mark watched via /watched_v2 with no diary row).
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
  });

  test('a single-episode log writes an episode-level diary entry (episode_number set)', async () => {
    const requests: Recorded[] = [];
    const deps = fakeDeps({ onRequest: (r) => requests.push(r) });
    await Effect.runPromise(
      logToSerializd(deps, tvShow({ tmdb: 1396 }), {
        // The TV UI passes a one-element `episodes` array, not `episode` — this
        // must still create a diary row (the reported bug).
        episodes: [{ season: 1, number: 5 }],
      }),
    );
    const paths = requests.slice(0, 3).map((r) => new URL(r.url).pathname);
    expect(paths).toEqual(['/show/1396/season/1', '/episode_log/add', '/show/reviews/add']);
    expect(requests[2].body).toMatchObject({ episode_number: 5 });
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

describe('addToSerializdWatchlist', () => {
  test('specials (season 0) are never sent — Serializd itself says "Specials not affected"', async () => {
    const requests: Recorded[] = [];
    const deps = watchlistDeps({
      seasons: [{ id: 10, seasonNumber: 0 }, ...THREE_SEASONS],
      onRequest: (r) => requests.push(r),
    });

    const result = await Effect.runPromise(addToSerializdWatchlist(deps, tvShow({ tmdb: 1396 })));
    expect(requests[1].body).toEqual({ show_id: 1396, season_ids: [11, 12, 13] });
    expect(result).toEqual({ status: 'ok' });
  });

  test('a year-based season is never sent', async () => {
    const requests: Recorded[] = [];
    const deps = watchlistDeps({
      seasons: [
        { id: 11, seasonNumber: 1 },
        { id: 90, seasonNumber: 2019 },
      ],
      onRequest: (r) => requests.push(r),
    });

    await Effect.runPromise(addToSerializdWatchlist(deps, tvShow({ tmdb: 1396 })));
    expect(requests[1].body).toEqual({ show_id: 1396, season_ids: [11] });
  });

  test('a season with no usable id or number is dropped rather than guessed at', async () => {
    const requests: Recorded[] = [];
    const deps = watchlistDeps({
      seasons: [
        { seasonNumber: 1 },
        { id: 12 },
        { id: 13, seasonNumber: 3 },
      ],
      onRequest: (r) => requests.push(r),
    });

    await Effect.runPromise(addToSerializdWatchlist(deps, tvShow({ tmdb: 1396 })));
    expect(requests[1].body).toEqual({ show_id: 1396, season_ids: [13] });
  });

  test('a catalogue with nothing watchlistable is a reasoned skip', async () => {
    const deps = watchlistDeps({ seasons: [{ id: 10, seasonNumber: 0 }] });
    const result = await Effect.runPromise(addToSerializdWatchlist(deps, tvShow({ tmdb: 1396 })));
    expect(result).toEqual({
      status: 'skipped',
      reason: 'Serializd lists no watchlistable season for this show yet',
    });
  });

  test('a failed show enumeration is an error outcome with NO POST', async () => {
    const requests: Recorded[] = [];
    const deps = watchlistDeps({ showStatus: 500, onRequest: (r) => requests.push(r) });

    const error = await Effect.runPromise(
      Effect.flip(addToSerializdWatchlist(deps, tvShow({ tmdb: 1396 }))),
    );
    expect(error._tag).toBe('ProviderNetworkError');
    expect(requestLines(requests)).toEqual(['GET /show/1396']);
  });

  test('an item without a tmdb id is skipped with a no-tmdb reason and no network at all', async () => {
    const requests: Recorded[] = [];
    const deps = watchlistDeps({ seasons: THREE_SEASONS, onRequest: (r) => requests.push(r) });

    const result = await Effect.runPromise(addToSerializdWatchlist(deps, tvShow({ trakt: 1 })));
    expect(result).toEqual({
      status: 'skipped',
      reason: expect.stringContaining('TMDB id'),
    });
    expect(requests).toHaveLength(0);
  });
});

function editDeps(diaryReview: Record<string, unknown>, recorded: Recorded[]): SerializdDeps {
  return {
    baseUrl: 'https://api.test',
    session: SESSION,
    fetch: async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      recorded.push({
        url,
        method,
        body: init?.body != null ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
      });
      if (url.includes('/diary')) return Response.json({ reviews: [diaryReview], totalPages: 1 });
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

  test('sends back every field it read and changes only the date', async () => {
    const recorded: Recorded[] = [];
    await Effect.runPromise(
      editSerializdLog(editDeps(review, recorded), {
        reviewId: 41,
        loggedAt: review.backdate,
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
  });

  test('applies tag changes to the current tags', async () => {
    const recorded: Recorded[] = [];
    await Effect.runPromise(
      editSerializdLog(editDeps(review, recorded), {
        reviewId: 41,
        loggedAt: review.backdate,
        watchedAt: null,
        tags: { add: ['cosy'], remove: ['gone'] },
      }),
    );
    const update = recorded.find((call) => call.url.endsWith('/show/reviews/update'));
    expect(update?.body?.tags).toEqual(['shinobu', 'cosy']);
  });

  test('sends nothing when the read lacks a field the update replaces', async () => {
    const recorded: Recorded[] = [];
    const { rating: _rating, ...partial } = review;
    await expect(
      Effect.runPromise(
        editSerializdLog(editDeps(partial, recorded), {
          reviewId: 41,
          loggedAt: review.backdate,
          watchedAt: null,
          liked: false,
        }),
      ),
    ).rejects.toThrow('nothing was sent');
    expect(recorded.some((call) => call.method === 'POST')).toBe(false);
  });

  test('reads past page 5 for an older log, and stops below its date', async () => {
    const pages: number[] = [];
    const newer = { ...review, id: 9, backdate: '2026-12-05T20:00:00Z' };
    const deps: SerializdDeps = {
      baseUrl: 'https://api.test',
      session: SESSION,
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.includes('/diary')) {
          const page = Number(url.searchParams.get('page'));
          pages.push(page);
          return Response.json({ reviews: [page === 8 ? review : newer], totalPages: 40 });
        }
        if (url.pathname.endsWith('/review/41/tags')) return Response.json({ tags: [] });
        return Response.json({ id: 41 });
      },
    };
    await Effect.runPromise(
      editSerializdLog(deps, { reviewId: 41, loggedAt: review.backdate, watchedAt: null, liked: false }),
    );
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
