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

describe('mergeDiaryEntries', () => {
  test('holds back entries older than a still-paging provider, never behind a failed one', () => {
    const traktOld = [
      entry('trakt', '1', '2026-07-01T12:00:00.000Z'),
      entry('trakt', '2', '2026-07-05T12:00:00.000Z'),
    ];
    const anilistNew = [
      entry('anilist', '1', '2026-07-10T12:00:00.000Z'),
      entry('anilist', '2', '2026-07-15T12:00:00.000Z'),
    ];
    expect(
      mergeDiaryEntries([
        state('trakt', traktOld, { posture: 'done' }),
        state('anilist', anilistNew, { posture: 'paging' }),
      ]).map((e) => e.id),
    ).toEqual(['anilist-2', 'anilist-1']);

    const released = mergeDiaryEntries([
      state('trakt', traktOld, { posture: 'done' }),
      state('anilist', anilistNew, { posture: 'done' }),
    ]);
    expect(released).toHaveLength(4);
    expect(released[0].id).toBe('anilist-2');
    expect(released[3].id).toBe('trakt-1');

    expect(
      mergeDiaryEntries([
        state('trakt', [entry('trakt', '1', '2026-07-10T12:00:00.000Z')], { posture: 'done' }),
        state('anilist', [], { posture: 'failed' }),
      ]).map((e) => e.id),
    ).toEqual(['trakt-1']);

    expect(
      mergeDiaryEntries([
        state('letterboxd', [entry('letterboxd', 'g', '2026-07-20', { dateOnly: true })], {
          posture: 'paging',
        }),
        state('trakt', [entry('trakt', '1', '2026-07-20T20:00:00.000Z')], { posture: 'done' }),
      ]).some((e) => e.id === 'trakt-1'),
    ).toBe(true);

    expect(
      mergeDiaryEntries([
        state('trakt', [entry('trakt', '1', '2026-07-08T00:00:00.000Z')], {
          posture: 'paging',
          readTo: 'garbage',
        }),
        state('anilist', [entry('anilist', '1', '2026-07-01T00:00:00.000Z')]),
      ]).map((e) => e.id),
    ).toEqual(['trakt-1']);
  });

  test('keeps one newest copy per log id and keeps undatable logs', () => {
    const shared = entry('trakt', '5', '2026-07-10T12:00:00.000Z');
    expect(
      mergeDiaryEntries([
        state('trakt', [entry('trakt', '6', '2026-07-11T12:00:00.000Z'), shared, shared]),
      ]).filter((e) => e.id === 'trakt-5'),
    ).toHaveLength(1);

    const older = entry('trakt', '1', '2026-07-01T12:00:00.000Z', {
      item: item({ id: 'old', title: 'Old' }),
    });
    const newer = entry('trakt', '1', '2026-07-02T12:00:00.000Z', {
      item: item({ id: 'new', title: 'New' }),
    });
    for (const entries of [
      [older, newer],
      [newer, older],
    ])
      expect(mergeDiaryEntries([state('trakt', entries)]).map((e) => e.item.id)).toEqual(['new']);
    const same = { ...newer, item: item({ id: 'same' }) };
    expect(mergeDiaryEntries([state('trakt', [newer, same])]).map((e) => e.item.id)).toEqual([
      'new',
    ]);

    expect(
      mergeDiaryEntries([
        state('trakt', [
          entry('trakt', 'old', '1960-01-01T00:00:00.000Z'),
          entry('trakt', 'bad', 'not-a-date'),
          entry('trakt', 'now', '2026-07-01T00:00:00.000Z'),
        ]),
      ]).map((e) => e.id),
    ).toEqual(['trakt-now', 'trakt-bad', 'trakt-old']);
  });
});

