import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { SerializdDeps } from './deps';
import {
  SERIALIZD_LANDED_PAGE_CAP,
  diaryHasEpisode,
  getSerializdDiary,
  serializdLogLanded,
  serializdNextPage,
} from './diary';
import { normalizeDiaryReview, type SerializdDiaryReview } from './normalize';

function deps(payload: unknown): SerializdDeps {
  return {
    baseUrl: 'https://api.test',
    session: { accessToken: 'tok', username: 'gian' },
    fetch: async () => Response.json(payload),
  };
}

const review = (over: Partial<SerializdDiaryReview> = {}): SerializdDiaryReview => ({
  reviewId: 1,
  showId: 1396,
  seasonId: 555,
  seasonName: 'Season 1',
  episodeNumber: 5,
  dateAdded: '2026-07-15T20:00:00.000Z',
  backdate: '2026-07-14T20:00:00.000Z',
  showName: 'Breaking Bad',
  ...over,
});

test('reads reviews into diary entries with a stable id and pages, and a missing username is a dead session', async () => {
  for (const like of [true, false, undefined]) {
    const page = await Effect.runPromise(
      getSerializdDiary(
        deps({
          reviews: [
            review({
              like,
              seasonName: undefined,
              showBannerImage: '/show.jpg',
              showSeasons: [
                { id: 999, seasonNumber: 9, posterPath: '/wrong.jpg' },
                { id: 555, seasonNumber: 1, name: 'First season', posterPath: '/season.jpg' },
              ],
            }),
          ],
          totalPages: 3,
        }),
        { page: 1 },
      ),
    );
    expect(page.totalPages).toBe(3);
    expect(page.readTo).toBe('2026-07-14T20:00:00.000Z');
    expect(page.entries).toHaveLength(1);
    const [entry] = page.entries;
    expect(entry.id).toBe('serializd-1');
    expect(entry.provider).toBe('serializd');
    expect(entry.liked).toBe(like === true);
    expect(entry.item.externalIds.tmdb).toBe(1396);
    expect(entry.item.type).toBe('TV');
    expect(entry.item.coverImage).toBe('https://image.tmdb.org/t/p/w342/season.jpg');
    expect(entry.watchedAt).toBe('2026-07-14T20:00:00.000Z');
    expect(entry.episodes).toEqual([5]);
    expect(entry.season).toBe(1);
  }

  expect(serializdNextPage({ entries: [], totalPages: 3 }, 1)).toBe(2);
  expect(serializdNextPage({ entries: [], totalPages: 3 }, 3)).toBeUndefined();

  const bad: SerializdDeps = {
    baseUrl: 'https://api.test',
    session: { accessToken: 'tok', username: '' },
    fetch: async () => Response.json({ reviews: [] }),
  };
  const error = await Effect.runPromise(Effect.flip(getSerializdDiary(bad, { page: 1 })));
  expect(error._tag).toBe('ProviderAuthError');
});

test('a review keeps its season identity, id and poster through every fallback', () => {
  const synthesized = normalizeDiaryReview(review({ reviewId: undefined, id: undefined }), 'now');
  expect(synthesized.id).toBe('serializd:1396:555:5:2026-07-15T20:00:00.000Z');
  expect(synthesized.item.coverImage).toBe('');

  const seasonLevel = normalizeDiaryReview(
    review({
      episodeNumber: undefined,
      seasonName: undefined,
      showSeasons: [{ id: 555, seasonNumber: 2 }],
    }),
    'now',
  );
  expect(seasonLevel.episodes).toBeUndefined();
  expect(seasonLevel.season).toBe(2);

  const cases = [
    {
      seasonId: 555,
      seasonName: undefined,
      showSeasons: [{ id: 555, seasonNumber: 0 }],
      season: 0,
      poster: '/show.jpg',
    },
    {
      seasonId: 888,
      seasonName: undefined,
      showSeasons: [{ id: 555, seasonNumber: 1, posterPath: '/wrong.jpg' }],
      season: undefined,
      poster: '/show.jpg',
    },
    {
      seasonName: 'Season 3',
      posterPath: '/legacy.jpg',
      showSeasons: null,
      season: 3,
      poster: '/legacy.jpg',
    },
    {
      seasonName: undefined,
      showSeasons: [{ id: 555, name: 'Season 2' }],
      season: 2,
      poster: '/show.jpg',
    },
  ];
  for (const { season, poster, ...raw } of cases) {
    const entry = normalizeDiaryReview(review({ ...raw, showBannerImage: '/show.jpg' }), 'now');
    expect(entry.season).toBe(season);
    expect(entry.item.coverImage).toBe(`https://image.tmdb.org/t/p/w342${poster}`);
    expect(entry.episodes).toEqual([5]);
  }
});

