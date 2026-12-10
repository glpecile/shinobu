import { describe, expect, test } from 'bun:test';

import type { MergedDiaryEntry, NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';
import type { ProviderId } from '@/lib/providers/types';
import {
  clusterDayEntries,
  formatClusterCount,
  formatDayParts,
  formatEpisodeDetail,
  formatLogTime,
  groupDiaryEntries,
  localDayKey,
  matchesDiaryFormat,
  mergeDiaryEntries,
  shortClusterCount,
  summarizeCluster,
  summarizeDay,
  watermarkProviders,
  type DiaryPosture,
  type DiaryProviderState,
} from './merge';

// UTC−05:00 year-round (no DST).
const TZ_MINUS_5 = 'Etc/GMT+5';

function item(overrides: Partial<NormalizedMediaItem> & { id: string }): NormalizedMediaItem {
  return {
    title: 'Untitled',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: {},
    ...overrides,
  };
}

function entry(
  provider: ProviderId,
  logId: string,
  watchedAt: string,
  overrides: Partial<NormalizedDiaryEntry> = {},
): NormalizedDiaryEntry {
  return {
    id: `${provider}-${logId}`,
    provider,
    watchedAt,
    item: item({ id: `${provider}-${logId}-item` }),
    ...overrides,
  };
}

function state(
  provider: ProviderId,
  entries: NormalizedDiaryEntry[],
  options: { posture?: DiaryPosture['kind']; readTo?: string } = {},
): DiaryProviderState {
  const postures: Record<DiaryPosture['kind'], DiaryPosture> = {
    failed: { kind: 'failed', error: 'boom' },
    paging: { kind: 'paging', next: 2 },
    done: { kind: 'done' },
  };
  return {
    provider,
    entries,
    posture: postures[options.posture ?? 'done'],
    readTo: options.readTo,
  };
}

describe('mergeDiaryEntries — watermark', () => {
  const traktOld = [
    entry('trakt', '1', '2026-07-01T12:00:00.000Z'),
    entry('trakt', '2', '2026-07-05T12:00:00.000Z'),
  ];
  const anilistNew = [
    entry('anilist', '1', '2026-07-10T12:00:00.000Z'),
    entry('anilist', '2', '2026-07-15T12:00:00.000Z'),
  ];

  test('holds back entries older than a still-paginating provider', () => {
    const merged = mergeDiaryEntries([
      state('trakt', traktOld, { posture: 'done' }),
      state('anilist', anilistNew, { posture: 'paging' }),
    ]);
    expect(merged.map((e) => e.id)).toEqual(['anilist-2', 'anilist-1']);
  });

  test('releases the held-back entries once the provider exhausts', () => {
    const merged = mergeDiaryEntries([
      state('trakt', traktOld, { posture: 'done' }),
      state('anilist', anilistNew, { posture: 'done' }),
    ]);
    expect(merged).toHaveLength(4);
    expect(merged[0].id).toBe('anilist-2');
    expect(merged[3].id).toBe('trakt-1');
  });
});

describe('mergeDiaryEntries — failure & dedup', () => {
  test('a failed provider is excluded from the watermark; others render (AE2)', () => {
    const merged = mergeDiaryEntries([
      state('trakt', [entry('trakt', '1', '2026-07-10T12:00:00.000Z')], {
        posture: 'done',
      }),
      state('anilist', [], { posture: 'failed' }),
    ]);
    expect(merged.map((e) => e.id)).toEqual(['trakt-1']);
  });

  test('an entry re-returned on an overlapping page is not duplicated', () => {
    const shared = entry('trakt', '5', '2026-07-10T12:00:00.000Z');
    const merged = mergeDiaryEntries([
      state('trakt', [entry('trakt', '6', '2026-07-11T12:00:00.000Z'), shared, shared], {
        posture: 'done',
      }),
    ]);
    expect(merged.filter((e) => e.id === 'trakt-5')).toHaveLength(1);
  });
});

describe('watermarkProviders', () => {
  test('routes fetchNextPage to the provider sitting at the watermark', () => {
    const providers = watermarkProviders([
      state('trakt', [entry('trakt', '1', '2026-07-01T00:00:00.000Z')], {
        posture: 'done',
      }),
      state('anilist', [entry('anilist', '1', '2026-07-10T00:00:00.000Z')], {
        posture: 'paging',
      }),
      state('letterboxd', [entry('letterboxd', '1', '2026-07-12T00:00:00.000Z')], {
        posture: 'paging',
      }),
    ]);
    expect(providers).toEqual(['letterboxd']);
  });

  test('a page that filtered to nothing still holds and advances by how far it read', () => {
    const states = [
      state(
        'trakt',
        [
          entry('trakt', '1', '2026-07-12T00:00:00.000Z'),
          entry('trakt', '2', '2026-07-01T00:00:00.000Z'),
        ],
        { posture: 'paging' },
      ),
      state('anilist', [], { posture: 'paging', readTo: '2026-07-10T00:00:00.000Z' }),
    ];
    expect(mergeDiaryEntries(states).map((e) => e.id)).toEqual(['trakt-1']);
    expect(watermarkProviders(states)).toEqual(['anilist']);
  });

  test('a backdated entry older than its readTo holds without lowering the cut', () => {
    const states = [
      state('trakt', [entry('trakt', '1', '2026-07-08T00:00:00.000Z')], { posture: 'paging' }),
      state('serializd', [entry('serializd', '1', '2026-07-01T00:00:00.000Z')], {
        posture: 'paging',
        readTo: '2026-07-10T00:00:00.000Z',
      }),
    ];
    expect(mergeDiaryEntries(states)).toEqual([]);
    expect(watermarkProviders(states)).toEqual(['serializd']);
  });

  test('cold-start providers with nothing loaded yet all advance', () => {
    const providers = watermarkProviders([
      state('trakt', [], { posture: 'paging' }),
      state('anilist', [], { posture: 'paging' }),
    ]);
    expect(providers.sort()).toEqual(['anilist', 'trakt']);
  });
});

describe('groupDiaryEntries — cross-provider collapse', () => {
  test('AE1: same tmdb film, same local day, two providers → one row', () => {
    const merged = mergeDiaryEntries([
      state('trakt', [
        entry('trakt', '100', '2026-07-20T18:30:00.000Z', {
          item: item({
            id: 'trakt-603',
            title: 'Fight Club',
            externalIds: { tmdb: 603, trakt: 550 },
          }),
        }),
      ]),
      state('letterboxd', [
        entry('letterboxd', 'g1', '2026-07-20', {
          dateOnly: true,
          liked: true,
          item: item({
            id: 'letterboxd-fight-club',
            title: 'Fight Club',
            externalIds: { tmdb: 603, letterboxd: 'fight-club' },
          }),
        }),
      ]),
    ]);
    const days = groupDiaryEntries(merged, TZ_MINUS_5);
    expect(days).toHaveLength(1);
    expect(days[0].entries).toHaveLength(1);
    const row = days[0].entries[0];
    expect(row.providers).toEqual(['trakt', 'letterboxd']);
    expect(row.liked).toBe(true);
    expect(row.episodes).toEqual([]);
    expect(row.id).toBe('trakt-100');
    expect(row.item.externalIds.tmdb).toBe(603);
    expect(row.item.externalIds.letterboxd).toBe('fight-club');
    expect(row.sourceIds).toEqual(['trakt-603', 'letterboxd-fight-club']);
  });

  test('AE6: two same-day Trakt logs of one movie (rewatch) → two rows', () => {
    const movie = { id: 'trakt-603', title: 'Fight Club', externalIds: { tmdb: 603 } };
    const merged = mergeDiaryEntries([
      state('trakt', [
        entry('trakt', 'x', '2026-07-20T14:00:00.000Z', { item: item(movie) }),
        entry('trakt', 'y', '2026-07-20T22:00:00.000Z', { item: item(movie) }),
      ]),
    ]);
    const days = groupDiaryEntries(merged, TZ_MINUS_5);
    expect(days[0].entries).toHaveLength(2);
    expect(days[0].entries.every((row) => !row.liked)).toBe(true);
  });

  test('a rewatch on a later day is its own row — the merge keys on the log, not the item', () => {
    const movie = { id: 'trakt-603', title: 'Fight Club', externalIds: { tmdb: 603 } };
    const merged = mergeDiaryEntries([
      state('trakt', [
        entry('trakt', 'first', '2026-07-01T20:00:00.000Z', { item: item(movie) }),
        entry('trakt', 'again', '2026-07-20T20:00:00.000Z', { item: item(movie) }),
      ]),
      state('simkl', [
        entry('simkl', '603', '2026-07-20T20:00:00.000Z', {
          item: item({ ...movie, id: 'simkl-603' }),
        }),
      ]),
    ]);
    const days = groupDiaryEntries(merged, TZ_MINUS_5);
    expect(days.map((day) => day.entries.length)).toEqual([1, 1]);
    expect(days[0].entries[0].providers).toEqual(['trakt', 'simkl']);
    expect(days[1].entries[0].providers).toEqual(['trakt']);
  });

  test('cross-provider entries with mismatched episode sets do not merge', () => {
    const merged = mergeDiaryEntries([
      state('trakt', [
        entry('trakt', 'e', '2026-07-20T20:00:00.000Z', {
          item: item({
            id: 'trakt-1',
            title: 'Frieren',
            type: 'ANIME',
            externalIds: { tmdb: 209867 },
          }),
          episodes: [3],
        }),
      ]),
      state('anilist', [
        entry('anilist', 'e', '2026-07-20T20:00:00.000Z', {
          item: item({
            id: 'anilist-1',
            title: 'Frieren',
            type: 'ANIME',
            externalIds: { tmdb: 209867 },
          }),
          episodes: [3, 4, 5],
        }),
      ]),
    ]);
    const days = groupDiaryEntries(merged, TZ_MINUS_5);
    expect(days[0].entries).toHaveLength(2);
  });

  test('identity fallback: matching title+year merges, different year does not', () => {
    const traktEntry = entry('trakt', 'h', '2026-07-20T18:00:00.000Z', {
      item: item({ id: 'trakt-1', title: 'Heat', year: 1995, externalIds: { trakt: 1 } }),
    });
    const letterboxdSame = entry('letterboxd', 'h', '2026-07-20', {
      dateOnly: true,
      item: item({
        id: 'letterboxd-heat',
        title: 'Heat',
        year: 1995,
        externalIds: { letterboxd: 'heat' },
      }),
    });
    const mergedSame = groupDiaryEntries(
      mergeDiaryEntries([state('trakt', [traktEntry]), state('letterboxd', [letterboxdSame])]),
      TZ_MINUS_5,
    );
    expect(mergedSame[0].entries).toHaveLength(1);

    const letterboxdDiffYear = entry('letterboxd', 'h2', '2026-07-20', {
      dateOnly: true,
      item: item({
        id: 'letterboxd-heat-96',
        title: 'Heat',
        year: 1996,
        externalIds: { letterboxd: 'heat-96' },
      }),
    });
    const mergedDiff = groupDiaryEntries(
      mergeDiaryEntries([state('trakt', [traktEntry]), state('letterboxd', [letterboxdDiffYear])]),
      TZ_MINUS_5,
    );
    expect(mergedDiff[0].entries).toHaveLength(2);
  });
});

describe('groupDiaryEntries — timezone & ordering', () => {
  test('AE4: a UTC-evening instant groups into the previous local day', () => {
    const merged = mergeDiaryEntries([
      state('trakt', [entry('trakt', '1', '2026-07-20T23:30:00.000Z')]),
    ]);
    const days = groupDiaryEntries(merged, TZ_MINUS_5);
    expect(days[0].key).toBe('2026-07-20');
  });

  test('a date-only entry sorts after instant entries within the same day', () => {
    const merged = mergeDiaryEntries([
      state('letterboxd', [
        entry('letterboxd', 'g', '2026-07-20', {
          dateOnly: true,
          item: item({ id: 'letterboxd-a', externalIds: { tmdb: 1 } }),
        }),
      ]),
      state('trakt', [
        entry('trakt', '1', '2026-07-20T09:00:00.000Z', {
          item: item({ id: 'trakt-b', externalIds: { tmdb: 2 } }),
        }),
      ]),
    ]);
    const days = groupDiaryEntries(merged, TZ_MINUS_5);
    expect(days[0].entries.map((e) => e.providers[0])).toEqual(['trakt', 'letterboxd']);
  });

  test('a date-only watermark never cuts same-day instant entries', () => {
    const merged = mergeDiaryEntries([
      state('letterboxd', [entry('letterboxd', 'g', '2026-07-20', { dateOnly: true })], {
        posture: 'paging',
      }),
      state('trakt', [entry('trakt', '1', '2026-07-20T20:00:00.000Z')], { posture: 'done' }),
    ]);
    expect(merged.some((e) => e.id === 'trakt-1')).toBe(true);
  });
});

describe('formatEpisodeDetail', () => {
  test('TV episode with a season', () => {
    expect(formatEpisodeDetail({ type: 'TV', season: 2, episodes: [5] })).toBe('S2E5');
  });
  test('anime episodes without a season, runs and singles', () => {
    expect(formatEpisodeDetail({ type: 'ANIME', episodes: [1, 2, 3, 7, 9, 10] })).toBe(
      'Ep 1–3, 7, 9–10',
    );
  });
  test('manga chapters', () => {
    expect(formatEpisodeDetail({ type: 'MANGA', episodes: [41] })).toBe('Ch 41');
  });
  test('a movie has no detail line', () => {
    expect(formatEpisodeDetail({ type: 'MOVIE', episodes: [] })).toBe('');
  });
  test('a book names its reading event', () => {
    expect(formatEpisodeDetail({ type: 'BOOK', episodes: [], readingEvent: 'finished' })).toBe(
      'Finished',
    );
  });
  test('a book progress update speaks the reader unit, else the one it has', () => {
    const progressed = { type: 'BOOK', readingEvent: 'progressed' } as const;
    const pages = { from: 27, to: 51 };
    const percent = { from: 12, to: 25 };
    expect(
      formatEpisodeDetail({ ...progressed, episodes: [], pages, percent, inPages: true }),
    ).toBe('Pages 27–51');
    expect(
      formatEpisodeDetail({ ...progressed, episodes: [], pages, percent, inPages: false }),
    ).toBe('+13% (12→25)');
    expect(
      formatEpisodeDetail({
        ...progressed,
        episodes: [],
        pages: { from: 52, to: 40 },
        inPages: false,
      }),
    ).toBe('Page 40');
    expect(
      formatEpisodeDetail({
        ...progressed,
        episodes: [],
        percent: { from: 30, to: 12 },
        inPages: true,
      }),
    ).toBe('12%');
  });
});

describe('formatDayParts', () => {
  const today = '2026-07-21';
  test('the current local day labels itself "Today" and flags it', () => {
    expect(formatDayParts('2026-07-21', today)).toEqual({
      day: '21',
      label: 'Today',
      isToday: true,
    });
  });
  test('a same-year day is a numeral over the short month', () => {
    expect(formatDayParts('2026-07-20', today)).toEqual({
      day: '20',
      label: 'Jul',
      isToday: false,
    });
  });
  test('a prior-year day appends the two-digit year to the month', () => {
    expect(formatDayParts('2025-07-20', today)).toEqual({
      day: '20',
      label: 'Jul 25',
      isToday: false,
    });
  });
});

describe('formatLogTime', () => {
  test('an instant renders as 24h local time in the given zone', () => {
    expect(
      formatLogTime({ watchedAt: '2026-07-20T23:30:00.000Z', dateOnly: false }, TZ_MINUS_5),
    ).toBe('18:30');
  });
  test('a date-only entry has no time rather than a midnight', () => {
    expect(formatLogTime({ watchedAt: '2026-07-20', dateOnly: true }, TZ_MINUS_5)).toBe('');
  });
  test('an unparseable instant degrades to empty, never to NaN', () => {
    expect(formatLogTime({ watchedAt: 'not-a-date', dateOnly: false }, TZ_MINUS_5)).toBe('');
  });
});

describe('shortClusterCount', () => {
  test('a multi-episode run abbreviates to "eps"', () => {
    expect(shortClusterCount({ item: { type: 'TV' }, count: 10 })).toBe('10 eps');
  });
  test('a run that unions down to one episode says "ep", not "eps"', () => {
    expect(shortClusterCount({ item: { type: 'ANIME' }, count: 1 })).toBe('1 ep');
  });
  test('manga counts chapters', () => {
    expect(shortClusterCount({ item: { type: 'MANGA' }, count: 4 })).toBe('4 ch');
  });
});

function mergedEntry(overrides: Partial<MergedDiaryEntry> & { id: string }): MergedDiaryEntry {
  return {
    providers: ['trakt'],
    item: item({ id: `${overrides.id}-item`, type: 'TV' }),
    sourceIds: [`${overrides.id}-item`],
    logs: [],
    episodes: [],
    watchedAt: '2026-07-20T12:00:00.000Z',
    dateOnly: false,
    ...overrides,
  };
}

function ep(id: string, season: number, episode: number): MergedDiaryEntry {
  return mergedEntry({
    id,
    item: item({ id: `${id}-item`, type: 'TV', externalIds: { tmdb: 555 } }),
    episodes: [episode],
    season,
  });
}

describe('matchesDiaryFormat', () => {
  test('Reading holds manga and books', () => {
    const items = [
      item({ id: 'film' }),
      item({ id: 'manga', type: 'MANGA' }),
      item({ id: 'book', type: 'BOOK' }),
    ];
    expect(
      items
        .filter((candidate) => matchesDiaryFormat(candidate, 'READING'))
        .map((candidate) => candidate.id),
    ).toEqual(['manga', 'book']);
  });
});

describe('groupDiaryEntries — a bridged Hardcover volume (plan 0117 B6)', () => {
  test('shares its AniList entry’s row, and the volume is the card', () => {
    const days = groupDiaryEntries(
      [
        entry('anilist', 'set', '2026-11-17T12:00:00Z', {
          item: item({ id: 'anilist-143703', type: 'MANGA', externalIds: { anilist: 143703 } }),
        }),
        entry('hardcover', 'read', '2026-11-17T12:05:00Z', {
          item: item({
            id: 'hardcover-61',
            type: 'BOOK',
            externalIds: { hardcover: 61 },
            bridgedAniList: { id: 143703, title: 'Nisemonogatari' },
          }),
          readingEvent: 'finished',
        }),
      ],
      'UTC',
    );
    expect(days[0].entries).toHaveLength(1);
    expect(days[0].entries[0]).toMatchObject({
      providers: ['hardcover', 'anilist'],
      item: { id: 'hardcover-61', type: 'BOOK' },
    });
  });
});

describe('summarizeDay', () => {
  test('counts films, anime films, ranges, chapters and books in their own units', () => {
    const book = item({ id: 'hardcover-61', type: 'BOOK', externalIds: { hardcover: 61 } });
    expect(
      summarizeDay([
        mergedEntry({ id: 'film', item: item({ id: 'movie' }) }),
        mergedEntry({
          id: 'anime-film',
          item: item({ id: 'anime-film', type: 'ANIME', isFilm: true }),
          episodes: [1],
        }),
        ep('s1', 1, 1),
        ep('s2', 2, 1),
        mergedEntry({
          id: 'manga',
          item: item({ id: 'manga', type: 'MANGA' }),
          episodes: [1, 2, 3],
        }),
        mergedEntry({ id: 'started', item: book, readingEvent: 'started' }),
        mergedEntry({ id: 'finished', item: book, readingEvent: 'finished' }),
      ]),
    ).toEqual({
      label: '2 films · 2 episodes of 1 show · 3 chapters of 1 manga · 1 book',
      units: 8,
      films: 2,
      episodes: 2,
      chapters: 3,
      bookIds: ['hardcover-61'],
    });
  });

  test('a shared-ID bridge joins translated shows and overlapping provider ranges', () => {
    expect(
      summarizeDay([
        mergedEntry({
          id: 'tv',
          item: item({ id: 'tv', type: 'TV', externalIds: { tmdb: 1 } }),
          season: 1,
          episodes: [2, 3],
        }),
        mergedEntry({
          id: 'anime',
          item: item({
            id: 'anime',
            title: '別の名前',
            type: 'ANIME',
            externalIds: { anilist: 2 },
          }),
          season: 1,
          episodes: [1, 2, 3],
        }),
        mergedEntry({
          id: 'bridge',
          item: item({ id: 'bridge', type: 'ANIME', externalIds: { tmdb: 1, anilist: 2 } }),
          season: 1,
          episodes: [3, 4],
        }),
      ]).label,
    ).toBe('4 episodes of 1 show');
    const days = groupDiaryEntries(
      [
        entry('simkl', 'single', '2026-07-20T12:00:00Z', {
          item: item({ id: 'simkl-anime', type: 'ANIME', externalIds: { mal: 813, tmdb: 12971 } }),
          episodes: [40],
        }),
        entry('anilist', 'range', '2026-07-20T12:00:00Z', {
          item: item({
            id: 'anilist-anime',
            type: 'ANIME',
            externalIds: { anilist: 813, mal: 813 },
          }),
          episodes: [40, 41],
        }),
      ],
      'UTC',
    );
    expect(summarizeDay(days[0].entries).label).toBe('2 episodes of 1 show');
  });

  test('episode 1 in two anime cours counts twice within the same show', () => {
    expect(
      summarizeDay(
        [1, 2].map((id) =>
          mergedEntry({
            id: `cour-${id}`,
            item: item({
              id: `anime-${id}`,
              type: 'ANIME',
              externalIds: { anilist: id, tmdb: 555 },
            }),
            episodes: [1],
          }),
        ),
      ).label,
    ).toBe('2 episodes of 1 show');
  });

  test('one fan-out log numbered by season and by anime entry counts once', () => {
    const days = groupDiaryEntries(
      [
        entry('serializd', 'tv', '2026-07-20T12:00:00Z', {
          item: item({ id: 'tv', type: 'TV', externalIds: { tmdb: 7 } }),
          season: 4,
          episodes: [6],
        }),
        entry('anilist', 'anime', '2026-07-20T12:00:00Z', {
          item: item({ id: 'anime', type: 'ANIME', externalIds: { anilist: 9, tmdb: 7 } }),
          episodes: [18],
        }),
      ],
      'UTC',
    );
    expect(days[0].entries).toHaveLength(2);
    expect(summarizeDay(days[0].entries)).toMatchObject({ label: '1 episode of 1 show', units: 1 });
  });

  test('does not invent episode counts for title-only activity or empty days', () => {
    expect(summarizeDay([mergedEntry({ id: 'unknown' })])).toMatchObject({
      label: '1 show',
      units: 1,
      episodes: 1,
    });
    expect(summarizeDay([])).toEqual({
      label: '',
      units: 0,
      films: 0,
      episodes: 0,
      chapters: 0,
      bookIds: [],
    });
  });
});

describe('clusterDayEntries', () => {
  test('a run of same-show episode logs folds into one cluster', () => {
    const clusters = clusterDayEntries([ep('e10', 6, 10), ep('e9', 6, 9), ep('e8', 6, 8)]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].entries).toHaveLength(3);
    expect(clusters[0].key).toBe('e10');
  });

  test('movies (no episodes) never fold, even same-title rewatches', () => {
    const movie = mergedEntry({
      id: 'm1',
      item: item({ id: 'fc', type: 'MOVIE', externalIds: { tmdb: 603 } }),
    });
    const rewatch = mergedEntry({
      id: 'm2',
      item: item({ id: 'fc2', type: 'MOVIE', externalIds: { tmdb: 603 } }),
    });
    const clusters = clusterDayEntries([movie, rewatch]);
    expect(clusters).toHaveLength(2);
  });

  test('different seasons of the same show do not fold together', () => {
    const clusters = clusterDayEntries([ep('s6', 6, 1), ep('s5', 5, 12)]);
    expect(clusters).toHaveLength(2);
  });

  test('same-show episodes interleaved with another show still fold, anchored at newest', () => {
    const other = mergedEntry({
      id: 'other',
      item: item({ id: 'ot', type: 'TV', externalIds: { tmdb: 999 } }),
      episodes: [1],
      season: 1,
    });
    const clusters = clusterDayEntries([ep('a', 6, 3), other, ep('b', 6, 2)]);
    expect(clusters.map((c) => c.key)).toEqual(['a', 'other']);
    expect(clusters[0].entries.map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('summarizeCluster', () => {
  test('unions episodes and providers, counts distinct episodes', () => {
    const cluster = clusterDayEntries([
      mergedEntry({
        id: 'x',
        item: item({ id: 'x-item', type: 'TV', externalIds: { tmdb: 555 } }),
        episodes: [3],
        season: 6,
        providers: ['anilist'],
      }),
      mergedEntry({
        id: 'y',
        item: item({ id: 'y-item', type: 'TV', externalIds: { tmdb: 555 } }),
        episodes: [1, 2],
        season: 6,
        providers: ['trakt'],
      }),
    ])[0];
    const summary = summarizeCluster(cluster);
    expect(summary.episodes).toEqual([1, 2, 3]);
    expect(summary.count).toBe(3);
    expect(summary.season).toBe(6);
    expect(summary.providers).toEqual(['trakt', 'anilist']);
    expect(summary.item.id).toBe('x-item');
  });
});

describe('formatClusterCount', () => {
  test('episodes for TV/anime', () => {
    expect(formatClusterCount('TV', 10)).toBe('10 episodes');
    expect(formatClusterCount('ANIME', 1)).toBe('1 episode');
  });
  test('chapters for manga', () => {
    expect(formatClusterCount('MANGA', 12)).toBe('12 chapters');
  });
});

const tvItem = (id: string) =>
  item({ id, title: 'Breaking Bad', type: 'TV', externalIds: { tmdb: 1396 } });

describe('Serializd diary in the unified merge', () => {
  test('a Serializd TV entry collapses with a same-day Trakt entry of the same show+episode', () => {
    const day = '2026-07-20T18:00:00.000Z';
    const trakt = entry('trakt', 't1', day, {
      episodes: [5],
      season: 1,
      item: tvItem('trakt-1396-item'),
    });
    const serializd = entry('serializd', 's1', day, {
      episodes: [5],
      season: 1,
      item: tvItem('serializd-1396'),
    });

    const days = groupDiaryEntries(
      mergeDiaryEntries([state('trakt', [trakt]), state('serializd', [serializd])]),
      TZ_MINUS_5,
    );

    expect(days).toHaveLength(1);
    const rows = days[0].entries;
    expect(rows).toHaveLength(1);
    expect(rows[0].providers).toEqual(['trakt', 'serializd']);
    expect(rows[0].episodes).toEqual([5]);
    expect(rows[0].season).toBe(1);
  });
});

describe('Simkl diary in the unified merge', () => {
  test('a Simkl anime entry collapses with a same-day AniList entry sharing only a mal/anilist id', () => {
    const day = '2026-07-31T18:00:00.000Z';
    const simkl = entry('simkl', '200-s1e5', day, {
      episodes: [5],
      item: item({
        id: 'simkl-200',
        title: 'KAMUI',
        type: 'ANIME',
        externalIds: { simkl: 200, mal: 999, anilist: 555 },
      }),
    });
    const anilist = entry('anilist', 'a1', day, {
      episodes: [5],
      item: item({
        id: 'anilist-555',
        title: 'KAMUI ---He is behind you',
        type: 'ANIME',
        externalIds: { anilist: 555 },
      }),
    });

    const days = groupDiaryEntries(
      mergeDiaryEntries([state('simkl', [simkl]), state('anilist', [anilist])]),
      TZ_MINUS_5,
    );

    expect(days).toHaveLength(1);
    const rows = days[0].entries;
    expect(rows).toHaveLength(1);
    expect(rows[0].providers).toEqual(['simkl', 'anilist']);
    expect(rows[0].item.id).toBe('simkl-200');
    expect(rows[0].episodes).toEqual([5]);
  });

  test('a Simkl entry bridges a tmdb-only Serializd row and an anilist-only AniList row into one', () => {
    const simkl = entry('simkl', '300-s1e4', '2026-07-31T18:00:02.000Z', {
      episodes: [4],
      item: item({
        id: 'simkl-300',
        title: 'Smoking Behind the Supermarket with You',
        type: 'TV',
        externalIds: { simkl: 300, tmdb: 777, anilist: 888 },
      }),
    });
    const serializd = entry('serializd', 's1', '2026-07-31T18:00:01.000Z', {
      episodes: [4],
      item: item({
        id: 'serializd-777',
        title: 'Smoking Behind the Supermarket with You',
        type: 'TV',
        externalIds: { tmdb: 777 },
      }),
    });
    const anilist = entry('anilist', 'a1', '2026-07-31T18:00:00.000Z', {
      episodes: [4],
      item: item({
        id: 'anilist-888',
        title: 'Kimi to Boku no Saigo no Senjou',
        type: 'TV',
        externalIds: { anilist: 888 },
      }),
    });

    const days = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [simkl]),
        state('serializd', [serializd]),
        state('anilist', [anilist]),
      ]),
      TZ_MINUS_5,
    );

    expect(days).toHaveLength(1);
    const rows = days[0].entries;
    expect(rows).toHaveLength(1);
    expect(rows[0].providers).toEqual(['simkl', 'serializd', 'anilist']);
  });

  test('an AniList cour with its show TMDB id folds a Simkl row and a Serializd row seated before it', () => {
    // Live ids: Simkl files Edgerunners II under its own TMDB id, Serializd
    // under the show's, and ani.zip gives the AniList cour the show's.
    const simkl = entry('simkl', '2830474-s1e3', '2026-11-14T04:05:02.000Z', {
      episodes: [3],
      item: item({
        id: 'simkl-2830474',
        title: 'Cyberpunk: Edgerunners II',
        type: 'ANIME',
        externalIds: { simkl: 2830474, tmdb: 326788, anilist: 195539 },
      }),
    });
    const serializd = entry('serializd', 's3', '2026-11-14T04:05:01.000Z', {
      episodes: [3],
      season: 2,
      item: item({
        id: 'serializd-105248',
        title: 'Cyberpunk: Edgerunners',
        type: 'TV',
        externalIds: { tmdb: 105248 },
      }),
    });
    const anilist = entry('anilist', 'a3', '2026-11-14T04:05:00.000Z', {
      episodes: [3],
      item: item({
        id: 'anilist-195539',
        title: 'Cyberpunk: Edgerunners 2',
        type: 'ANIME',
        externalIds: { anilist: 195539, tmdb: 105248 },
      }),
    });

    const [day] = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [simkl]),
        state('serializd', [serializd]),
        state('anilist', [anilist]),
      ]),
      TZ_MINUS_5,
    );

    expect(day.entries).toHaveLength(1);
    expect(day.entries[0].providers).toEqual(['simkl', 'serializd', 'anilist']);
    expect(day.entries[0].season).toBeUndefined();
    expect(summarizeDay(day.entries).label).toBe('1 episode of 1 show');
  });

  test('an anime film joins a Letterboxd log of it through its English title', () => {
    // Live data: neither Simkl, AniList, nor ani.zip has a TMDB id for Housenka.
    const simkl = entry('simkl', 'm2', '2026-11-11T22:04:00.000Z', {
      item: item({
        id: 'simkl-2473992',
        title: 'Housenka',
        year: 2025,
        type: 'ANIME',
        isFilm: true,
        externalIds: { simkl: 2473992, mal: 58915, anilist: 177686 },
      }),
    });
    const anilist = entry('anilist', 'a2', '2026-11-11T22:04:00.000Z', {
      item: item({
        id: 'anilist-177686',
        title: 'Housenka',
        titles: { romaji: 'Housenka', english: 'The Last Blossom' },
        year: 2025,
        type: 'ANIME',
        isFilm: true,
        externalIds: { anilist: 177686, mal: 58915 },
      }),
    });
    const letterboxd = entry('letterboxd', 'l2', '2026-11-11', {
      dateOnly: true,
      item: item({
        id: 'letterboxd-the-last-blossom-2025',
        title: 'The Last Blossom',
        year: 2025,
        externalIds: { letterboxd: 'the-last-blossom-2025', tmdb: 1294972 },
      }),
    });

    const days = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [simkl]),
        state('anilist', [anilist]),
        state('letterboxd', [letterboxd]),
      ]),
      'UTC',
    );
    expect(days[0].entries.map((row) => row.providers)).toEqual([
      ['simkl', 'anilist', 'letterboxd'],
    ]);
    expect(days[0].entries[0].logs.map((log) => log.id).toSorted()).toEqual(
      [simkl.id, anilist.id, letterboxd.id].toSorted(),
    );
  });

  test('a title match never joins items whose ids disagree', () => {
    const day = '2026-07-31T18:00:00.000Z';
    const simkl = entry('simkl', 'm1', day, {
      item: item({
        id: 'simkl-1',
        title: 'Solaris',
        year: 1972,
        externalIds: { simkl: 1, tmdb: 593 },
      }),
    });
    const letterboxd = entry('letterboxd', 'l1', day, {
      item: item({
        id: 'letterboxd-solaris-2002',
        title: 'Solaris',
        year: 1972,
        externalIds: { tmdb: 2721 },
      }),
    });

    const days = groupDiaryEntries(
      mergeDiaryEntries([state('simkl', [simkl]), state('letterboxd', [letterboxd])]),
      TZ_MINUS_5,
    );
    expect(days[0].entries).toHaveLength(2);
  });
});

