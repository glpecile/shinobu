import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';

import type { SimklDeps } from './deps';
import {
  getAllItems,
  getCalendar,
  getLastActivities,
  getMonthlyCalendar,
  getTrending,
  getUserSettings,
  lookupByExternalId,
  simklCombinedRelease,
  simklNumbersFromOne,
  simklNumberEvidence,
  type SimklEpisodeRow,
} from './reads';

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

function headersOf(call: RecordedCall): Record<string, string> {
  return (call.init?.headers ?? {}) as Record<string, string>;
}

describe('getAllItems', () => {
  test('requests the full snapshot with its params, maps type/status to path segments, and fails on pagination', async () => {
    const { deps, calls } = makeDeps(() => Response.json({}));
    await Effect.runPromise(getAllItems(deps));
    const url = calls[0]!.url;
    expect(url.origin).toBe('https://api.simkl.com');
    expect(url.pathname).toBe('/sync/all-items');
    expect(url.searchParams.get('extended')).toBe('full_anime_seasons');
    expect(url.searchParams.get('episode_watched_at')).toBe('yes');
    expect(url.searchParams.get('next_watch_info')).toBe('yes');
    expect(headersOf(calls[0]!).Authorization).toBe('Bearer tok-1');

    await Effect.runPromise(getAllItems(deps, { type: 'anime', status: 'watching' }));
    await Effect.runPromise(getAllItems(deps, { status: 'plantowatch' }));
    expect(calls[1]!.url.pathname).toBe('/sync/all-items/anime/watching');
    expect(calls[2]!.url.pathname).toBe('/sync/all-items/all/plantowatch');

    const paged = makeDeps(
      () =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Pagination-Page-Count': '4',
          },
        }),
    );
    const error = await Effect.runPromise(Effect.flip(getAllItems(paged.deps)));
    expect(error._tag).toBe('ProviderDecodeError');
    expect(error.message).toContain('full-snapshot');
  });
});

describe('authed account reads', () => {
  test('activities, settings and id lookup read with the token and parse their shapes', async () => {
    const { deps, calls } = makeDeps((input) => {
      const { pathname } = new URL(input);
      if (pathname === '/sync/activities') {
        return Response.json({
          all: '2026-07-30T06:50:38Z',
          tv_shows: { all: '2026-07-29T10:00:00Z' },
          movies: { all: null },
        });
      }
      if (pathname === '/users/settings') {
        return Response.json({
          user: { name: 'gian' },
          account: { id: 9, timezone: 'UTC', type: 'free' },
        });
      }
      return Response.json([
        {
          type: 'tv',
          title: 'House of the Dragon',
          ids: { simkl: 1197910, slug: 'house-of-the-dragon' },
        },
      ]);
    });

    const activities = await Effect.runPromise(getLastActivities(deps));
    expect(calls[0]!.url.pathname).toBe('/sync/activities');
    expect(headersOf(calls[0]!).Authorization).toBe('Bearer tok-1');
    expect(activities.all).toBe('2026-07-30T06:50:38Z');
    expect(activities.tvShows.all).toBe('2026-07-29T10:00:00Z');
    expect(activities.anime.all).toBeNull();

    const settings = await Effect.runPromise(getUserSettings(deps));
    expect(calls[1]!.url.pathname).toBe('/users/settings');
    expect(calls[1]!.init?.method).toBe('POST');
    expect(headersOf(calls[1]!).Authorization).toBe('Bearer tok-1');
    expect(settings.username).toBe('gian');
    expect(settings.accountId).toBe(9);

    const matches = await Effect.runPromise(
      lookupByExternalId(deps, { tmdb: 94997, type: 'show' }),
    );
    const url = calls[2]!.url;
    expect(url.pathname).toBe('/search/id');
    expect(url.searchParams.get('tmdb')).toBe('94997');
    expect(url.searchParams.get('type')).toBe('show');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.externalIds.simkl).toBe(1197910);
  });
});

