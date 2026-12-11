import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';
import { normalizeCurrentAnimeEntry } from '@/lib/providers/anilist/normalize';

import {
  calendarWeek,
  computeUpNext,
  identityKeys,
  nextSplitChange,
  selectUpNextPool,
  withinPremiereWindow,
} from './compute';
import { entryLabel } from './entry';
import type {
  AniListUpNextInput,
  CalendarUpNextInput,
  ProgressUpNextInput,
  ReleaseUpNextInput,
  UpNextEntry,
  UpNextEpisode,
  UpNextInputs,
} from './types';

const NOW = new Date(2026, 6, 23, 20, 0);

function localInstant(year: number, month: number, day: number, hours = 0, minutes = 0): string {
  return new Date(year, month - 1, day, hours, minutes).toISOString();
}

function show(traktId: number, overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: `trakt-${traktId}`,
    title: `Show ${traktId}`,
    coverImage: '',
    type: 'TV',
    currentProgress: 4,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T12:00:00.000Z',
    externalIds: { trakt: traktId },
    ...overrides,
  };
}

function anime(
  anilistId: number,
  overrides: Partial<NormalizedMediaItem> = {},
): NormalizedMediaItem {
  return {
    id: `anilist-${anilistId}`,
    title: `Anime ${anilistId}`,
    coverImage: '',
    type: 'ANIME',
    currentProgress: 5,
    progressUnit: 'episode',
    lastUpdated: '2026-07-21T12:00:00.000Z',
    externalIds: { anilist: anilistId },
    ...overrides,
  };
}

function inputs(overrides: Partial<UpNextInputs> = {}): UpNextInputs {
  return {
    progress: [],
    calendar: [],
    releases: [],
    anilist: [],
    errors: [],
    ...overrides,
  };
}

function progressInput(
  item: NormalizedMediaItem,
  nextEpisode?: ProgressUpNextInput['nextEpisode'],
  overrides: Partial<ProgressUpNextInput> = {},
): ProgressUpNextInput {
  return {
    item,
    source: 'trakt',
    ...(nextEpisode != null ? { nextEpisode } : {}),
    ...overrides,
  };
}

function anilistInput(
  item: NormalizedMediaItem,
  overrides: Partial<AniListUpNextInput> = {},
): AniListUpNextInput {
  return {
    item,
    status: 'CURRENT',
    nextAiring: null,
    totalEpisodes: null,
    ...overrides,
  };
}

function calendarInput(
  item: NormalizedMediaItem,
  episode: CalendarUpNextInput['episode'],
  overrides: Partial<CalendarUpNextInput> = {},
): CalendarUpNextInput {
  return { item, source: 'trakt', episode, ...overrides };
}

function film(traktId: number, overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: `trakt-${traktId}`,
    title: `Film ${traktId}`,
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T12:00:00.000Z',
    externalIds: { trakt: traktId },
    ...overrides,
  };
}

function releaseInput(
  item: NormalizedMediaItem,
  kind: ReleaseUpNextInput['kind'],
  date: string,
  source: ReleaseUpNextInput['source'] = 'trakt',
): ReleaseUpNextInput {
  return { item, kind, date, source };
}

function releaseOf(entry: UpNextEntry) {
  if (entry.kind !== 'release') {
    throw new Error(`expected a release entry, got ${entry.kind}`);
  }
  return entry.release;
}

function episodeOf(entry: UpNextEntry): UpNextEpisode {
  if (entry.kind !== 'episode') {
    throw new Error(`expected an episode entry, got ${entry.kind}`);
  }
  return entry.episode;
}

function upcoming(id: number, month: number, day: number) {
  return computeUpNext(
    inputs({
      calendar: [
        calendarInput(show(id), {
          season: 1,
          number: 2,
          firstAired: localInstant(2026, month, day, 12, 0),
        }),
      ],
    }),
    NOW,
  ).calendar;
}

function upcomingAt(id: number, instant: string): UpNextEntry[] {
  return computeUpNext(
    inputs({ calendar: [calendarInput(show(id), { season: 1, number: 2, firstAired: instant })] }),
    NOW,
  ).calendar;
}

function simklShow(
  simklId: number,
  overrides: Partial<NormalizedMediaItem> = {},
): NormalizedMediaItem {
  return {
    id: `simkl-${simklId}`,
    title: `Simkl Show ${simklId}`,
    coverImage: '',
    type: 'TV',
    currentProgress: 4,
    progressUnit: 'episode',
    lastUpdated: '2026-07-21T12:00:00.000Z',
    externalIds: { simkl: simklId },
    ...overrides,
  };
}

