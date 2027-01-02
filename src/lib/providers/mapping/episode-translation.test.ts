import { describe, expect, test } from 'bun:test';

import { buildAlignment, placeEntryEpisodes } from './alignment';
import type { AniZipEpisodeMap } from './anizip';
import { continuePrequelTable, entryNumberFor, placeByAirDate } from './episode-translation';
import type { SeasonLayout } from './season-layout';

/**
 * Entry-relative 1..n → canonical `season`, starting at `firstCanonical` and
 * `firstAbsolute`. Mirrors an ani.zip table: every row carries both the TVDB
 * pair and the absolute position.
 */
function table(
  season: number,
  entryNumbers: readonly number[],
  firstCanonical = 1,
  firstAbsolute = firstCanonical,
): AniZipEpisodeMap {
  return new Map(
    entryNumbers.map((entryNumber, index) => [
      entryNumber,
      {
        season,
        number: firstCanonical + index,
        absolute: firstAbsolute + index,
      },
    ]),
  );
}

/** A real layout, probed 2026-07-27 (both trackers agreed). */
const ONE_CONTINUOUS_SEASON: SeasonLayout = [{ season: 1, episodeCount: 24 }];

const SEQUEL_TABLE = table(2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 1, 13);

const TWO_SEASONS: SeasonLayout = [
  { season: 1, episodeCount: 4 },
  { season: 2, episodeCount: 12 },
];

const ABSOLUTE_GAP: AniZipEpisodeMap = new Map([
  [1, { season: 1, number: 16, absolute: 16 }],
  [2, { season: 1, number: 17, absolute: 18 }],
  [3, { season: 1, number: 18, absolute: 19 }],
]);

type Options = { layout: SeasonLayout | null; declaredEpisodeCount?: number };
const translateEntryEpisodes = (
  table: AniZipEpisodeMap | null,
  numbers: readonly number[],
  { layout, declaredEpisodeCount }: Options,
) =>
  placeEntryEpisodes(
    buildAlignment({
      table,
      through: Math.max(0, ...numbers),
      total: declaredEpisodeCount,
      lastCour: {},
    }),
    numbers,
    layout,
  );

describe('placeEntryEpisodes', () => {
  test('resolves every episode into the destination numbering, extrapolating just past the table', () => {
    const longRunner: AniZipEpisodeMap = new Map([
      ...table(1, [1, 2, 3, 4]),
      [5, { season: 2, number: 1, absolute: 5 }],
      [6, { season: 2, number: 2, absolute: 6 }],
    ]);
    const cases: [AniZipEpisodeMap, number[], Options, { season: number; number: number }[]][] = [
      [
        SEQUEL_TABLE,
        [1, 2, 3],
        { layout: ONE_CONTINUOUS_SEASON },
        [
          { season: 1, number: 13 },
          { season: 1, number: 14 },
          { season: 1, number: 15 },
        ],
      ],
      [SEQUEL_TABLE, [12], { layout: ONE_CONTINUOUS_SEASON }, [{ season: 1, number: 24 }]],
      [
        SEQUEL_TABLE,
        [12],
        { layout: ONE_CONTINUOUS_SEASON, declaredEpisodeCount: 12 },
        [{ season: 1, number: 24 }],
      ],
      [longRunner, [5], { layout: TWO_SEASONS }, [{ season: 2, number: 1 }]],
      [ABSOLUTE_GAP, [3], { layout: ONE_CONTINUOUS_SEASON }, [{ season: 1, number: 18 }]],
    ];
    for (const [row, [map, episodes, options, expected]] of cases.entries()) {
      expect({ row, result: translateEntryEpisodes(map, episodes, options) }).toEqual({
        row,
        result: { ok: true, episodes: expected },
      });
    }
  });

  test('misses with a reason instead of guessing or writing raw TVDB numbers', () => {
    const boundaryTable: AniZipEpisodeMap = new Map([
      ...table(1, [1, 2, 3, 4]),
      [5, { season: 2, number: 1, absolute: 5 }],
    ]);
    const gapped: AniZipEpisodeMap = new Map([
      ...table(2, [1, 2, 3, 4]),
      ...table(2, [6, 7, 8, 9, 10, 11], 6, 6),
    ]);
    const gappedSeason: AniZipEpisodeMap = new Map([
      [1, { season: 1, number: 1, absolute: 1 }],
      [2, { season: 1, number: 3, absolute: 2 }],
      [3, { season: 1, number: 4, absolute: 3 }],
    ]);
    const one = { layout: ONE_CONTINUOUS_SEASON };
    const cases: [AniZipEpisodeMap | null, number[], Options, string | null][] = [
      [boundaryTable, [6], { layout: TWO_SEASONS }, 'season boundary'],
      [SEQUEL_TABLE, [14], one, 'no season mapping for episode 14'],
      [SEQUEL_TABLE, [13], { ...one, declaredEpisodeCount: 12 }, 'past this entry'],
      [gapped, [3], one, 'gaps'],
      [gappedSeason, [2], one, 'gaps'],
      [SEQUEL_TABLE, [11], { layout: [{ season: 1, episodeCount: 12 }] }, 'no season'],
      [SEQUEL_TABLE, [1], { layout: null }, 'season list'],
      [null, [1], one, 'no ani.zip season mapping for this entry'],
      [new Map(), [1], one, null],
      [SEQUEL_TABLE, [], one, null],
      [SEQUEL_TABLE, [11, 20], one, null],
      [table(2, [3, 4, 5], 3, 15), [1], one, null],
      [ABSOLUTE_GAP, [4], one, null],
    ];
    for (const [row, [map, episodes, options, reason]] of cases.entries()) {
      const result = translateEntryEpisodes(map, episodes, options);
      expect({ row, ok: result.ok }).toEqual({ row, ok: false });
      if (reason != null) expect(result.ok === false && result.reason).toContain(reason);
    }
  });
});

