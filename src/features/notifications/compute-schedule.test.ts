import { describe, expect, test } from 'bun:test';

import type {
  AniListUpNextInput,
  CalendarUpNextInput,
  ProgressUpNextInput,
  ReleaseUpNextInput,
  UpNextInputs,
} from '@/lib/core/up-next/types';
import type { NormalizedMediaItem } from '@/types/media';

import type { NotificationCandidate } from './compute-schedule';
import { computeNotificationSchedule, hashSchedule, notificationKind } from './compute-schedule';

const NOW = new Date('2026-07-23T12:00:00.000Z');

// Bare release dates are local calendar days, so assertions must build local wall-clock Dates rather than UTC literals.
function localTime(date: string, hours: number, minutes = 0): Date {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day, hours, minutes);
}

function localDay(from: Date, days: number): string {
  const shifted = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  const month = String(shifted.getMonth() + 1).padStart(2, '0');
  const day = String(shifted.getDate()).padStart(2, '0');
  return `${shifted.getFullYear()}-${month}-${day}`;
}

function isoOffset(hours: number): string {
  return new Date(NOW.getTime() + hours * 60 * 60 * 1000).toISOString();
}

function item(id: string, overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id,
    title: `Show ${id}`,
    coverImage: '',
    type: 'TV',
    currentProgress: 1,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: {},
    ...overrides,
  };
}

function traktInput(
  id: string,
  firstAired: string | null,
  overrides: Partial<ProgressUpNextInput['nextEpisode']> = {},
  itemOverrides: Partial<NormalizedMediaItem> = {},
): ProgressUpNextInput {
  return {
    item: item(id, itemOverrides),
    source: 'trakt',
    nextEpisode: {
      season: 1,
      number: 2,
      firstAired,
      ...overrides,
    },
  };
}

function anilistInput(
  id: string,
  airingAt: string,
  episode = 4,
  itemOverrides: Partial<NormalizedMediaItem> = {},
): AniListUpNextInput {
  return {
    item: item(id, { type: 'ANIME', currentProgress: episode - 1, ...itemOverrides }),
    status: 'CURRENT',
    nextAiring: { episode, airingAt },
    totalEpisodes: 24,
  };
}

function releaseInput(
  id: string,
  date: string,
  kind: ReleaseUpNextInput['kind'] = 'theatrical',
  itemOverrides: Partial<NormalizedMediaItem> = {},
): ReleaseUpNextInput {
  return {
    item: item(id, { title: `Film ${id}`, type: 'MOVIE', currentProgress: 0, ...itemOverrides }),
    kind,
    date,
    source: 'trakt',
  };
}

function calendarInput(
  id: string,
  firstAired: string,
  overrides: { season?: number; number?: number } = {},
  itemOverrides: Partial<NormalizedMediaItem> = {},
): CalendarUpNextInput {
  return {
    item: item(id, itemOverrides),
    source: 'trakt',
    episode: { season: 1, number: 2, firstAired, ...overrides },
  };
}

function inputs(
  progress: ProgressUpNextInput[],
  anilist: AniListUpNextInput[],
  releases: ReleaseUpNextInput[] = [],
  calendar: CalendarUpNextInput[] = [],
): UpNextInputs {
  return { progress, calendar, releases, anilist, errors: [] };
}

describe('computeNotificationSchedule', () => {
  test('schedules each episode at its exact instant inside the half-open seven-day window', () => {
    const result = computeNotificationSchedule(inputs([traktInput('a', isoOffset(72))], []), NOW);
    expect(result).toHaveLength(1);
    expect(result[0].fireInstant).toBe(isoOffset(72));

    for (const firstAired of [isoOffset(-1 / 60), isoOffset(8 * 24), isoOffset(7 * 24), null]) {
      expect(computeNotificationSchedule(inputs([traktInput('a', firstAired)], []), NOW)).toEqual(
        [],
      );
    }

    const premiere = computeNotificationSchedule(
      inputs([], [], [], [calendarInput('w1', isoOffset(48), { season: 1, number: 1 })]),
      NOW,
    );
    expect(premiere).toHaveLength(1);
    expect(premiere[0]).toMatchObject({
      kind: 'episode',
      itemId: 'w1',
      season: 1,
      episode: 1,
    });

    const bare: CalendarUpNextInput = {
      item: item('x'),
      source: 'trakt',
      episode: { season: 1, number: 1, firstAired: null },
    };
    expect(computeNotificationSchedule(inputs([], [], [], [bare]), NOW)).toHaveLength(0);
  });

  test('one airing reached by several trackers or both Trakt sources fires once; another episode still fires', () => {
    const anime = {
      progress: [
        {
          ...traktInput('trakt-1', isoOffset(24), {}, { externalIds: { tmdb: 42, tvdb: 7 } }),
        },
        {
          ...traktInput('simkl-1', isoOffset(24), {}, { externalIds: { tmdb: 42, mal: 100 } }),
          source: 'simkl' as const,
        },
      ],
      anilist: [
        anilistInput('anilist-1', isoOffset(24), 11, { externalIds: { anilist: 5, mal: 100 } }),
      ],
    };
    const crossTracker = computeNotificationSchedule(inputs(anime.progress, anime.anilist), NOW);
    expect(crossTracker).toHaveLength(1);
    expect(crossTracker[0].itemId).toBe('anilist-1');

    const airing = isoOffset(36);
    expect(
      computeNotificationSchedule(
        inputs(
          [traktInput('dup', airing)],
          [],
          [],
          [calendarInput('dup', airing, { season: 1, number: 2 })],
        ),
        NOW,
      ),
    ).toHaveLength(1);

    const twoEpisodes = computeNotificationSchedule(
      inputs(
        [traktInput('show', isoOffset(24))],
        [],
        [],
        [calendarInput('show', isoOffset(48), { season: 1, number: 3 })],
      ),
      NOW,
    );
    expect(twoEpisodes).toHaveLength(2);
    expect(twoEpisodes.map((c) => (c.kind === 'episode' ? c.episode : null))).toEqual([2, 3]);
  });
});