describe('computeUpNext — Trakt shows', () => {
  test('a progress pointer yields one Continue Watching entry only once its episode has aired', () => {
    const data = computeUpNext(
      inputs({
        progress: [
          progressInput(show(1), {
            season: 2,
            number: 3,
            title: 'The Third',
            firstAired: localInstant(2026, 7, 22, 21, 0),
            runtime: 48,
          }),
        ],
      }),
      NOW,
    );
    expect(data.continueWatching).toHaveLength(1);
    expect(data.calendar).toHaveLength(0);
    expect(data.continueWatching[0]).toMatchObject({
      source: 'trakt',
      status: 'aired',
      episode: { season: 2, number: 3, title: 'The Third', runtime: 48 },
    });

    for (const progress of [
      progressInput(show(2), {
        season: 3,
        number: 1,
        firstAired: localInstant(2026, 7, 25, 21, 0),
      }),
      progressInput(show(3)),
      progressInput(show(4), { season: 1, number: 9, firstAired: null }),
    ]) {
      const excluded = computeUpNext(inputs({ progress: [progress] }), NOW);
      expect(excluded.continueWatching).toHaveLength(0);
      expect(excluded.calendar).toHaveLength(0);
    }

    expect(
      computeUpNext(
        inputs({ calendar: [calendarInput(show(7), { season: 1, number: 2, firstAired: null })] }),
        NOW,
      ).calendar,
    ).toEqual([]);

    const behind = computeUpNext(
      inputs({
        progress: [
          progressInput(
            show(70),
            { season: 1, number: 5, firstAired: localInstant(2026, 7, 20) },
            { episodesBehind: 3 },
          ),
          progressInput(
            show(71),
            { season: 1, number: 5, firstAired: localInstant(2026, 7, 20) },
            { episodesBehind: 0 },
          ),
        ],
      }),
      NOW,
    );
    const byTrakt = new Map(
      behind.continueWatching.map((entry) => [entry.item.externalIds.trakt, entry]),
    );
    expect(byTrakt.get(70)).toMatchObject({ episodesBehind: 3 });
    const zero = byTrakt.get(71);
    expect(zero?.kind).toBe('episode');
    expect(zero?.kind === 'episode' ? zero.episodesBehind : null).toBeUndefined();
  });

  test('Continue Watching leads with new episodes, then most recently watched', () => {
    const backlog = localInstant(2026, 7, 10, 12, 0);
    const data = computeUpNext(
      inputs({
        progress: [
          progressInput(show(9, { lastUpdated: '2026-07-18T00:00:00.000Z' }), {
            season: 1,
            number: 2,
            firstAired: backlog,
          }),
          progressInput(show(10, { lastUpdated: '2026-07-22T00:00:00.000Z' }), {
            season: 1,
            number: 3,
            firstAired: backlog,
          }),
          progressInput(show(11, { lastUpdated: '2026-07-01T00:00:00.000Z' }), {
            season: 2,
            number: 1,
            firstAired: localInstant(2026, 7, 20, 12, 0),
          }),
          progressInput(show(12, { lastUpdated: '2026-07-01T00:00:00.000Z' }), {
            season: 2,
            number: 1,
            firstAired: localInstant(2026, 7, 22, 12, 0),
          }),
        ],
      }),
      NOW,
    );
    expect(data.continueWatching.map((entry) => entry.item.externalIds.trakt)).toEqual([
      12, 11, 10, 9,
    ]);
  });
});

describe('computeUpNext — the Trakt my-calendars source (U4/KTD-2)', () => {
  test('Calendar holds airings from now through six days out, never earlier today or beyond', () => {
    const earlier = computeUpNext(
      inputs({
        calendar: [
          calendarInput(show(102, { currentProgress: 0 }), {
            season: 1,
            number: 1,
            firstAired: localInstant(2026, 7, 23, 9, 0),
          }),
        ],
      }),
      NOW,
    );
    expect(earlier.continueWatching).toHaveLength(0);
    expect(earlier.calendar).toHaveLength(0);
    expect(upcoming(103, 7, 30)).toHaveLength(0);
    expect(upcoming(104, 7, 29)).toHaveLength(1);
  });
});