function rows(entries: NormalizedDiaryEntry[]) {
  return groupDiaryEntries(entries, 'UTC').flatMap((day) => day.entries);
}

function show(
  provider: ProviderId,
  logId: string,
  externalIds: NormalizedMediaItem['externalIds'],
  overrides: Partial<NormalizedDiaryEntry> = {},
): NormalizedDiaryEntry {
  return entry(provider, logId, '2026-07-20T12:00:00Z', {
    item: item({ id: `${provider}-${logId}-item`, type: 'TV', externalIds }),
    episodes: [5],
    ...overrides,
  });
}

describe('matchesDiaryFormat — film and TV', () => {
  test('every format keeps its own kind', () => {
    const film = item({ id: 'film' });
    const series = item({ id: 'tv', type: 'TV' });
    expect(matchesDiaryFormat(film, 'ALL')).toBe(true);
    expect(matchesDiaryFormat(film, 'MOVIE')).toBe(true);
    expect(matchesDiaryFormat(series, 'TV')).toBe(true);
    expect(matchesDiaryFormat(film, 'TV')).toBe(false);
  });
});

describe('mergeDiaryEntries — one log per id', () => {
  const older = entry('trakt', '1', '2026-07-01T12:00:00.000Z', {
    item: item({ id: 'old', title: 'Old' }),
  });
  const newer = entry('trakt', '1', '2026-07-02T12:00:00.000Z', {
    item: item({ id: 'new', title: 'New' }),
  });

  test('a re-returned log keeps its newest copy', () => {
    for (const entries of [
      [older, newer],
      [newer, older],
    ])
      expect(mergeDiaryEntries([state('trakt', entries)]).map((e) => e.item.id)).toEqual(['new']);
    const same = { ...newer, item: item({ id: 'same' }) };
    expect(mergeDiaryEntries([state('trakt', [newer, same])]).map((e) => e.item.id)).toEqual([
      'new',
    ]);
  });

  test('pre-1970 and unparseable logs stay when no provider holds them back', () => {
    const merged = mergeDiaryEntries([
      state('trakt', [
        entry('trakt', 'old', '1960-01-01T00:00:00.000Z'),
        entry('trakt', 'bad', 'not-a-date'),
        entry('trakt', 'now', '2026-07-01T00:00:00.000Z'),
      ]),
    ]);
    expect(merged.map((e) => e.id)).toEqual(['trakt-now', 'trakt-bad', 'trakt-old']);
  });

  test('an unparseable readTo falls back to the loaded entries', () => {
    const states = [
      state('trakt', [entry('trakt', '1', '2026-07-08T00:00:00.000Z')], {
        posture: 'paging',
        readTo: 'garbage',
      }),
      state('anilist', [entry('anilist', '1', '2026-07-01T00:00:00.000Z')]),
    ];
    expect(mergeDiaryEntries(states).map((e) => e.id)).toEqual(['trakt-1']);
  });

  test('with nothing loaded, only providers that still page advance', () => {
    expect(
      watermarkProviders([
        state('trakt', [], { posture: 'paging' }),
        state('simkl', [], { posture: 'done' }),
        state('anilist', [], { posture: 'failed' }),
      ]),
    ).toEqual(['trakt']);
  });
});