describe('computeNotificationSchedule — release candidates', () => {
  const RELEASE_DAY = '2026-07-30';

  function scheduleRelease(now: Date, date = RELEASE_DAY) {
    return computeNotificationSchedule(inputs([], [], [releaseInput('f1', date)]), now);
  }

  test('a release fires at 09:00 local once per kind, unless that moment passed or the kind is muted', () => {
    expect(scheduleRelease(localTime(RELEASE_DAY, 9, 1))).toEqual([]);
    expect(scheduleRelease(localTime(RELEASE_DAY, 23, 59))).toEqual([]);
    expect(scheduleRelease(localTime(RELEASE_DAY, 9, 0))).toEqual([]);

    const before = scheduleRelease(localTime(RELEASE_DAY, 8, 59));
    expect(before).toHaveLength(1);
    expect(before[0].fireInstant).toBe(localTime(RELEASE_DAY, 9).toISOString());
    expect(before[0]).toMatchObject({
      kind: 'release',
      release: 'theatrical',
      itemId: 'f1',
      title: 'Film f1',
    });

    const now = localTime('2026-07-23', 12);
    const date = localDay(now, 2);
    const shared = { externalIds: { tmdb: 555 } };
    const twoLists = computeNotificationSchedule(
      inputs(
        [],
        [],
        [
          releaseInput('trakt-film', date, 'theatrical', shared),
          releaseInput('letterboxd-film', date, 'theatrical', shared),
          releaseInput('trakt-film', date, 'digital', shared),
        ],
      ),
      now,
    );
    expect(twoLists).toHaveLength(2);
    expect(twoLists.map((c) => (c.kind === 'release' ? c.release : c.kind)).sort()).toEqual([
      'digital',
      'theatrical',
    ]);

    const muted = computeNotificationSchedule(
      inputs(
        [traktInput('e1', new Date(now.getTime() + 60 * 60 * 1000).toISOString())],
        [],
        [releaseInput('f1', date, 'theatrical'), releaseInput('f1', date, 'digital')],
      ),
      now,
      new Set(['theatrical']),
    );
    expect(muted.map(notificationKind).sort()).toEqual(['digital', 'episode']);
  });

  test('the 50-cap holds nearest-first across mixed kinds, with a season drop costing one slot', () => {
    const now = localTime('2026-07-23', 12);
    const episodes = Array.from({ length: 48 }, (_, index) =>
      traktInput(`e${index}`, new Date(now.getTime() + (index + 1) * 60 * 60 * 1000).toISOString()),
    );
    const releases = [1, 3, 5].map((days) => releaseInput(`r${days}`, localDay(now, days)));

    const result = computeNotificationSchedule(inputs(episodes, [], releases), now);

    expect(result).toHaveLength(50);
    const ids = result.map((c) => c.itemId);
    expect(ids).toContain('r1');
    expect(ids).toContain('r3');
    expect(ids).not.toContain('r5');
    expect(result.some((c) => c.kind === 'episode')).toBe(true);
    const instants = result.map((c) => new Date(c.fireInstant).getTime());
    expect(instants).toEqual([...instants].sort((a, b) => a - b));

    const dropNow = localTime('2026-07-27', 12);
    const dropDay = localDay(dropNow, 4);
    const drop = Array.from({ length: 60 }, (_, index) =>
      calendarInput('bat', localTime(dropDay, 4, index).toISOString(), {
        season: 2,
        number: index + 1,
      }),
    );
    const capped = computeNotificationSchedule(
      inputs(
        [],
        [],
        [],
        [
          ...drop,
          calendarInput('andor', localTime(localDay(dropNow, 5), 21).toISOString(), {
            season: 2,
            number: 9,
          }),
        ],
      ),
      dropNow,
    );
    expect(capped).toHaveLength(2);
    expect(capped.map((candidate) => candidate.itemId)).toEqual(['bat', 'andor']);
  });
});