describe('computeUpNext — film releases (U5/R3)', () => {
  test('a film yields one labelled entry per release kind from today on, uncollapsed without a TMDB id', () => {
    const item = film(300, { externalIds: { trakt: 300, tmdb: 5000 } });
    const data = computeUpNext(
      inputs({
        releases: [
          releaseInput(item, 'theatrical', '2026-07-24'),
          releaseInput(item, 'digital', '2026-07-26'),
        ],
      }),
      NOW,
    );
    expect(data.calendar).toHaveLength(2);
    expect(data.calendar.map(releaseOf)).toEqual([
      { kind: 'theatrical', date: '2026-07-24' },
      { kind: 'digital', date: '2026-07-26' },
    ]);
    expect(data.calendar.map((entry) => entry.id)).toEqual([
      'trakt-300-theatrical',
      'trakt-300-digital',
    ]);
    expect(data.calendar.map(entryLabel)).toEqual(['In theaters', 'Streaming']);

    const noTmdb = computeUpNext(
      inputs({
        releases: [
          releaseInput(film(302), 'theatrical', '2026-07-24'),
          releaseInput(film(303), 'theatrical', '2026-07-24'),
        ],
      }),
      NOW,
    );
    expect(noTmdb.calendar).toHaveLength(2);

    const past = computeUpNext(
      inputs({
        releases: [
          releaseInput(film(304), 'theatrical', '2026-07-22'),
          releaseInput(film(305), 'digital', '2026-07-01'),
        ],
      }),
      NOW,
    );
    expect(past.calendar).toEqual([]);
    expect(past.continueWatching).toEqual([]);

    const today = computeUpNext(
      inputs({ releases: [releaseInput(film(306), 'theatrical', '2026-07-23')] }),
      NOW,
    );
    expect(today.calendar).toHaveLength(1);
    expect(today.continueWatching).toEqual([]);
  });

  test('duplicate releases collapse per kind, never into episodes, and Calendar sorts by instant', () => {
    const ids = { trakt: 301, tmdb: 5001 };
    const collapsed = computeUpNext(
      inputs({
        releases: [
          releaseInput(
            film(301, {
              id: 'letterboxd-film-301',
              externalIds: ids,
              title: 'Film 301 (Letterboxd)',
            }),
            'theatrical',
            '2026-07-24',
            'letterboxd',
          ),
          releaseInput(film(301, { externalIds: ids }), 'theatrical', '2026-07-24'),
          releaseInput(film(301, { externalIds: ids }), 'digital', '2026-07-27'),
        ],
      }),
      NOW,
    );
    expect(collapsed.calendar.map(releaseOf).map((release) => release.kind)).toEqual([
      'theatrical',
      'digital',
    ]);
    expect(collapsed.calendar[0].source).toBe('letterboxd');
    expect(collapsed.calendar.map((entry) => entry.twinIds)).toEqual([
      ['trakt-301'],
      ['letterboxd-film-301'],
    ]);

    const interleaved = computeUpNext(
      inputs({
        calendar: [
          calendarInput(show(310), {
            season: 1,
            number: 2,
            firstAired: localInstant(2026, 7, 24, 23, 30),
          }),
          calendarInput(show(311), {
            season: 1,
            number: 2,
            firstAired: localInstant(2026, 7, 26, 12, 0),
          }),
        ],
        releases: [
          releaseInput(film(312), 'theatrical', '2026-07-25'),
          releaseInput(film(313), 'digital', '2026-07-24'),
        ],
      }),
      NOW,
    );
    expect(interleaved.calendar.map((entry) => entry.item.externalIds.trakt)).toEqual([
      313, 310, 312, 311,
    ]);

    const sharedTmdb = computeUpNext(
      inputs({
        calendar: [
          calendarInput(
            simklShow(1, { externalIds: { simkl: 1, tmdb: 700 } }),
            { season: 1, number: 2, firstAired: localInstant(2026, 7, 25, 12) },
            { source: 'simkl' },
          ),
          calendarInput(show(2, { externalIds: { trakt: 2, tmdb: 701 } }), {
            season: 1,
            number: 2,
            firstAired: localInstant(2026, 7, 25, 12),
          }),
        ],
        releases: [
          releaseInput(
            film(10, { externalIds: { trakt: 10, tmdb: 700 } }),
            'digital',
            '2026-07-26',
          ),
          releaseInput(
            film(11, { id: 'simkl-11', externalIds: { simkl: 11, tmdb: 701 } }),
            'digital',
            '2026-07-27',
            'simkl',
          ),
          releaseInput(
            film(12, { externalIds: { trakt: 12, tmdb: 702 } }),
            'theatrical',
            '2026-07-28',
          ),
        ],
        anilist: [
          anilistInput(anime(3), {
            nextAiring: { episode: 6, airingAt: localInstant(2026, 7, 25, 9) },
            tmdbId: 702,
          }),
        ],
      }),
      NOW,
    );
    expect(sharedTmdb.calendar.map((entry) => entry.id)).toEqual([
      'anilist-3-e6',
      'simkl-1-s1e2',
      'trakt-2-s1e2',
      'trakt-10-digital',
      'simkl-11-digital',
      'trakt-12-theatrical',
    ]);

    const untouched = computeUpNext(
      inputs({
        calendar: [
          calendarInput(show(20), { season: 1, number: 2, firstAired: localInstant(2026, 7, 25) }),
        ],
        releases: [
          releaseInput(
            film(21, { externalIds: { trakt: 21, tmdb: 900 } }),
            'theatrical',
            '2026-07-26',
          ),
          releaseInput(
            film(22, { id: 'simkl-22', externalIds: { simkl: 22, tmdb: 900 } }),
            'theatrical',
            '2026-07-26',
            'simkl',
          ),
        ],
      }),
      NOW,
    );
    expect(untouched.calendar.map((entry) => [entry.id, entry.twinIds])).toEqual([
      ['trakt-20-s1e2', undefined],
      ['trakt-21-theatrical', ['simkl-22']],
    ]);
  });
});