describe('groupDiaryEntries — identity keys', () => {
  test.each([
    ['tvdb', 1, 2],
    ['imdb', 'tt1', 'tt2'],
    ['mal', 1, 2],
    ['hardcover', 1, 2],
  ] as const)('a shared %s id joins two providers and a different one does not', (key, a, b) => {
    expect(rows([show('trakt', 'a', { [key]: a }), show('simkl', 'b', { [key]: a })])).toHaveLength(
      1,
    );
    expect(rows([show('trakt', 'a', { [key]: a }), show('simkl', 'b', { [key]: b })])).toHaveLength(
      2,
    );
  });

  test('an id-less show joins on its normalized title and year', () => {
    const titled = (provider: ProviderId, title: string, year?: number) =>
      entry(provider, title, '2026-07-20T12:00:00Z', {
        item: item({ id: `${provider}-${title}`, title, year, type: 'TV' }),
      });
    expect(
      rows([titled('trakt', ' Dark  City ', 1998), titled('simkl', 'dark city', 1998)]),
    ).toHaveLength(1);
    expect(rows([titled('trakt', 'Dark', 1998), titled('simkl', 'City', 1998)])).toHaveLength(2);
    expect(rows([titled('trakt', 'Dark', 1998), titled('simkl', 'Dark', 1999)])).toHaveLength(2);
  });

  test('only dated films join by name across mismatched ids', () => {
    const named = (
      provider: ProviderId,
      type: 'TV' | 'MOVIE',
      externalIds: object,
      year?: number,
    ) =>
      entry(provider, 'x', '2026-07-20T12:00:00Z', {
        item: item({
          id: `${provider}-x`,
          title: 'Monster',
          year,
          type,
          externalIds,
        }),
      });
    expect(
      rows([
        named('trakt', 'TV', { tmdb: 1 }, 2004),
        named('anilist', 'TV', { anilist: 19 }, 2004),
      ]),
    ).toHaveLength(2);
    expect(
      rows([named('trakt', 'MOVIE', { tmdb: 1 }), named('anilist', 'MOVIE', { anilist: 19 })]),
    ).toHaveLength(2);
    expect(
      rows([
        named('anilist', 'MOVIE', { tmdb: 1 }, 2004),
        named('trakt', 'MOVIE', { tmdb: undefined, trakt: 4 }, 2004),
      ]),
    ).toHaveLength(1);
  });

  test('episode sets compare in numeric order, and a missing set equals an empty one', () => {
    expect(
      rows([
        show('trakt', 'a', { tmdb: 1 }, { episodes: [2, 1] }),
        show('simkl', 'b', { tmdb: 1 }, { episodes: [1, 2] }),
      ]),
    ).toHaveLength(1);
    expect(
      rows([
        show('trakt', 'a', { tmdb: 1 }, { episodes: [1, 2, 3] }),
        show('simkl', 'b', { tmdb: 1 }, { episodes: [1, 23] }),
      ]),
    ).toHaveLength(2);
    expect(
      rows([
        show('trakt', 'a', { tmdb: 1 }, { episodes: undefined }),
        show('simkl', 'b', { tmdb: 1 }, { episodes: [] }),
      ]),
    ).toHaveLength(1);
  });

  test('a second log of the same provider joins the next open row', () => {
    const merged = rows([
      show('trakt', 'x', { tmdb: 1 }),
      show('simkl', 's', { tmdb: 1 }),
      show('trakt', 'y', { tmdb: 1 }),
      show('simkl', 's2', { tmdb: 1 }),
    ]);
    expect(merged.map((row) => row.providers)).toEqual([
      ['trakt', 'simkl'],
      ['trakt', 'simkl'],
    ]);
    expect(
      rows([
        show('trakt', 'x', { tmdb: 1 }),
        show('trakt', 'y', { tmdb: 1 }),
        show('simkl', 's', { tmdb: 1 }),
      ]).find((row) => row.id === 'trakt-x')?.providers,
    ).toEqual(['trakt', 'simkl']);
  });

  test('a bridge keeps every joined log, and later logs find the joined row', () => {
    const merged = rows([
      show('serializd', 's', { tmdb: 1 }),
      show('anilist', 'a', { anilist: 2, mal: 20 }),
      show('simkl', 'k', { tmdb: 1, anilist: 2 }),
      show('trakt', 't', { mal: 20 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].providers).toEqual(['trakt', 'simkl', 'serializd', 'anilist']);
    expect(merged[0].sourceIds.toSorted()).toEqual([
      'anilist-a-item',
      'serializd-s-item',
      'simkl-k-item',
      'trakt-t-item',
    ]);
  });

  test('a bridge never joins a row that already has the provider', () => {
    expect(
      rows([
        show('trakt', 'a', { tmdb: 1 }),
        show('trakt', 'b', { anilist: 2 }),
        show('simkl', 'k', { tmdb: 1, anilist: 2 }),
      ]),
    ).toHaveLength(2);
    expect(
      rows([
        show('trakt', 'a', { tmdb: 1 }),
        show('trakt', 'b', { anilist: 2 }),
        show('letterboxd', 'l', { anilist: 2 }),
        show('simkl', 'k', { tmdb: 1, anilist: 2 }),
      ]),
    ).toHaveLength(2);
  });

  test('a name match is refused when any joined log disagrees on ids', () => {
    const film = (provider: ProviderId, externalIds: object) =>
      entry(provider, 'f', '2026-07-20T12:00:00Z', {
        item: item({
          id: `${provider}-f`,
          title: 'Perfect Blue',
          year: 1997,
          externalIds,
        }),
      });
    expect(
      rows([
        film('letterboxd', { letterboxd: 'perfect-blue' }),
        film('trakt', { tmdb: 1, letterboxd: 'perfect-blue' }),
        film('anilist', { anilist: 437, tmdb: 2 }),
      ]),
    ).toHaveLength(2);
  });
});

describe('groupDiaryEntries — merged rows', () => {
  test('a row unions sorted episodes, takes the newest time and a season whose ids agree', () => {
    const [row] = rows([
      show('trakt', 'a', { tmdb: 1 }, { watchedAt: '2026-07-20T10:00:00Z', episodes: [3, 1] }),
      show(
        'simkl',
        'b',
        { tmdb: 1 },
        { watchedAt: '2026-07-20T12:00:00Z', episodes: [1, 3], season: 2 },
      ),
    ]);
    expect(row).toMatchObject({
      episodes: [1, 3],
      season: 2,
      watchedAt: '2026-07-20T12:00:00Z',
    });
    const [later] = rows([
      show('trakt', 'a', { tmdb: 1 }, { watchedAt: '2026-07-20T12:00:00Z' }),
      show('simkl', 'b', { tmdb: 1, anilist: 3 }, { watchedAt: '2026-07-20T10:00:00Z', season: 2 }),
    ]);
    expect(later.watchedAt).toBe('2026-07-20T12:00:00Z');
    expect(later.season).toBe(2);
    const [mismatch] = rows([
      show('trakt', 'a', { tmdb: 1, anilist: 4 }),
      show('simkl', 'b', { tmdb: 1, anilist: 3 }, { season: 2 }),
    ]);
    expect(mismatch.season).toBeUndefined();
  });

  test('a row is date-only only when every log is', () => {
    const dated = (provider: ProviderId, dateOnly: boolean) =>
      show(provider, 'x', { tmdb: 1 }, dateOnly ? { watchedAt: '2026-07-20', dateOnly } : {});
    expect(rows([dated('trakt', true), dated('simkl', true)])[0].dateOnly).toBe(true);
    expect(rows([dated('trakt', true), dated('simkl', false)])[0].dateOnly).toBe(false);
    expect(rows([dated('trakt', false), dated('simkl', false)])[0].dateOnly).toBe(false);
  });

  test('a row carries its primary log’s reading progress', () => {
    const [row] = rows([
      entry('hardcover', 'r', '2026-07-20T12:00:00Z', {
        item: item({ id: 'hc', type: 'BOOK', externalIds: { hardcover: 1 } }),
        readingEvent: 'progressed',
        pages: { from: 1, to: 9 },
        percent: { from: 1, to: 3 },
      }),
    ]);
    expect(row).toMatchObject({
      readingEvent: 'progressed',
      pages: { from: 1, to: 9 },
      percent: { from: 1, to: 3 },
    });
  });

  test('a book keeps its own metadata over a bridged manga', () => {
    const [row] = rows([
      entry('anilist', 'm', '2026-07-20T12:00:00Z', {
        item: item({
          id: 'manga',
          type: 'MANGA',
          year: 2008,
          coverImage: 'manga.jpg',
          externalIds: { anilist: 7 },
        }),
      }),
      entry('hardcover', 'b', '2026-07-20T12:00:00Z', {
        item: item({
          id: 'book',
          type: 'BOOK',
          externalIds: { hardcover: 1 },
          bridgedAniList: { id: 7, title: 'X' },
        }),
      }),
    ]);
    expect(row.item).toMatchObject({ id: 'book', coverImage: '' });
    expect(row.item.year).toBeUndefined();
  });

  test('a day lists timed logs newest first, then date-only logs', () => {
    const merged = rows([
      entry('letterboxd', 'd', '2026-07-20', { dateOnly: true }),
      entry('trakt', 'early', '2026-07-20T08:00:00Z', { item: item({ id: 'a', title: 'A' }) }),
      entry('trakt', 'late', '2026-07-20T20:00:00Z', { item: item({ id: 'b', title: 'B' }) }),
    ]);
    expect(merged.map((row) => row.id)).toEqual(['trakt-late', 'trakt-early', 'letterboxd-d']);
  });

  test('date-only logs sort last even when their midnight is later', () => {
    const merged = groupDiaryEntries(
      [
        entry('letterboxd', 'd', '2026-07-20', { dateOnly: true }),
        entry('trakt', 'early', '2026-07-19T10:00:00Z', { item: item({ id: 'a', title: 'A' }) }),
        entry('trakt', 'late', '2026-07-19T11:00:00Z', { item: item({ id: 'b', title: 'B' }) }),
      ],
      'Etc/GMT-14',
    )[0].entries;
    expect(merged.map((row) => row.id)).toEqual(['trakt-late', 'trakt-early', 'letterboxd-d']);
  });

  test('days list newest first whatever the input order', () => {
    const days = groupDiaryEntries(
      ['2026-07-18', '2026-07-20', '2026-07-19'].map((day) =>
        entry('trakt', day, `${day}T12:00:00Z`),
      ),
      'UTC',
    );
    expect(days.map((day) => day.key)).toEqual(['2026-07-20', '2026-07-19', '2026-07-18']);
  });
});

describe('localDayKey', () => {
  test('an instant takes the local day in the given zone', () => {
    expect(localDayKey({ watchedAt: '2026-07-20T20:00:00Z' }, 'Asia/Tokyo')).toBe('2026-07-21');
  });
  test('an unparseable instant keeps its raw text', () => {
    expect(localDayKey({ watchedAt: 'not-a-date' }, 'UTC')).toBe('not-a-date');
  });
});

describe('summarizeDay — identities', () => {
  const log = (
    id: string,
    externalIds: NormalizedMediaItem['externalIds'],
    episodes: number[],
    type: 'TV' | 'ANIME' | 'MANGA' = 'ANIME',
  ) => mergedEntry({ id, item: item({ id, type, externalIds }), episodes });

  test('a MAL-only log numbers episodes by the AniList entry that shares its MAL id', () => {
    expect(
      summarizeDay([
        log('a', { anilist: 5, mal: 50, tmdb: 1 }, [3]),
        log('b', { mal: 50, tmdb: 1 }, [3]),
      ]).label,
    ).toBe('1 episode of 1 show');
    expect(
      summarizeDay([
        log('a', { anilist: 5, mal: 50, tmdb: 1 }, [3], 'MANGA'),
        log('b', { mal: 50, tmdb: 1 }, [3], 'MANGA'),
      ]).label,
    ).toBe('1 chapter of 1 manga');
    expect(
      summarizeDay([log('a', { anilist: 5, tmdb: 1 }, [3]), log('b', { tmdb: 1 }, [3])]).label,
    ).toBe('2 episodes of 1 show');
  });

  test('separate MAL entries and id schemes number their own episodes', () => {
    expect(
      summarizeDay([log('a', { tmdb: 1, mal: 10 }, [1]), log('b', { tmdb: 1, mal: 11 }, [1])])
        .label,
    ).toBe('2 episodes of 1 show');
    expect(
      summarizeDay([log('a', { tmdb: 1, tvdb: 2 }, [1]), log('b', { tvdb: 2, imdb: 'tt9' }, [1])])
        .label,
    ).toBe('2 episodes of 1 show');
  });

  test('a show and a manga never share a group', () => {
    expect(
      summarizeDay([log('a', { anilist: 1 }, [1], 'TV'), log('b', { anilist: 1 }, [1], 'MANGA')])
        .label,
    ).toBe('1 episode of 1 show · 1 chapter of 1 manga');
  });

  test('a later id joins the group of an earlier one', () => {
    expect(
      summarizeDay([log('x', { tvdb: 9 }, [1]), log('y', { tmdb: 1, tvdb: 9 }, [2])]).label,
    ).toBe('2 episodes of 1 show');
  });

  test('a bridge folds another group’s episodes and aliases into its own', () => {
    expect(
      summarizeDay([
        log('a', { tmdb: 1 }, [1]),
        log('b', { anilist: 2, mal: 20 }, [2]),
        log('bridge', { tmdb: 1, anilist: 2 }, []),
        log('d', { mal: 20 }, [3]),
      ]).label,
    ).toBe('3 episodes of 1 show');
    expect(
      summarizeDay([
        log('a', { tmdb: 1, tvdb: 5 }, [1]),
        log('c', { anilist: 2 }, [2]),
        log('bridge', { anilist: 2, tmdb: 1 }, []),
        log('d', { tvdb: 5 }, [3]),
      ]).label,
    ).toBe('3 episodes of 1 show');
  });

  test('manga without chapters count as titles', () => {
    expect(summarizeDay([log('a', { anilist: 1 }, [], 'MANGA')]).label).toBe('1 manga');
    expect(
      summarizeDay([log('a', { anilist: 1 }, [1], 'MANGA'), log('b', { anilist: 2 }, [1], 'MANGA')])
        .label,
    ).toBe('2 chapters of 2 manga');
  });
});

describe('clusterDayEntries — identity', () => {
  const run = (id: string, externalIds: NormalizedMediaItem['externalIds'], title = 'Show') =>
    mergedEntry({
      id,
      item: item({ id, title, type: 'TV', externalIds }),
      episodes: [1],
      season: 1,
    });

  test('episodes fold by tmdb, then imdb, then title', () => {
    expect(
      clusterDayEntries([run('a', { tmdb: 1 }, 'A'), run('b', { tmdb: 1 }, 'B')]),
    ).toHaveLength(1);
    expect(clusterDayEntries([run('a', { tmdb: 1 }), run('b', { tmdb: 2 })])).toHaveLength(2);
    expect(
      clusterDayEntries([run('a', { imdb: 'tt1' }, 'A'), run('b', { imdb: 'tt1' }, 'B')]),
    ).toHaveLength(1);
    expect(clusterDayEntries([run('a', { imdb: 'tt1' }), run('b', { imdb: 'tt2' })])).toHaveLength(
      2,
    );
  });

  test('id-less shows fold only under the same title', () => {
    expect(clusterDayEntries([run('a', {}, 'A'), run('b', {}, 'B')])).toHaveLength(2);
  });

  test('Hardcover sorts first among a cluster’s providers', () => {
    const summary = summarizeCluster(
      clusterDayEntries([{ ...run('a', { tmdb: 1 }), providers: ['trakt', 'hardcover'] }])[0],
    );
    expect(summary.providers).toEqual(['hardcover', 'trakt']);
  });
});

describe('formatEpisodeDetail — edges', () => {
  test('unsorted episodes form ranges in order', () => {
    expect(formatEpisodeDetail({ type: 'TV', episodes: [3, 1, 2, 10] })).toBe('Ep 1–3, 10');
  });
  test('reading events name themselves', () => {
    expect(
      formatEpisodeDetail({
        type: 'BOOK',
        episodes: [],
        readingEvent: 'started',
      }),
    ).toBe('Started');
    expect(
      formatEpisodeDetail({
        type: 'BOOK',
        episodes: [],
        readingEvent: 'progressed',
      }),
    ).toBe('Updated progress');
  });
  test('an unchanged page or percent reads as a single value', () => {
    expect(
      formatEpisodeDetail({
        type: 'BOOK',
        episodes: [],
        pages: { from: 5, to: 5 },
      }),
    ).toBe('Page 5');
    expect(
      formatEpisodeDetail({
        type: 'BOOK',
        episodes: [],
        percent: { from: 50, to: 50 },
      }),
    ).toBe('50%');
  });
});

test('formatDayParts names every month', () => {
  expect(
    Array.from(
      { length: 12 },
      (_, month) =>
        formatDayParts(`2026-${`${month + 1}`.padStart(2, '0')}-01`, '2026-12-31').label,
    ),
  ).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
});