describe('computeNotificationSchedule — season drops', () => {
  const now = localTime('2026-07-27', 12);
  const dropDay = localDay(now, 4);

  // Staggered by 1 minute because Trakt often spreads a season drop's first_aired timestamps.
  function seasonDrop(id: string, count: number, season = 2): CalendarUpNextInput[] {
    return Array.from({ length: count }, (_, index) =>
      calendarInput(id, localTime(dropDay, 4, index).toISOString(), {
        season,
        number: index + 1,
      }),
    );
  }

  test('one show’s same-day episodes batch into one counted notification; other shows and days stay apart', () => {
    const whole = computeNotificationSchedule(inputs([], [], [], seasonDrop('bat', 10)), now);
    expect(whole).toHaveLength(1);
    expect(whole[0]).toMatchObject({
      kind: 'episode',
      itemId: 'bat',
      season: 2,
      episode: 1,
      count: 10,
    });
    expect(whole[0].fireInstant).toBe(localTime(dropDay, 4, 0).toISOString());

    const lone = computeNotificationSchedule(inputs([], [], [], seasonDrop('bat', 1)), now);
    expect(lone).toHaveLength(1);
    expect(lone[0]).not.toHaveProperty('count');

    const twoShows = computeNotificationSchedule(
      inputs([], [], [], [...seasonDrop('bat', 4), ...seasonDrop('andor', 3)]),
      now,
    );
    expect(twoShows).toHaveLength(2);
    expect(twoShows.map((candidate) => candidate.itemId)).toEqual(['bat', 'andor']);

    const twoDays = computeNotificationSchedule(
      inputs(
        [],
        [],
        [],
        [
          calendarInput('weekly', localTime(localDay(now, 2), 21).toISOString(), {
            season: 3,
            number: 1,
          }),
          calendarInput('weekly', localTime(localDay(now, 5), 21).toISOString(), {
            season: 3,
            number: 2,
          }),
        ],
      ),
      now,
    );
    expect(twoDays).toHaveLength(2);
    expect(twoDays.every((candidate) => !('count' in candidate))).toBe(true);

    const today = localDay(now, 0);
    const halfLanded = computeNotificationSchedule(
      inputs(
        [],
        [],
        [],
        [
          calendarInput('bat', localTime(today, 9).toISOString(), { season: 2, number: 1 }),
          calendarInput('bat', localTime(today, 9, 1).toISOString(), { season: 2, number: 2 }),
          calendarInput('bat', localTime(today, 14).toISOString(), { season: 2, number: 3 }),
          calendarInput('bat', localTime(today, 15).toISOString(), { season: 2, number: 4 }),
        ],
      ),
      now,
    );
    expect(halfLanded).toHaveLength(1);
    expect(halfLanded[0]).toMatchObject({ episode: 3, count: 2 });
  });
});

describe('hashSchedule', () => {
  test('ignores input order but changes with an instant or a batch count, and is stable for a lone episode', () => {
    const a = traktInput('a', isoOffset(24));
    const b = traktInput('b', isoOffset(48));
    const forward = computeNotificationSchedule(inputs([a, b], []), NOW);
    const backward = computeNotificationSchedule(inputs([b, a], []), NOW);
    expect(hashSchedule(forward)).toBe(hashSchedule(backward));
    const changed = computeNotificationSchedule(
      inputs([a, traktInput('b', isoOffset(49))], []),
      NOW,
    );
    expect(hashSchedule(changed)).not.toBe(hashSchedule(forward));

    const single: NotificationCandidate = {
      kind: 'episode',
      itemId: 'a',
      title: 'Show a',
      season: 1,
      episode: 2,
      fireInstant: '2026-07-31T04:00:00.000Z',
    };
    expect(hashSchedule([single])).toBe('a/1/2/2026-07-31T04:00:00.000Z');

    const base: NotificationCandidate = {
      kind: 'episode',
      itemId: 'bat',
      title: 'Batman: Caped Crusader',
      season: 2,
      episode: 1,
      fireInstant: '2026-07-31T04:00:00.000Z',
    };
    expect(hashSchedule([{ ...base, count: 10 }])).not.toBe(hashSchedule([{ ...base, count: 11 }]));
    expect(hashSchedule([{ ...base, count: 10 }])).not.toBe(hashSchedule([base]));
  });
});