describe('computeUpNext — timezone boundaries (todos/006)', () => {
  test('aired means the instant passed locally; a date-only air date is local midnight', () => {
    const now = new Date('2026-07-23T23:00:00.000Z');
    const origin = computeUpNext(
      inputs({
        progress: [
          progressInput(show(11), {
            season: 1,
            number: 4,
            firstAired: '2026-07-24T00:00:00.000+09:00',
          }),
        ],
        calendar: [
          calendarInput(show(12), {
            season: 1,
            number: 4,
            firstAired: '2026-07-24T09:00:00.000+09:00',
          }),
        ],
      }),
      now,
    );
    expect(origin.continueWatching.map((entry) => entry.item.externalIds.trakt)).toEqual([11]);
    expect(origin.calendar.map((entry) => entry.item.externalIds.trakt)).toEqual([12]);

    const dateLine = computeUpNext(
      inputs({
        progress: [
          progressInput(show(13), {
            season: 1,
            number: 4,
            firstAired: '2026-07-24T10:00:00.000+14:00',
          }),
        ],
      }),
      new Date('2026-07-23T21:00:00.000Z'),
    );
    expect(dateLine.continueWatching).toHaveLength(1);
    expect(dateLine.calendar).toHaveLength(0);

    const dateOnly = computeUpNext(
      inputs({
        calendar: [calendarInput(show(14), { season: 1, number: 2, firstAired: '2026-07-24' })],
      }),
      NOW,
    );
    expect(dateOnly.calendar).toHaveLength(1);
    expect(dateOnly.continueWatching).toHaveLength(0);
  });
});

describe('computeUpNext — AniList entries (KTD-3)', () => {
  test('with an airing pointer, back episodes are aired, the frontier waits for its instant, past it is unknowable', () => {
    const back = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(1, { currentProgress: 5 }), {
            nextAiring: { episode: 9, airingAt: localInstant(2026, 7, 26, 12, 0) },
            totalEpisodes: 12,
          }),
        ],
      }),
      NOW,
    );
    expect(back.continueWatching).toHaveLength(1);
    expect(back.continueWatching[0]).toMatchObject({
      source: 'anilist',
      status: 'aired',
      episode: { number: 6 },
      episodesBehind: 3,
    });
    expect(episodeOf(back.continueWatching[0]).season).toBeUndefined();
    expect(episodeOf(back.continueWatching[0]).firstAired).toBeUndefined();

    const frontier = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(2, { currentProgress: 5 }), {
            nextAiring: { episode: 6, airingAt: localInstant(2026, 7, 25, 12, 0) },
            totalEpisodes: 12,
          }),
        ],
      }),
      NOW,
    );
    expect(frontier.continueWatching).toHaveLength(0);
    expect(frontier.calendar).toHaveLength(1);
    expect(episodeOf(frontier.calendar[0]).number).toBe(6);

    const past = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(4, { currentProgress: 6 }), {
            nextAiring: { episode: 6, airingAt: localInstant(2026, 7, 25, 12, 0) },
            totalEpisodes: 12,
          }),
        ],
      }),
      NOW,
    );
    expect(past.continueWatching).toHaveLength(0);
    expect(past.calendar).toHaveLength(0);

    const aired = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(74), {
            nextAiring: { episode: 6, airingAt: localInstant(2026, 7, 22, 20) },
            totalEpisodes: 12,
          }),
        ],
      }),
      NOW,
    );
    expect(aired.continueWatching[0]).toMatchObject({ episodesBehind: 1 });
  });

  test('without a pointer, a known total decides; a hiatus or a film is excluded rather than guessed', () => {
    const remaining = computeUpNext(
      inputs({
        anilist: [anilistInput(anime(5, { currentProgress: 3 }), { totalEpisodes: 12 })],
      }),
      NOW,
    );
    expect(remaining.continueWatching).toHaveLength(1);
    expect(episodeOf(remaining.continueWatching[0])).toEqual({ number: 4 });
    expect(remaining.continueWatching[0]).toMatchObject({ episodesBehind: 9 });

    for (const entry of [
      anilistInput(anime(6, { currentProgress: 12 }), { totalEpisodes: 12 }),
      anilistInput(anime(7, { currentProgress: 3 })),
    ]) {
      const excluded = computeUpNext(inputs({ anilist: [entry] }), NOW);
      expect(excluded.continueWatching).toHaveLength(0);
      expect(excluded.calendar).toHaveLength(0);
    }

    expect(
      computeUpNext(
        inputs({
          anilist: [
            anilistInput(anime(8, { currentProgress: 0, isFilm: true }), { totalEpisodes: 1 }),
          ],
        }),
        NOW,
      ).continueWatching,
    ).toHaveLength(0);

    const edges = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(1, { currentProgress: 11 }), { totalEpisodes: 12 }),
          anilistInput(anime(2), {
            nextAiring: { episode: 6, airingAt: localInstant(2026, 7, 22, 20) },
          }),
        ],
      }),
      NOW,
    );
    expect(edges.continueWatching.map((entry) => entry.id).sort()).toEqual([
      'anilist-1-e12',
      'anilist-2-e6',
    ]);
  });
});

