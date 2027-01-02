import { describe, expect, test } from 'bun:test';

import { buildAlignment } from '@/lib/providers/mapping/alignment';
import type { AniZipEpisodeMap } from '@/lib/providers/mapping/anizip';
import { canonicalSeasonTitle as titleOf } from './season-label';

const canonicalSeasonTitle = (table: AniZipEpisodeMap | null | undefined) =>
  titleOf(table === undefined ? undefined : buildAlignment({ table }));

function table(season: number, count: number, firstCanonical = 1): AniZipEpisodeMap {
  return new Map(
    Array.from({ length: count }, (_, index) => [
      index + 1,
      { season, number: firstCanonical + index },
    ]),
  );
}

describe('canonicalSeasonTitle (plan 0027 R8)', () => {
  test('names the one real season an entry maps to, and nothing on a miss or a straddle', () => {
    expect(canonicalSeasonTitle(table(2, 12))).toBe('Season 2');
    expect(canonicalSeasonTitle(table(2, 12, 13))).toBe('Season 2');
    expect(canonicalSeasonTitle(table(1, 24))).toBe('Season 1');
    expect(canonicalSeasonTitle(null)).toBeNull();
    expect(canonicalSeasonTitle(undefined)).toBeNull();
    expect(canonicalSeasonTitle(new Map())).toBeNull();
    const straddling: AniZipEpisodeMap = new Map([...table(2, 12), [13, { season: 3, number: 1 }]]);
    expect(canonicalSeasonTitle(straddling)).toBeNull();
  });
});
