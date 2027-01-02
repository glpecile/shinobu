import { describe, expect, test } from 'bun:test';

import { buildAlignment, watchedKeysInLayout as watchedKeys } from './alignment';
import type { AniZipEpisodeMap } from './anizip';
import { placeInLayout, type SeasonLayout } from './season-layout';

const watchedKeysInLayout = (
  layout: SeasonLayout | null,
  table: AniZipEpisodeMap | null,
  ...progress: [number, boolean?]
) => watchedKeys(layout, buildAlignment({ table }), ...progress);

/**
 * Every layout below is a real one, probed against both Trakt and TMDB on
 * 2026-07-27 — the two agreed on all six shows sampled.
 */

describe('placeInLayout', () => {
  test('progress marks only mapped episodes, counting AniDB numbers when asked', () => {
    const linkClick = [
      { season: 2, episodeCount: 12 },
      { season: 3, episodeCount: 6 },
    ];
    const episodes = new Map([
      [1, { season: 3, number: 1 }],
      [6, { season: 3, number: 6 }],
    ]);
    expect([...watchedKeysInLayout(linkClick, episodes, 6)]).toEqual(['3-1', '3-6']);
    expect([...watchedKeysInLayout(linkClick, episodes, 5)]).toEqual(['3-1']);
    expect([...watchedKeysInLayout(linkClick, null, 6)]).toEqual([]);
    expect([...watchedKeysInLayout(null, episodes, 6)]).toEqual([]);

    // Mushoku Tensei II (146065): AniList e1 is the special, e2..e4 are AniDB 1..3.
    const layout = [{ season: 2, episodeCount: 25 }];
    const shifted = new Map([
      [2, { season: 2, number: 1, anidb: 1 }],
      [3, { season: 2, number: 2, anidb: 2 }],
      [4, { season: 2, number: 3, anidb: 3 }],
      [5, { season: 2, number: 4, anidb: 4 }],
    ]);
    expect([...watchedKeysInLayout(layout, shifted, 3, true)]).toEqual(['2-1', '2-2', '2-3']);
    expect([...watchedKeysInLayout(layout, shifted, 3)]).toEqual(['2-1', '2-2']);
  });
  test('keeps the TVDB pair the destination holds, else places by absolute number', () => {
    type Row = Parameters<typeof placeInLayout>[1];
    const cases: [SeasonLayout | null, Row, { season: number; number: number } | null][] = [
      // Mushoku Tensei: both trackers split it the way TVDB does.
      [
        [
          { season: 0, episodeCount: 3 },
          { season: 1, episodeCount: 23 },
          { season: 2, episodeCount: 24 },
          { season: 3, episodeCount: 5 },
        ],
        { season: 2, number: 13, absolute: 38 },
        { season: 2, number: 13 },
      ],
      // 100 Girlfriends S3 E4 against a single 28-episode season.
      [
        [{ season: 1, episodeCount: 28 }],
        { season: 3, number: 4, absolute: 28 },
        { season: 1, number: 28 },
      ],
      [
        [
          { season: 1, episodeCount: 12 },
          { season: 2, episodeCount: 24 },
        ],
        { season: 1, number: 20, absolute: 20 },
        { season: 2, number: 8 },
      ],
      // Solo Leveling S2: specials never absorb absolute numbering.
      [
        [
          { season: 0, episodeCount: 1 },
          { season: 1, episodeCount: 25 },
        ],
        { season: 2, number: 1, absolute: 13 },
        { season: 1, number: 13 },
      ],
      [[{ season: 1, episodeCount: 12 }], { season: 2, number: 1, absolute: 40 }, null],
      [[{ season: 1, episodeCount: 24 }], { season: 3, number: 4 }, null],
      [null, { season: 1, number: 1, absolute: 1 }, null],
      [[], { season: 1, number: 1, absolute: 1 }, null],
      [[{ season: 0, episodeCount: 4 }], { season: 1, number: 1, absolute: 1 }, null],
    ];
    for (const [index, [layout, row, expected]] of cases.entries()) {
      expect({ index, place: placeInLayout(layout, row) }).toEqual({ index, place: expected });
    }
  });
});