describe('computeUpNext — AniList PLANNING entries (KTD-3)', () => {
  test('a planned sequel waits for its prequel to be completed without hiding current progress or its upcoming premiere', () => {
    const airingAt = Math.floor(NOW.getTime() / 1000);
    for (const status of ['CURRENT', null, 'COMPLETED']) {
      const sequel = normalizeCurrentAnimeEntry(
        {
          status: 'PLANNING',
          progress: 0,
          media: {
            id: 40,
            episodes: 12,
            nextAiringEpisode: { episode: 1, airingAt },
            airingSchedule: { nodes: [{ episode: 1, airingAt }] },
            relations: {
              edges: [
                {
                  relationType: 'PREQUEL',
                  node: { type: 'ANIME', mediaListEntry: status == null ? null : { status } },
                },
                { relationType: 'SIDE_STORY', node: { type: 'ANIME' } },
                { relationType: 'PREQUEL', node: { type: 'MANGA' } },
              ],
            },
          },
        },
        NOW.toISOString(),
      );
      const current = anilistInput(anime(38), { totalEpisodes: 24 });
      const data = inputs({ anilist: [current, sequel] });
      expect(computeUpNext(data, NOW).continueWatching.map((entry) => entry.item.id)).toEqual(
        status === 'COMPLETED' ? ['anilist-40', 'anilist-38'] : ['anilist-38'],
      );
      expect(
        computeUpNext(data, new Date(NOW.getTime() - 1)).calendar.map((entry) => entry.item.id),
      ).toEqual(['anilist-40']);
    }
  });

  test('a planned premiere moves from Calendar to Continue Watching until its window expires', () => {
    const airingAt = localInstant(2026, 7, 25, 12, 0);
    const planned = anilistInput(anime(30, { currentProgress: 0 }), {
      status: 'PLANNING',
      firstAired: airingAt,
      nextAiring: { episode: 1, airingAt },
      totalEpisodes: 12,
    });
    const data = computeUpNext(inputs({ anilist: [planned] }), NOW);
    expect(data.continueWatching).toHaveLength(0);
    expect(data.calendar).toHaveLength(1);
    expect(data.calendar[0]).toMatchObject({
      source: 'anilist',
      status: 'upcoming',
    });
    expect(episodeOf(data.calendar[0]).number).toBe(1);

    for (const nextAiring of [
      planned.nextAiring,
      { episode: 2, airingAt: localInstant(2026, 8, 1, 12, 0) },
      null,
    ]) {
      const refreshed = inputs({ anilist: [{ ...planned, nextAiring }] });
      const aired = computeUpNext(refreshed, new Date(airingAt));
      expect(aired.calendar).toEqual([]);
      expect(aired.continueWatching).toHaveLength(1);
      expect(aired.continueWatching[0]).toMatchObject({
        source: 'anilist',
        episode: { number: 1 },
      });
      expect(computeUpNext(refreshed, new Date(2026, 7, 1, 12, 0, 0, 1)).continueWatching).toEqual(
        [],
      );
    }
  });

  test('a planned entry shows only around a known premiere, and a gated one leaves its Trakt twin standing', () => {
    const midRun = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(31, { currentProgress: 0 }), {
            status: 'PLANNING',
            nextAiring: { episode: 5, airingAt: localInstant(2026, 7, 25, 12, 0) },
            totalEpisodes: 12,
          }),
        ],
      }),
      NOW,
    );
    expect(midRun.continueWatching).toHaveLength(0);
    expect(midRun.calendar).toHaveLength(0);

    const twin = computeUpNext(
      inputs({
        progress: [
          progressInput(show(34, { externalIds: { trakt: 34, tmdb: 777 } }), {
            season: 1,
            number: 3,
            firstAired: localInstant(2026, 7, 21, 12, 0),
          }),
        ],
        anilist: [
          anilistInput(anime(34, { currentProgress: 0 }), {
            status: 'PLANNING',
            nextAiring: { episode: 5, airingAt: localInstant(2026, 7, 25, 12, 0) },
            totalEpisodes: 12,
            tmdbId: 777,
          }),
        ],
      }),
      NOW,
    );
    expect(twin.continueWatching).toHaveLength(1);
    expect(twin.continueWatching[0].source).toBe('trakt');

    const dropped = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(3, { isFilm: true, currentProgress: 0 }), { status: 'PLANNING' }),
          anilistInput(anime(4, { currentProgress: 0 }), {
            status: 'PLANNING',
            totalEpisodes: 12,
          }),
          anilistInput(anime(5, { currentProgress: 0 }), {
            status: 'PLANNING',
            totalEpisodes: 12,
            firstAired: localInstant(2026, 7, 30),
          }),
          anilistInput(anime(6, { currentProgress: 0 }), {
            status: 'PLANNING',
            nextAiring: { episode: 2, airingAt: localInstant(2026, 7, 22) },
          }),
        ],
      }),
      NOW,
    );
    expect(dropped).toEqual({ continueWatching: [], calendar: [] });

    const pointerPremiere = computeUpNext(
      inputs({
        anilist: [
          anilistInput(anime(7, { currentProgress: 0 }), {
            status: 'PLANNING',
            nextAiring: { episode: 1, airingAt: localInstant(2026, 7, 22) },
          }),
        ],
      }),
      NOW,
    );
    expect(pointerPremiere.continueWatching.map((entry) => entry.id)).toEqual(['anilist-7-e1']);
  });
});