describe('public CDN reads', () => {
  test('calendar, monthly archive and trending hit the CDN unauthenticated with only the standard params', async () => {
    const { deps, calls } = makeDeps((input) => {
      const { pathname } = new URL(input);
      if (pathname === '/calendar/v2/tv.json') {
        return Response.json({
          calendar: [
            {
              simkl_id: 1,
              date: '2026-08-02T16:00:00Z',
              finale_type: null,
              episode: { season: 1, episode: 2 },
            },
          ],
          metadata: { '1': { title: 'A', poster: 'aa/bb', ids: { simkl_id: 1 } } },
        });
      }
      if (pathname.startsWith('/calendar/')) return Response.json({ calendar: [], metadata: {} });
      if (pathname === '/discover/trending/movies/week_100.json') {
        return Response.json([
          {
            title: 'The Odyssey',
            poster: '20/20233461737b3bf5ec',
            ids: { simkl_id: 2604475, tmdb: '1368337' },
          },
          { title: 'No id — drops' },
        ]);
      }
      return Response.json([]);
    });

    const entries = await Effect.runPromise(getCalendar(deps, 'tv'));
    expect(calls[0]!.url.origin).toBe('https://data.simkl.in');
    expect(calls[0]!.url.pathname).toBe('/calendar/v2/tv.json');
    expect([...calls[0]!.url.searchParams.keys()].sort()).toEqual([
      'app-name',
      'app-version',
      'client_id',
    ]);
    expect(entries[0]!.date).toBe('2026-08-02T16:00:00Z');

    await Effect.runPromise(getMonthlyCalendar(deps, 'tv', 2026, 3));
    expect(calls[1]!.url.origin).toBe('https://data.simkl.in');
    expect(calls[1]!.url.pathname).toBe('/calendar/v2/2026/03/tv.json');

    const items = await Effect.runPromise(getTrending(deps, 'movies'));
    expect(calls[2]!.url.origin).toBe('https://data.simkl.in');
    expect(calls[2]!.url.pathname).toBe('/discover/trending/movies/week_100.json');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'simkl-2604475',
      title: 'The Odyssey',
      coverImage: 'https://simkl.in/posters/20/20233461737b3bf5ec_m.webp',
      type: 'MOVIE',
      externalIds: { simkl: 2604475, tmdb: 1368337 },
    });

    await Effect.runPromise(getTrending(deps, 'tv', { interval: 'today' }));
    await Effect.runPromise(getTrending(deps, 'anime', { interval: 'month' }));
    expect(calls[3]!.url.pathname).toBe('/discover/trending/tv/today_100.json');
    expect(calls[4]!.url.pathname).toBe('/discover/trending/anime/month_100.json');
    for (const call of calls) expect(headersOf(call).Authorization).toBeUndefined();
  });
});

describe('simklNumbersFromOne', () => {
  const episode = (n: number, date: string) => ({ episode: n, type: 'episode', date });

  test('regular episodes alone, or specials after episode 1, number from one', () => {
    expect(simklNumbersFromOne([episode(1, '2026-10-01'), episode(2, '2026-10-08')])).toBe(true);
    expect(
      simklNumbersFromOne([
        episode(1, '2026-10-01'),
        { episode: 1, type: 'special', date: '2026-10-20' },
      ]),
    ).toBe(true);
  });

  test('a special on or before episode 1, or an undated one, shifts the numbers', () => {
    expect(
      simklNumbersFromOne([
        episode(1, '2023-07-10'),
        { episode: 1, type: 'special', date: '2023-07-03' },
      ]),
    ).toBe(false);
    expect(
      simklNumbersFromOne([episode(1, '2026-10-01'), { episode: 1, type: 'special', date: null }]),
    ).toBe(false);
    expect(simklNumbersFromOne([])).toBe(false);
  });
});