describe('entryNumberFor', () => {
  test('reads a canonical episode back by its direct season number, never by a shifted absolute', () => {
    expect(entryNumberFor(ABSOLUTE_GAP, { season: 1, number: 18 })).toBe(3);
    expect(entryNumberFor(ABSOLUTE_GAP, { season: 1, number: 19 })).toBeNull();
    const shifted: AniZipEpisodeMap = new Map([
      [2, { season: 1, number: 1, absolute: 2 }],
      [3, { season: 1, number: 2, absolute: 3 }],
    ]);
    expect(entryNumberFor(shifted, { season: 1, number: 2 })).toBe(3);
    expect(entryNumberFor(shifted, { season: 1, number: 3 })).toBeNull();
  });
});

// Koori no Jouheki (2026): AniList splits the 28 episodes TMDB keeps in one
// season into two entries, and ani.zip had no rows for the second one.
describe('continuePrequelTable', () => {
  test('continues a second cour from a complete prequel table, and never across a season boundary', () => {
    const firstCour = table(1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(
      translateEntryEpisodes(continuePrequelTable(firstCour, 14, [3]), [3], {
        layout: [{ season: 1, episodeCount: 28 }],
      }),
    ).toEqual({ ok: true, episodes: [{ season: 1, number: 17 }] });
    expect(continuePrequelTable(firstCour, 24, [3])).toBeNull();

    const prequel = table(
      2,
      Array.from({ length: 12 }, (_, i) => i + 1),
      13,
      38,
    );
    const translated = translateEntryEpisodes(continuePrequelTable(prequel, 12, [1]), [1], {
      layout: [
        { season: 1, episodeCount: 23 },
        { season: 2, episodeCount: 24 },
        { season: 3, episodeCount: 5 },
      ],
    });
    expect(translated.ok).toBe(false);
  });
});

describe('placeByAirDate', () => {
  const season = (number: number, first: number, days: string[]) => ({
    number,
    title: `Season ${number}`,
    episodes: days.map((firstAired, index) => ({
      number: first + index,
      title: `Episode ${first + index}`,
      firstAired,
    })),
  });
  const oneEpisode = {
    episodes: 1,
    airing: [{ episode: 1, airingAt: Date.parse('2026-10-03T14:00:00Z') / 1000 }],
  };

  test('places a special that airs apart from the rest of its season', () => {
    const seasons = [season(5, 14, ['2024-10-19', '2026-10-03'])];
    expect(placeByAirDate(oneEpisode, seasons)).toEqual(new Map([[1, { season: 5, number: 15 }]]));
  });

  test('skips a special that airs next to a weekly episode of the show', () => {
    const premiere = season(2, 1, ['2026-10-04', '2026-10-11']);
    const finale = season(2, 11, ['2026-09-26', '2026-10-03']);
    expect(placeByAirDate(oneEpisode, [premiere])).toBeNull();
    expect(placeByAirDate(oneEpisode, [finale])).toBeNull();
  });

  test('skips a run that starts a season or belongs to a monthly run', () => {
    const undatedNext = season(2, 1, ['2026-10-04', '']);
    const monthly = season(2, 1, ['2026-09-04', '2026-10-04', '2026-11-04']);
    const undatedBetween = season(2, 12, ['2025-12-20', '2026-10-03', '', '2026-10-17']);
    for (const seasons of [
      [season(2, 1, ['2026-10-04'])],
      [undatedNext],
      [monthly],
      [undatedBetween],
    ])
      expect(placeByAirDate(oneEpisode, seasons)).toBeNull();
  });

  test('places a special when the next episode has no date', () => {
    const seasons = [season(5, 14, ['2024-10-19', '2026-10-03', ''])];
    expect(placeByAirDate(oneEpisode, seasons)).toEqual(new Map([[1, { season: 5, number: 15 }]]));
  });

  test('skips a show whose specials have no data, and ignores an announced season', () => {
    const placed = season(5, 14, ['2024-10-19', '2026-10-03']);
    expect(placeByAirDate(oneEpisode, [placed, season(0, 1, [])])).toBeNull();
    expect(placeByAirDate(oneEpisode, [placed, season(6, 1, [])])?.size).toBe(1);
  });

  test('skips a special that TMDB files in season 0', () => {
    const special = season(0, 3, ['2026-10-03']);
    expect(placeByAirDate(oneEpisode, [special])).toBeNull();
    expect(placeByAirDate(oneEpisode, [season(2, 1, ['2026-10-04']), special])).toBeNull();
  });
});