describe('computeUpNext — cross-provider identity (R5, plan 0034 U9.5)', () => {
  test('identity keys join AniList with tracker copies, AniList winning; unmatched ids leave both standing', () => {
    expect(identityKeys({ tmdb: 1, tvdb: 2, imdb: 'tt3', mal: 4, anilist: 5 })).toEqual([
      'tmdb:1',
      'tvdb:2',
      'imdb:tt3',
      'mal:4',
      'anilist:5',
    ]);
    expect(identityKeys({ trakt: 9 })).toEqual([]);

    const aired = localInstant(2026, 7, 21, 12, 0);
    const joined = computeUpNext(
      inputs({
        progress: [
          progressInput(show(20, { externalIds: { trakt: 20, tmdb: 555 } }), {
            season: 1,
            number: 3,
            firstAired: aired,
          }),
        ],
        anilist: [
          anilistInput(anime(20, { currentProgress: 5 }), {
            totalEpisodes: 24,
            tmdbId: 555,
          }),
        ],
      }),
      NOW,
    );
    expect(joined.continueWatching).toHaveLength(1);
    expect(joined.continueWatching[0].source).toBe('anilist');
    expect(joined.continueWatching[0].twinIds).toEqual(['trakt-20']);
    expect(episodeOf(joined.continueWatching[0]).number).toBe(6);
    expect(joined.continueWatching[0].item.externalIds.trakt).toBeUndefined();

    const unresolved = computeUpNext(
      inputs({
        progress: [
          progressInput(show(21, { externalIds: { trakt: 21, tmdb: 777 } }), {
            season: 1,
            number: 3,
            firstAired: aired,
          }),
        ],
        anilist: [anilistInput(anime(21, { currentProgress: 5 }), { totalEpisodes: 24 })],
      }),
      NOW,
    );
    expect(unresolved.continueWatching).toHaveLength(2);

    const ownTmdb = computeUpNext(
      inputs({
        progress: [
          progressInput(show(8, { externalIds: { trakt: 8, tmdb: 600 } }), {
            season: 1,
            number: 3,
            firstAired: aired,
          }),
          progressInput(show(9, { externalIds: { trakt: 9, tmdb: 601 } }), {
            season: 1,
            number: 3,
            firstAired: aired,
          }),
        ],
        anilist: [
          anilistInput(anime(8, { externalIds: { anilist: 8, mal: 80, tmdb: 600 } }), {
            totalEpisodes: 24,
          }),
        ],
      }),
      NOW,
    );
    const anilistEntry = ownTmdb.continueWatching.find((entry) => entry.source === 'anilist');
    expect(anilistEntry?.twinIds).toEqual(['trakt-8']);
    expect(anilistEntry?.item.externalIds).toEqual({ anilist: 8, mal: 80, tmdb: 600 });
    expect(ownTmdb.continueWatching.map((entry) => entry.item.id).sort()).toEqual([
      'anilist-8',
      'trakt-9',
    ]);

    for (const ids of [{ mal: 55555 }, { anilist: 901 }]) {
      const item = anime(901, { externalIds: { anilist: 901, mal: 55555 } });
      const data = computeUpNext(
        inputs({
          anilist: [
            anilistInput(item, {
              nextAiring: { episode: 6, airingAt: localInstant(2026, 7, 25, 9, 30) },
              totalEpisodes: 12,
            }),
          ],
          calendar: [
            calendarInput(
              simklShow(9901, {
                title: 'Saga of Tanya the Evil Season 2',
                externalIds: { simkl: 9901, tmdb: 283428, tvdb: 459627, ...ids },
              }),
              { number: 5, firstAired: localInstant(2026, 7, 25, 9, 30) },
              { source: 'simkl' },
            ),
          ],
        }),
        NOW,
      );
      expect(data.calendar).toHaveLength(1);
      expect(data.calendar[0].source).toBe('anilist');
      expect(data.calendar[0].item.externalIds).toEqual({
        anilist: 901,
        mal: 55555,
        simkl: 9901,
        tmdb: 283428,
        tvdb: 459627,
      });
      expect(episodeOf(data.calendar[0]).number).toBe(6);
      expect(item.externalIds).toEqual({ anilist: 901, mal: 55555 });
    }
  });
});