test('diaryHasEpisode finds a logged episode and rejects an unlogged or seasonless one (R12)', () => {
  const entries = [normalizeDiaryReview(review({ episodeNumber: 5 }), 'now')];
  expect(diaryHasEpisode(entries, { tmdbId: 1396, episodeNumber: 5, season: 1 })).toBe(true);
  expect(diaryHasEpisode(entries, { tmdbId: 1396, episodeNumber: 6, season: 1 })).toBe(false);
  expect(diaryHasEpisode(entries, { tmdbId: 999, episodeNumber: 5, season: 1 })).toBe(false);

  const seasonless = [normalizeDiaryReview(review({ seasonName: undefined }), 'now')];
  expect(diaryHasEpisode(seasonless, { tmdbId: 1396, episodeNumber: 5, season: 2 })).toBe(false);
});

describe('serializdLogLanded (plan 0124)', () => {
  const SENT = Date.parse('2026-11-20T12:00:00Z');
  const before = (hours: number) => new Date(SENT - hours * 3_600_000).toISOString();
  const after = new Date(SENT + 2_000).toISOString();
  const other = (backdate: string) => review({ showId: 99, dateAdded: backdate, backdate });
  const season2 = review({ seasonName: 'Season 2', episodeNumber: undefined, dateAdded: after });

  test('a log landed only when an entry added since the send covers its episodes', async () => {
    const cases = [
      {
        name: 'an entry added since, on page 2, landed',
        episodes: [{ season: 1, number: 5 }],
        pages: [[other(before(-1))], [review({ dateAdded: after, backdate: after })]],
        landed: true,
      },
      {
        name: 'the same episode added before the send did not land',
        episodes: [{ season: 1, number: 5 }],
        pages: [[review({ dateAdded: before(1), backdate: before(1) })], [other(before(48))]],
        landed: false,
      },
      {
        name: 'a batch’s season-level entry landed',
        episodes: [
          { season: 2, number: 1 },
          { season: 2, number: 2 },
        ],
        pages: [[season2]],
        landed: true,
      },
      {
        name: 'a batch found for one of two seasons is unknown',
        episodes: [
          { season: 1, number: 5 },
          { season: 2, number: 1 },
          { season: 2, number: 2 },
        ],
        pages: [[season2, other(before(48))]],
        landed: null,
      },
      {
        name: 'the page cap before the log’s backdate is unknown',
        episodes: [{ season: 1, number: 5 }],
        pages: Array.from({ length: SERIALIZD_LANDED_PAGE_CAP + 1 }, () => [other(after)]),
        landed: null,
      },
    ];
    for (const { name, episodes, pages, landed } of cases) {
      const reads: string[] = [];
      const result = await Effect.runPromise(
        serializdLogLanded(
          {
            baseUrl: 'https://api.test',
            session: { accessToken: 'tok', username: 'gian' },
            fetch: async (input) => {
              const page = Number(new URL(String(input)).searchParams.get('page'));
              reads.push(String(page));
              return Response.json({ reviews: pages[page - 1] ?? [], totalPages: pages.length });
            },
          },
          { tmdbId: 1396, episodes, firstSend: { at: SENT, backdate: SENT } },
        ),
      );
      expect({ name, result }).toEqual({ name, result: landed });
      expect(reads.length).toBeLessThanOrEqual(SERIALIZD_LANDED_PAGE_CAP);
    }
  });
});