test('watermarkProviders routes fetchNextPage to the providers at the watermark', () => {
  expect(
    watermarkProviders([
      state('trakt', [entry('trakt', '1', '2026-07-01T00:00:00.000Z')], { posture: 'done' }),
      state('anilist', [entry('anilist', '1', '2026-07-10T00:00:00.000Z')], { posture: 'paging' }),
      state('letterboxd', [entry('letterboxd', '1', '2026-07-12T00:00:00.000Z')], {
        posture: 'paging',
      }),
    ]),
  ).toEqual(['letterboxd']);

  const filteredPage = [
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
  expect(mergeDiaryEntries(filteredPage).map((e) => e.id)).toEqual(['trakt-1']);
  expect(watermarkProviders(filteredPage)).toEqual(['anilist']);

  const backdated = [
    state('trakt', [entry('trakt', '1', '2026-07-08T00:00:00.000Z')], { posture: 'paging' }),
    state('serializd', [entry('serializd', '1', '2026-07-01T00:00:00.000Z')], {
      posture: 'paging',
      readTo: '2026-07-10T00:00:00.000Z',
    }),
  ];
  expect(mergeDiaryEntries(backdated)).toEqual([]);
  expect(watermarkProviders(backdated)).toEqual(['serializd']);

  expect(
    watermarkProviders([
      state('trakt', [], { posture: 'paging' }),
      state('anilist', [], { posture: 'paging' }),
    ]).sort(),
  ).toEqual(['anilist', 'trakt']);
  expect(
    watermarkProviders([
      state('trakt', [], { posture: 'paging' }),
      state('simkl', [], { posture: 'done' }),
      state('anilist', [], { posture: 'failed' }),
    ]),
  ).toEqual(['trakt']);
});

describe('groupDiaryEntries', () => {
  test('one log of the same item on the same local day from several providers is one row', () => {
    const days = groupDiaryEntries(
      mergeDiaryEntries([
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
      ]),
      TZ_MINUS_5,
    );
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

    const day = '2026-07-31T18:00:00.000Z';
    const [anime] = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [
          entry('simkl', '200-s1e5', day, {
            episodes: [5],
            item: item({
              id: 'simkl-200',
              title: 'KAMUI',
              type: 'ANIME',
              externalIds: { simkl: 200, mal: 999, anilist: 555 },
            }),
          }),
        ]),
        state('anilist', [
          entry('anilist', 'a1', day, {
            episodes: [5],
            item: item({
              id: 'anilist-555',
              title: 'KAMUI ---He is behind you',
              type: 'ANIME',
              externalIds: { anilist: 555 },
            }),
          }),
        ]),
      ]),
      TZ_MINUS_5,
    );
    expect(anime.entries).toHaveLength(1);
    expect(anime.entries[0].providers).toEqual(['simkl', 'anilist']);
    expect(anime.entries[0].item.id).toBe('simkl-200');
    expect(anime.entries[0].episodes).toEqual([5]);
  });

  test('a shared id of any scheme joins two providers and a different one does not', () => {
    for (const [key, a, b] of [
      ['tvdb', 1, 2],
      ['imdb', 'tt1', 'tt2'],
      ['mal', 1, 2],
      ['hardcover', 1, 2],
    ] as const) {
      expect(
        rows([show('trakt', 'a', { [key]: a }), show('simkl', 'b', { [key]: a })]),
      ).toHaveLength(1);
      expect(
        rows([show('trakt', 'a', { [key]: a }), show('simkl', 'b', { [key]: b })]),
      ).toHaveLength(2);
    }
  });

  test('rewatches stay separate rows and pair with the next open row of another provider', () => {
    const movie = { id: 'trakt-603', title: 'Fight Club', externalIds: { tmdb: 603 } };
    const sameDay = groupDiaryEntries(
      mergeDiaryEntries([
        state('trakt', [
          entry('trakt', 'x', '2026-07-20T14:00:00.000Z', { item: item(movie) }),
          entry('trakt', 'y', '2026-07-20T22:00:00.000Z', { item: item(movie) }),
        ]),
      ]),
      TZ_MINUS_5,
    );
    expect(sameDay[0].entries).toHaveLength(2);
    expect(sameDay[0].entries.every((row) => !row.liked)).toBe(true);

    const laterDay = groupDiaryEntries(
      mergeDiaryEntries([
        state('trakt', [
          entry('trakt', 'first', '2026-07-01T20:00:00.000Z', { item: item(movie) }),
          entry('trakt', 'again', '2026-07-20T20:00:00.000Z', { item: item(movie) }),
        ]),
        state('simkl', [
          entry('simkl', '603', '2026-07-20T20:00:00.000Z', {
            item: item({ ...movie, id: 'simkl-603' }),
          }),
        ]),
      ]),
      TZ_MINUS_5,
    );
    expect(laterDay.map((d) => d.entries.length)).toEqual([1, 1]);
    expect(laterDay[0].entries[0].providers).toEqual(['trakt', 'simkl']);
    expect(laterDay[1].entries[0].providers).toEqual(['trakt']);

    expect(
      rows([
        show('trakt', 'x', { tmdb: 1 }),
        show('simkl', 's', { tmdb: 1 }),
        show('trakt', 'y', { tmdb: 1 }),
        show('simkl', 's2', { tmdb: 1 }),
      ]).map((row) => row.providers),
    ).toEqual([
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

  test('episode sets must match for logs to join', () => {
    expect(
      rows([
        show('trakt', 'e', { tmdb: 209867 }, { episodes: [3] }),
        show('anilist', 'e', { tmdb: 209867 }, { episodes: [3, 4, 5] }),
      ]),
    ).toHaveLength(2);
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

  test('a title and year join only when no ids disagree', () => {
    const traktHeat = entry('trakt', 'h', '2026-07-20T18:00:00.000Z', {
      item: item({ id: 'trakt-1', title: 'Heat', year: 1995, externalIds: { trakt: 1 } }),
    });
    const letterboxdHeat = (year: number) =>
      entry('letterboxd', `h${year}`, '2026-07-20', {
        dateOnly: true,
        item: item({
          id: `letterboxd-heat-${year}`,
          title: 'Heat',
          year,
          externalIds: { letterboxd: `heat-${year}` },
        }),
      });
    expect(rows([traktHeat, letterboxdHeat(1995)])).toHaveLength(1);
    expect(rows([traktHeat, letterboxdHeat(1996)])).toHaveLength(2);

    const titled = (provider: ProviderId, title: string, year?: number) =>
      entry(provider, title, '2026-07-20T12:00:00Z', {
        item: item({ id: `${provider}-${title}`, title, year, type: 'TV' }),
      });
    expect(
      rows([titled('trakt', ' Dark  City ', 1998), titled('simkl', 'dark city', 1998)]),
    ).toHaveLength(1);
    expect(rows([titled('trakt', 'Dark', 1998), titled('simkl', 'City', 1998)])).toHaveLength(2);
    expect(rows([titled('trakt', 'Dark', 1998), titled('simkl', 'Dark', 1999)])).toHaveLength(2);

    const named = (
      provider: ProviderId,
      type: 'TV' | 'MOVIE',
      externalIds: object,
      year?: number,
    ) =>
      entry(provider, 'x', '2026-07-20T12:00:00Z', {
        item: item({ id: `${provider}-x`, title: 'Monster', year, type, externalIds }),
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

    const film = (provider: ProviderId, title: string, year: number, externalIds: object) =>
      entry(provider, title, '2026-07-20T12:00:00Z', {
        item: item({ id: `${provider}-${title}`, title, year, externalIds }),
      });
    expect(
      rows([
        film('simkl', 'Solaris', 1972, { simkl: 1, tmdb: 593 }),
        film('letterboxd', 'Solaris', 1972, { tmdb: 2721 }),
      ]),
    ).toHaveLength(2);
    expect(
      rows([
        film('letterboxd', 'Perfect Blue', 1997, { letterboxd: 'perfect-blue' }),
        film('trakt', 'Perfect Blue', 1997, { tmdb: 1, letterboxd: 'perfect-blue' }),
        film('anilist', 'Perfect Blue', 1997, { anilist: 437, tmdb: 2 }),
      ]),
    ).toHaveLength(2);
  });

  test('a log with several ids bridges rows that share none, and keeps every joined log', () => {
    const [bridged] = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [
          entry('simkl', '300-s1e4', '2026-07-31T18:00:02.000Z', {
            episodes: [4],
            item: item({
              id: 'simkl-300',
              title: 'Smoking Behind the Supermarket with You',
              type: 'TV',
              externalIds: { simkl: 300, tmdb: 777, anilist: 888 },
            }),
          }),
        ]),
        state('serializd', [
          entry('serializd', 's1', '2026-07-31T18:00:01.000Z', {
            episodes: [4],
            item: item({
              id: 'serializd-777',
              title: 'Smoking Behind the Supermarket with You',
              type: 'TV',
              externalIds: { tmdb: 777 },
            }),
          }),
        ]),
        state('anilist', [
          entry('anilist', 'a1', '2026-07-31T18:00:00.000Z', {
            episodes: [4],
            item: item({
              id: 'anilist-888',
              title: 'Kimi to Boku no Saigo no Senjou',
              type: 'TV',
              externalIds: { anilist: 888 },
            }),
          }),
        ]),
      ]),
      TZ_MINUS_5,
    );
    expect(bridged.entries).toHaveLength(1);
    expect(bridged.entries[0].providers).toEqual(['simkl', 'serializd', 'anilist']);

    const chained = rows([
      show('serializd', 's', { tmdb: 1 }),
      show('anilist', 'a', { anilist: 2, mal: 20 }),
      show('simkl', 'k', { tmdb: 1, anilist: 2 }),
      show('trakt', 't', { mal: 20 }),
    ]);
    expect(chained).toHaveLength(1);
    expect(chained[0].providers).toEqual(['trakt', 'simkl', 'serializd', 'anilist']);
    expect(chained[0].sourceIds.toSorted()).toEqual([
      'anilist-a-item',
      'serializd-s-item',
      'simkl-k-item',
      'trakt-t-item',
    ]);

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

  test('live anime ids fold a cour, a film by English title and a bridged Hardcover volume', () => {
    const [edgerunners] = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [
          entry('simkl', '2830474-s1e3', '2026-11-14T04:05:02.000Z', {
            episodes: [3],
            item: item({
              id: 'simkl-2830474',
              title: 'Cyberpunk: Edgerunners II',
              type: 'ANIME',
              externalIds: { simkl: 2830474, tmdb: 326788, anilist: 195539 },
            }),
          }),
        ]),
        state('serializd', [
          entry('serializd', 's3', '2026-11-14T04:05:01.000Z', {
            episodes: [3],
            season: 2,
            item: item({
              id: 'serializd-105248',
              title: 'Cyberpunk: Edgerunners',
              type: 'TV',
              externalIds: { tmdb: 105248 },
            }),
          }),
        ]),
        state('anilist', [
          entry('anilist', 'a3', '2026-11-14T04:05:00.000Z', {
            episodes: [3],
            item: item({
              id: 'anilist-195539',
              title: 'Cyberpunk: Edgerunners 2',
              type: 'ANIME',
              externalIds: { anilist: 195539, tmdb: 105248 },
            }),
          }),
        ]),
      ]),
      TZ_MINUS_5,
    );
    expect(edgerunners.entries).toHaveLength(1);
    expect(edgerunners.entries[0].providers).toEqual(['simkl', 'serializd', 'anilist']);
    expect(edgerunners.entries[0].season).toBeUndefined();
    expect(summarizeDay(edgerunners.entries).label).toBe('1 episode of 1 show');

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
    const [housenka] = groupDiaryEntries(
      mergeDiaryEntries([
        state('simkl', [simkl]),
        state('anilist', [anilist]),
        state('letterboxd', [letterboxd]),
      ]),
      'UTC',
    );
    expect(housenka.entries.map((row) => row.providers)).toEqual([
      ['simkl', 'anilist', 'letterboxd'],
    ]);
    expect(housenka.entries[0].logs.map((log) => log.id).toSorted()).toEqual(
      [simkl.id, anilist.id, letterboxd.id].toSorted(),
    );

    const [volume] = groupDiaryEntries(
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
    expect(volume.entries).toHaveLength(1);
    expect(volume.entries[0]).toMatchObject({
      providers: ['hardcover', 'anilist'],
      item: { id: 'hardcover-61', type: 'BOOK' },
    });
  });

  test('a merged row unions episodes, takes the newest time and keeps its primary metadata', () => {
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

    const dated = (provider: ProviderId, dateOnly: boolean) =>
      show(provider, 'x', { tmdb: 1 }, dateOnly ? { watchedAt: '2026-07-20', dateOnly } : {});
    expect(rows([dated('trakt', true), dated('simkl', true)])[0].dateOnly).toBe(true);
    expect(rows([dated('trakt', true), dated('simkl', false)])[0].dateOnly).toBe(false);
    expect(rows([dated('trakt', false), dated('simkl', false)])[0].dateOnly).toBe(false);

    const [reading] = rows([
      entry('hardcover', 'r', '2026-07-20T12:00:00Z', {
        item: item({ id: 'hc', type: 'BOOK', externalIds: { hardcover: 1 } }),
        readingEvent: 'progressed',
        pages: { from: 1, to: 9 },
        percent: { from: 1, to: 3 },
      }),
    ]);
    expect(reading).toMatchObject({
      readingEvent: 'progressed',
      pages: { from: 1, to: 9 },
      percent: { from: 1, to: 3 },
    });

    const [book] = rows([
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
    expect(book.item).toMatchObject({ id: 'book', coverImage: '' });
    expect(book.item.year).toBeUndefined();
  });

  test('days group by local day newest first, timed logs before date-only ones', () => {
    expect(
      groupDiaryEntries(
        mergeDiaryEntries([state('trakt', [entry('trakt', '1', '2026-07-20T23:30:00.000Z')])]),
        TZ_MINUS_5,
      )[0].key,
    ).toBe('2026-07-20');

    expect(
      rows([
        entry('letterboxd', 'd', '2026-07-20', { dateOnly: true }),
        entry('trakt', 'early', '2026-07-20T08:00:00Z', { item: item({ id: 'a', title: 'A' }) }),
        entry('trakt', 'late', '2026-07-20T20:00:00Z', { item: item({ id: 'b', title: 'B' }) }),
      ]).map((row) => row.id),
    ).toEqual(['trakt-late', 'trakt-early', 'letterboxd-d']);

    expect(
      groupDiaryEntries(
        [
          entry('letterboxd', 'd', '2026-07-20', { dateOnly: true }),
          entry('trakt', 'early', '2026-07-19T10:00:00Z', { item: item({ id: 'a', title: 'A' }) }),
          entry('trakt', 'late', '2026-07-19T11:00:00Z', { item: item({ id: 'b', title: 'B' }) }),
        ],
        'Etc/GMT-14',
      )[0].entries.map((row) => row.id),
    ).toEqual(['trakt-late', 'trakt-early', 'letterboxd-d']);

    expect(
      groupDiaryEntries(
        ['2026-07-18', '2026-07-20', '2026-07-19'].map((day) =>
          entry('trakt', day, `${day}T12:00:00Z`),
        ),
        'UTC',
      ).map((day) => day.key),
    ).toEqual(['2026-07-20', '2026-07-19', '2026-07-18']);

    expect(localDayKey({ watchedAt: '2026-07-20T20:00:00Z' }, 'Asia/Tokyo')).toBe('2026-07-21');
    expect(localDayKey({ watchedAt: 'not-a-date' }, 'UTC')).toBe('not-a-date');
  });
});

test('matchesDiaryFormat keeps each kind and puts manga and books under Reading', () => {
  const film = item({ id: 'film' });
  const series = item({ id: 'tv', type: 'TV' });
  expect(matchesDiaryFormat(film, 'ALL')).toBe(true);
  expect(matchesDiaryFormat(film, 'MOVIE')).toBe(true);
  expect(matchesDiaryFormat(series, 'TV')).toBe(true);
  expect(matchesDiaryFormat(film, 'TV')).toBe(false);
  expect(
    [film, item({ id: 'manga', type: 'MANGA' }), item({ id: 'book', type: 'BOOK' })]
      .filter((candidate) => matchesDiaryFormat(candidate, 'READING'))
      .map((candidate) => candidate.id),
  ).toEqual(['manga', 'book']);
});

describe('summarizeDay', () => {
  const log = (
    id: string,
    externalIds: NormalizedMediaItem['externalIds'],
    episodes: number[],
    type: 'TV' | 'ANIME' | 'MANGA' = 'ANIME',
    season?: number,
  ) => mergedEntry({ id, item: item({ id, type, externalIds }), episodes, season });

  test('counts films, episodes, chapters and books in their own units', () => {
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
    expect(summarizeDay([log('a', { anilist: 1 }, [], 'MANGA')]).label).toBe('1 manga');
    expect(
      summarizeDay([log('a', { anilist: 1 }, [1], 'MANGA'), log('b', { anilist: 2 }, [1], 'MANGA')])
        .label,
    ).toBe('2 chapters of 2 manga');
  });

  test('groups a show across id schemes and counts each numbered episode once', () => {
    const cases: [MergedDiaryEntry[], string][] = [
      [
        [
          log('tv', { tmdb: 1 }, [2, 3], 'TV', 1),
          log('anime', { anilist: 2 }, [1, 2, 3], 'ANIME', 1),
          log('bridge', { tmdb: 1, anilist: 2 }, [3, 4], 'ANIME', 1),
        ],
        '4 episodes of 1 show',
      ],
      [
        [1, 2].map((id) => log(`cour-${id}`, { anilist: id, tmdb: 555 }, [1])),
        '2 episodes of 1 show',
      ],
      [
        [log('a', { anilist: 5, mal: 50, tmdb: 1 }, [3]), log('b', { mal: 50, tmdb: 1 }, [3])],
        '1 episode of 1 show',
      ],
      [
        [
          log('a', { anilist: 5, mal: 50, tmdb: 1 }, [3], 'MANGA'),
          log('b', { mal: 50, tmdb: 1 }, [3], 'MANGA'),
        ],
        '1 chapter of 1 manga',
      ],
      [
        [log('a', { anilist: 5, tmdb: 1 }, [3]), log('b', { tmdb: 1 }, [3])],
        '2 episodes of 1 show',
      ],
      [
        [log('a', { tmdb: 1, mal: 10 }, [1]), log('b', { tmdb: 1, mal: 11 }, [1])],
        '2 episodes of 1 show',
      ],
      [
        [log('a', { tmdb: 1, tvdb: 2 }, [1]), log('b', { tvdb: 2, imdb: 'tt9' }, [1])],
        '2 episodes of 1 show',
      ],
      [
        [log('a', { anilist: 1 }, [1], 'TV'), log('b', { anilist: 1 }, [1], 'MANGA')],
        '1 episode of 1 show · 1 chapter of 1 manga',
      ],
      [[log('x', { tvdb: 9 }, [1]), log('y', { tmdb: 1, tvdb: 9 }, [2])], '2 episodes of 1 show'],
      [
        [
          log('a', { tmdb: 1 }, [1]),
          log('b', { anilist: 2, mal: 20 }, [2]),
          log('bridge', { tmdb: 1, anilist: 2 }, []),
          log('d', { mal: 20 }, [3]),
        ],
        '3 episodes of 1 show',
      ],
      [
        [
          log('a', { tmdb: 1, tvdb: 5 }, [1]),
          log('c', { anilist: 2 }, [2]),
          log('bridge', { anilist: 2, tmdb: 1 }, []),
          log('d', { tvdb: 5 }, [3]),
        ],
        '3 episodes of 1 show',
      ],
    ];
    for (const [entries, label] of cases) expect(summarizeDay(entries).label).toBe(label);

    const [overlap] = groupDiaryEntries(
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
    expect(summarizeDay(overlap.entries).label).toBe('2 episodes of 1 show');

    const [fanOut] = groupDiaryEntries(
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
    expect(fanOut.entries).toHaveLength(2);
    expect(summarizeDay(fanOut.entries)).toMatchObject({ label: '1 episode of 1 show', units: 1 });
  });
});

describe('clusterDayEntries', () => {
  test('folds same-show same-season episode logs anchored at the newest, never movies', () => {
    const clusters = clusterDayEntries([ep('e10', 6, 10), ep('e9', 6, 9), ep('e8', 6, 8)]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].entries).toHaveLength(3);
    expect(clusters[0].key).toBe('e10');

    const movie = (id: string) =>
      mergedEntry({
        id,
        item: item({ id: `${id}-fc`, type: 'MOVIE', externalIds: { tmdb: 603 } }),
      });
    expect(clusterDayEntries([movie('m1'), movie('m2')])).toHaveLength(2);
    expect(clusterDayEntries([ep('s6', 6, 1), ep('s5', 5, 12)])).toHaveLength(2);

    const other = mergedEntry({
      id: 'other',
      item: item({ id: 'ot', type: 'TV', externalIds: { tmdb: 999 } }),
      episodes: [1],
      season: 1,
    });
    const interleaved = clusterDayEntries([ep('a', 6, 3), other, ep('b', 6, 2)]);
    expect(interleaved.map((c) => c.key)).toEqual(['a', 'other']);
    expect(interleaved[0].entries.map((e) => e.id)).toEqual(['a', 'b']);

    const run = (id: string, externalIds: NormalizedMediaItem['externalIds'], title = 'Show') =>
      mergedEntry({
        id,
        item: item({ id, title, type: 'TV', externalIds }),
        episodes: [1],
        season: 1,
      });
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
    expect(clusterDayEntries([run('a', {}, 'A'), run('b', {}, 'B')])).toHaveLength(2);
  });

  test('a cluster summary unions episodes and providers and counts them per unit', () => {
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

    const hardcover = summarizeCluster(
      clusterDayEntries([{ ...ep('a', 1, 1), providers: ['trakt', 'hardcover'] }])[0],
    );
    expect(hardcover.providers).toEqual(['hardcover', 'trakt']);

    expect(shortClusterCount({ item: { type: 'TV' }, count: 10 })).toBe('10 eps');
    expect(shortClusterCount({ item: { type: 'ANIME' }, count: 1 })).toBe('1 ep');
    expect(shortClusterCount({ item: { type: 'MANGA' }, count: 4 })).toBe('4 ch');
    expect(formatClusterCount('TV', 10)).toBe('10 episodes');
    expect(formatClusterCount('ANIME', 1)).toBe('1 episode');
    expect(formatClusterCount('MANGA', 12)).toBe('12 chapters');
  });
});

test('formatEpisodeDetail names episodes, chapters and reading progress', () => {
  expect(formatEpisodeDetail({ type: 'TV', season: 2, episodes: [5] })).toBe('S2E5');
  expect(formatEpisodeDetail({ type: 'ANIME', episodes: [1, 2, 3, 7, 9, 10] })).toBe(
    'Ep 1–3, 7, 9–10',
  );
  expect(formatEpisodeDetail({ type: 'TV', episodes: [3, 1, 2, 10] })).toBe('Ep 1–3, 10');
  expect(formatEpisodeDetail({ type: 'MANGA', episodes: [41] })).toBe('Ch 41');
  expect(formatEpisodeDetail({ type: 'MOVIE', episodes: [] })).toBe('');
  expect(formatEpisodeDetail({ type: 'BOOK', episodes: [], readingEvent: 'finished' })).toBe(
    'Finished',
  );
  expect(formatEpisodeDetail({ type: 'BOOK', episodes: [], readingEvent: 'started' })).toBe(
    'Started',
  );
  expect(formatEpisodeDetail({ type: 'BOOK', episodes: [], readingEvent: 'progressed' })).toBe(
    'Updated progress',
  );
  const progressed = { type: 'BOOK', readingEvent: 'progressed' } as const;
  const pages = { from: 27, to: 51 };
  const percent = { from: 12, to: 25 };
  expect(formatEpisodeDetail({ ...progressed, episodes: [], pages, percent, inPages: true })).toBe(
    'Pages 27–51',
  );
  expect(formatEpisodeDetail({ ...progressed, episodes: [], pages, percent, inPages: false })).toBe(
    '+13% (12→25)',
  );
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
  expect(formatEpisodeDetail({ type: 'BOOK', episodes: [], pages: { from: 5, to: 5 } })).toBe(
    'Page 5',
  );
  expect(formatEpisodeDetail({ type: 'BOOK', episodes: [], percent: { from: 50, to: 50 } })).toBe(
    '50%',
  );
});

test('a day header flags today and past years, and a log time is local 24h or empty', () => {
  const today = '2026-07-21';
  expect(formatDayParts('2026-07-21', today)).toEqual({ day: '21', label: 'Today', isToday: true });
  expect(formatDayParts('2026-07-20', today)).toEqual({ day: '20', label: 'Jul', isToday: false });
  expect(formatDayParts('2025-07-20', today)).toEqual({
    day: '20',
    label: 'Jul 25',
    isToday: false,
  });
  expect(
    formatLogTime({ watchedAt: '2026-07-20T23:30:00.000Z', dateOnly: false }, TZ_MINUS_5),
  ).toBe('18:30');
  expect(formatLogTime({ watchedAt: '2026-07-20', dateOnly: true }, TZ_MINUS_5)).toBe('');
  expect(formatLogTime({ watchedAt: 'not-a-date', dateOnly: false }, TZ_MINUS_5)).toBe('');
});