describe('computeUpNext — Simkl legs and cross-tracker dedupe (plan 0034 U8/R9, KTD-4, KTD-10/R10)', () => {
  test('Simkl pointers and airings land like Trakt ones, and a shared TMDB id dedupes per section', () => {
    const undated = computeUpNext(
      inputs({
        progress: [
          progressInput(
            simklShow(903),
            { season: 1, number: 5, firstAired: null },
            { source: 'simkl', nextEpisodeAiredByCount: true },
          ),
        ],
      }),
      NOW,
    );
    expect(undated.continueWatching).toHaveLength(1);
    expect(episodeOf(undated.continueWatching[0]).firstAired).toBeUndefined();
    expect(undated.calendar).toHaveLength(0);

    const seasonless = computeUpNext(
      inputs({
        progress: [
          progressInput(
            simklShow(905, { type: 'ANIME' }),
            { number: 13, firstAired: localInstant(2026, 7, 22, 12, 0) },
            { source: 'simkl' },
          ),
        ],
      }),
      NOW,
    ).continueWatching[0];
    expect(episodeOf(seasonless).season).toBeUndefined();
    expect(seasonless.id).toBe('simkl-905-e13');

    const finale = computeUpNext(
      inputs({
        calendar: [
          calendarInput(
            simklShow(910),
            {
              season: 2,
              number: 10,
              title: 'Finale',
              firstAired: localInstant(2026, 7, 25, 21, 0),
            },
            { source: 'simkl', finale: 'season' },
          ),
        ],
      }),
      NOW,
    );
    expect(finale.calendar).toHaveLength(1);
    expect(finale.calendar[0]).toMatchObject({
      source: 'simkl',
      status: 'upcoming',
      episode: { season: 2, number: 10, finale: 'season' },
    });
    expect(finale.continueWatching).toHaveLength(0);

    const traktAired = localInstant(2026, 7, 21, 12, 0);
    const simklAired = localInstant(2026, 7, 22, 21, 0);
    const both = computeUpNext(
      inputs({
        progress: [
          progressInput(show(80, { externalIds: { trakt: 80, tmdb: 6000 } }), {
            season: 1,
            number: 3,
            firstAired: traktAired,
          }),
          progressInput(
            simklShow(980, { externalIds: { simkl: 980, tmdb: 6000 } }),
            { season: 1, number: 3, firstAired: simklAired },
            { source: 'simkl' },
          ),
        ],
      }),
      NOW,
    );
    expect(both.continueWatching).toHaveLength(1);
    expect(both.continueWatching[0].source).toBe('simkl');
    expect(both.continueWatching[0].twinIds).toEqual(['trakt-80']);
    expect(episodeOf(both.continueWatching[0]).firstAired).toBe(simklAired);

    const perSection = computeUpNext(
      inputs({
        progress: [
          progressInput(show(82, { externalIds: { trakt: 82, tmdb: 6002 } }), {
            season: 1,
            number: 3,
            firstAired: traktAired,
          }),
        ],
        calendar: [
          calendarInput(
            simklShow(982, { externalIds: { simkl: 982, tmdb: 6002 } }),
            { season: 1, number: 4, firstAired: localInstant(2026, 7, 25, 21, 0) },
            { source: 'simkl' },
          ),
        ],
      }),
      NOW,
    );
    expect(perSection.continueWatching).toHaveLength(1);
    expect(perSection.continueWatching[0].source).toBe('trakt');
    expect(perSection.calendar).toHaveLength(1);
    expect(perSection.calendar[0].source).toBe('simkl');

    const noTmdb = computeUpNext(
      inputs({
        progress: [
          progressInput(show(83), { season: 1, number: 3, firstAired: traktAired }),
          progressInput(
            simklShow(983),
            { season: 1, number: 3, firstAired: simklAired },
            { source: 'simkl' },
          ),
        ],
      }),
      NOW,
    );
    expect(noTmdb.continueWatching).toHaveLength(2);
  });
});

describe('calendarWeek — the week strip buckets (U8)', () => {
  test('seven local-day cells from today, holding today’s aired episodes and date-only releases', () => {
    const data = computeUpNext(
      inputs({
        progress: [
          progressInput(show(50), {
            season: 1,
            number: 3,
            firstAired: localInstant(2026, 7, 23, 9, 0),
          }),
          progressInput(show(52), {
            season: 1,
            number: 3,
            firstAired: localInstant(2026, 7, 21, 12, 0),
          }),
        ],
        calendar: [
          calendarInput(show(51), {
            season: 1,
            number: 2,
            firstAired: localInstant(2026, 7, 25, 12, 0),
          }),
        ],
      }),
      NOW,
    );
    expect(data.continueWatching).toHaveLength(2);
    expect(data.calendar).toHaveLength(1);
    const week = calendarWeek([...data.continueWatching, ...data.calendar], NOW);
    expect(week[0].entries.map((e) => e.item.externalIds.trakt)).toEqual([50]);
    expect(week[2].entries.map((e) => e.item.externalIds.trakt)).toEqual([51]);
    expect(week.flatMap((day) => day.entries).map((e) => e.item.externalIds.trakt)).not.toContain(
      52,
    );

    const sparse = calendarWeek(upcoming(40, 7, 25), NOW);
    expect(sparse).toHaveLength(7);
    expect(sparse.map((day) => day.label).slice(0, 3)).toEqual(['Today', 'Tomorrow', 'Saturday']);
    expect(sparse[2].entries).toHaveLength(1);
    expect(sparse[0].entries).toEqual([]);

    const release: UpNextEntry = {
      kind: 'release',
      id: 'trakt-60-theatrical',
      item: show(60, { type: 'MOVIE', title: 'Film 60' }),
      release: { kind: 'theatrical', date: '2026-07-24' },
      status: 'upcoming',
      source: 'trakt',
    };
    const releaseWeek = calendarWeek([release], NOW);
    expect(releaseWeek[1].entries.map((entry) => entry.id)).toEqual(['trakt-60-theatrical']);
    expect(releaseWeek[0].entries).toEqual([]);
  });
});