describe('simklNumberEvidence', () => {
  const simklNumbersMatchSchedule = (
    rows: readonly SimklEpisodeRow[],
    dates: AniListEpisodeSchedule,
    numbers: readonly number[],
  ) => numbers.every((number) => simklNumberEvidence(rows, dates)(number) != null);
  const episode = (n: number, date: string) => ({ episode: n, type: 'episode', date });
  const special = (date: string) => ({ episode: 1, type: 'special', date });
  const scheduleOf = (...days: string[]) => ({
    episodes: null,
    airing: days.map((day, index) => ({ episode: index + 1, airingAt: Date.parse(day) / 1000 })),
  });

  test('a recap that AniList does not count keeps the numbers, a counted prologue shifts them', () => {
    const rows = [
      special('2026-10-01'),
      episode(1, '2026-10-08'),
      episode(2, '2026-10-15'),
      episode(3, '2026-10-22'),
    ];
    const recap = scheduleOf('2026-10-08', '2026-10-15', '2026-10-22');
    expect(simklNumbersMatchSchedule(rows, recap, [1, 2, 3])).toBe(true);
    const prologue = scheduleOf('2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22');
    for (const n of [1, 2, 3, 4]) {
      expect([n, simklNumbersMatchSchedule(rows, prologue, [n])]).toEqual([n, false]);
    }
  });

  test('an AniList list that leaves out episodes matches only before the gap', () => {
    const rows = [
      episode(1, '2026-01-20'),
      episode(2, '2026-02-20'),
      episode(3, '2026-03-20'),
      episode(4, '2026-04-20'),
    ];
    const gap = scheduleOf('2026-01-20', '2026-03-20');
    expect(simklNumbersMatchSchedule(rows, gap, [1])).toBe(true);
    expect(simklNumbersMatchSchedule(rows, gap, [2])).toBe(false);
    expect(simklNumbersMatchSchedule(rows, gap, [1, 2])).toBe(false);
    expect(simklNumbersMatchSchedule(rows, gap, [4])).toBe(false);
  });

  test('episodes a day apart match the closest date only', () => {
    const rows = [
      episode(1, '2026-01-05'),
      episode(2, '2026-02-05'),
      episode(3, '2026-03-05'),
      episode(4, '2026-04-05'),
    ];
    const bunched = scheduleOf('2026-01-05', '2026-03-04', '2026-03-05', '2026-03-06');
    expect(simklNumbersMatchSchedule(rows, bunched, [3])).toBe(true);
    expect(simklNumbersMatchSchedule(rows, bunched, [2])).toBe(false);
    expect(simklNumbersMatchSchedule(rows, bunched, [4])).toBe(false);
  });

  test('dates that cannot settle a number leave it to the specials', () => {
    const batch = [episode(1, '2026-10-01'), episode(2, '2026-10-01')];
    const sameDay = scheduleOf('2026-10-01', '2026-10-01');
    expect(simklNumbersMatchSchedule(batch, sameDay, [2])).toBe(true);
    expect(simklNumbersMatchSchedule([special('2026-10-01'), ...batch], sameDay, [2])).toBe(false);
    expect(simklNumbersMatchSchedule(batch, scheduleOf(), [2])).toBe(true);
    expect(simklNumbersMatchSchedule([], scheduleOf(), [1])).toBe(false);
  });

  test('disjoint air dates for the same episode number do not match', () => {
    const rows = [episode(1, '2026-10-08')];
    const earlier = scheduleOf('2026-10-01');
    expect(simklNumbersMatchSchedule(rows, earlier, [1])).toBe(false);
    const otherYear = [episode(1, '2025-04-01'), episode(2, '2025-04-08')];
    expect(simklNumbersMatchSchedule(otherYear, scheduleOf('2026-04-01', '2026-04-08'), [1])).toBe(
      false,
    );
  });
});

describe('simklCombinedRelease', () => {
  const special = [{ episode: 1, type: 'episode', date: '2026-12-31T00:00:00+09:00' }];
  const release = (...times: string[]) => ({
    episodes: 2,
    duration: 24,
    airing: times.map((time, index) => ({
      episode: index + 1,
      airingAt: Date.parse(time) / 1000,
    })),
  });
  const karenOgre = release('2026-12-31T12:00:00Z', '2026-12-31T12:30:00Z');

  test('two AniList episodes of one 50 minute special end at episode 2', () => {
    expect(simklCombinedRelease(special, karenOgre, 50)).toBe(2);
  });

  test('a missing second episode, a weekly release and an unknown length are not combined', () => {
    expect(simklCombinedRelease(special, karenOgre, 24)).toBeNull();
    expect(simklCombinedRelease(special, karenOgre, null)).toBeNull();
    const weekly = release('2026-12-31T12:00:00Z', '2027-01-07T12:00:00Z');
    expect(simklCombinedRelease(special, weekly, 50)).toBeNull();
    const two = [...special, { ...special[0], episode: 2 }];
    expect(simklCombinedRelease(two, karenOgre, 50)).toBeNull();
    expect(simklCombinedRelease(special, { ...karenOgre, episodes: 3 }, 50)).toBeNull();
  });
});