describe('nextSplitChange — what the section’s clock waits for', () => {
  test('the soonest future airing, or local midnight; past, current, undated or broken airings are ignored', () => {
    const tonight = localInstant(2026, 7, 23, 21, 30);
    const midnight = new Date(2026, 6, 24).getTime();
    expect(nextSplitChange(upcomingAt(90, tonight), NOW)).toBe(Date.parse(tonight));
    expect(nextSplitChange(upcomingAt(91, localInstant(2026, 7, 25, 9)), NOW)).toBe(midnight);

    const entry = (firstAired?: string): UpNextEntry => ({
      kind: 'episode',
      id: `x-${firstAired}`,
      item: show(1),
      episode: { number: 1, ...(firstAired != null ? { firstAired } : {}) },
      status: 'upcoming',
      source: 'trakt',
    });
    expect(
      nextSplitChange(
        [
          entry(),
          entry('not a date'),
          entry(NOW.toISOString()),
          entry(localInstant(2026, 7, 23, 9)),
        ],
        NOW,
      ),
    ).toBe(midnight);
  });
});

describe('withinPremiereWindow', () => {
  test('holds for exactly seven days after the premiere and never for a missing or broken date', () => {
    const premiere = new Date(2026, 6, 16, 20, 0);
    expect(withinPremiereWindow(premiere.toISOString(), NOW)).toBe(true);
    expect(withinPremiereWindow(premiere.toISOString(), new Date(NOW.getTime() + 1))).toBe(false);
    expect(withinPremiereWindow(null, NOW)).toBe(false);
    expect(withinPremiereWindow('not a date', NOW)).toBe(false);
  });
});

describe('selectUpNextPool — ordering and size', () => {
  test('keeps the most recently updated shows, up to twenty by default, without mutating its input', () => {
    const shows = Array.from({ length: 25 }, (_, i) =>
      show(i, { lastUpdated: `2026-07-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }),
    );
    const pool = selectUpNextPool(shows);
    expect(pool).toHaveLength(20);
    expect(pool[0].id).toBe('trakt-24');
    expect(pool.at(-1)?.id).toBe('trakt-5');
    expect(shows[0].externalIds.trakt).toBe(0);
    expect(selectUpNextPool(shows, 2).map((item) => item.id)).toEqual(['trakt-24', 'trakt-23']);
    expect(selectUpNextPool(shows, -1)).toEqual([]);
  });
});

describe('computeUpNext — entry shape', () => {
  test('episode entries carry only the pointer fields the provider sent', () => {
    const aired = localInstant(2026, 7, 21, 12, 0);
    const data = computeUpNext(
      inputs({
        progress: [
          progressInput(show(1), {
            season: 2,
            number: 3,
            title: 'Pilot',
            runtime: 42,
            firstAired: aired,
          }),
          progressInput(show(2), { number: 4, firstAired: aired }),
          progressInput(
            show(3),
            { season: 1, number: 5, title: 'Undated', runtime: 30, firstAired: null },
            { nextEpisodeAiredByCount: true },
          ),
          progressInput(
            show(4),
            { number: 6, firstAired: null },
            { nextEpisodeAiredByCount: true },
          ),
        ],
        calendar: [
          calendarInput(
            show(5),
            {
              season: 1,
              number: 7,
              title: 'Soon',
              runtime: 24,
              firstAired: localInstant(2026, 7, 25),
            },
            { finale: 'series' },
          ),
          calendarInput(show(6), { number: 8, firstAired: localInstant(2026, 7, 26) }),
        ],
      }),
      NOW,
    );
    const byId = new Map(
      [...data.continueWatching, ...data.calendar].map((entry) => [entry.id, episodeOf(entry)]),
    );
    expect(Object.fromEntries(byId)).toStrictEqual({
      'trakt-1-s2e3': { season: 2, number: 3, title: 'Pilot', firstAired: aired, runtime: 42 },
      'trakt-2-e4': { number: 4, firstAired: aired },
      'trakt-3-s1e5': { season: 1, number: 5, title: 'Undated', runtime: 30 },
      'trakt-4-e6': { number: 6 },
      'trakt-5-s1e7': {
        season: 1,
        number: 7,
        title: 'Soon',
        firstAired: localInstant(2026, 7, 25),
        runtime: 24,
        finale: 'series',
      },
      'trakt-6-e8': { number: 8, firstAired: localInstant(2026, 7, 26) },
    });
  });
});
