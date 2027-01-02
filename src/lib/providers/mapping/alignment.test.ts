import { expect, test } from 'bun:test';
import * as fc from 'fast-check';

import {
  aniListEpisodesAt,
  aniListEpisodesOf,
  buildAlignment,
  canonicalEpisodes,
  canonicalOf,
  reasonText,
  simklEpisodesOf,
  watchedOnSimkl,
  type AlignmentFacts,
} from './alignment';
import type { AniZipCanonicalEpisode } from './anizip';

const DAY_MS = 86_400_000;
const START = Date.UTC(2025, 3, 2, 15);
const range = (length: number) => Array.from({ length }, (_, index) => index + 1);

/** A table of 1 to 15 rows. Some rows can be missing, and Simkl numbers can be one lower. */
const tableArb = fc
  .record({
    length: fc.integer({ min: 1, max: 15 }),
    missing: fc.uniqueArray(fc.integer({ min: 1, max: 15 }), { maxLength: 3 }),
    season: fc.integer({ min: 1, max: 4 }),
    first: fc.integer({ min: 1, max: 13 }),
    shifted: fc.boolean(),
  })
  .map(
    ({ length, missing, season, first, shifted }) =>
      new Map(
        range(length)
          .filter((n) => !missing.includes(n) && !(shifted && n === 1))
          .map((n): [number, AniZipCanonicalEpisode] => [
            n,
            {
              season,
              number: first + n - 1,
              absolute: first + n - 1,
              ...(shifted ? { anidb: n - 1 } : {}),
            },
          ]),
      ),
  );

const datesArb = fc
  .record({
    parts: fc.integer({ min: 1, max: 6 }),
    simkl: fc.integer({ min: 0, max: 6 }),
    days: fc.constantFrom(0, 7),
    minutes: fc.constantFrom(null, 24, 48, 144),
  })
  .map(({ parts, simkl, days, minutes }) => {
    const at = (n: number) => START + (n - 1) * days * DAY_MS;
    return {
      simkl: range(simkl).map((n) => ({
        type: 'episode',
        episode: n,
        date: new Date(at(n)).toISOString(),
      })),
      anilist: {
        episodes: parts,
        duration: 24,
        airing: range(parts).map((n) => ({ episode: n, airingAt: at(n) / 1000 })),
      },
      soleMinutes: minutes,
    };
  });

const lastCourArb: fc.Arbitrary<AlignmentFacts['lastCour']> = fc.oneof(
  fc.constant(null),
  fc.constant({}),
  fc.constant({ prequel: 'none' as const }),
  tableArb.map((table) => ({ prequel: { table, episodes: Math.max(0, ...table.keys()) } })),
);

const factsArb: fc.Arbitrary<AlignmentFacts> = fc
  .record({
    table: fc.oneof(
      fc.constant(null),
      fc.constant('unverified' as const),
      fc.constant(new Map()),
      tableArb,
    ),
    through: fc.integer({ min: 0, max: 20 }),
    total: fc.option(fc.integer({ min: 1, max: 20 }), { nil: undefined }),
    dates: fc.option(datesArb),
    aired: fc.option(tableArb),
    lastCour: lastCourArb,
  })
  .map((facts) =>
    facts.table === 'unverified' || (facts.table?.size ?? 0) > 0
      ? { ...facts, dates: null, aired: null }
      : facts,
  );

const rowsIn = (table: AlignmentFacts['table']) =>
  table == null || table === 'unverified' ? null : table;

test('each AniList episode is in one row, and each link has episodes or a reason', () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      const alignment = buildAlignment(facts);
      const numbers = alignment.flatMap((row) => row.anilist);
      expect(numbers).toEqual(range(numbers.length));
      expect(numbers.length).toBeGreaterThanOrEqual(facts.through ?? 0);
      for (const { simkl, canonical } of alignment) {
        for (const link of [simkl, canonical]) {
          if ('unknown' in link) expect(reasonText(link.unknown, 1).length).toBeGreaterThan(0);
          else expect([link.episodes.length > 0, link.evidence.length > 0]).toEqual([true, true]);
        }
      }
    }),
    { numRuns: 1000 },
  );
});

test('a link reads the same in both directions', () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      const alignment = buildAlignment(facts);
      for (const { anilist, simkl } of alignment) {
        if ('unknown' in simkl) {
          expect(simklEpisodesOf(alignment, anilist)).toEqual(simkl);
          continue;
        }
        expect(aniListEpisodesOf(alignment, simkl.episodes)).toEqual(anilist);
        expect(simklEpisodesOf(alignment, anilist)).toEqual({ episodes: simkl.episodes });
      }
      for (const [number, place] of canonicalEpisodes(alignment)) {
        expect(aniListEpisodesAt(alignment, [place])).toEqual([number]);
        expect(canonicalOf(alignment, number)).toMatchObject({ episodes: [place] });
      }
    }),
    { numRuns: 1000 },
  );
});

test('a gap is never filled', () => {
  fc.assert(
    fc.property(factsArb, (facts) => {
      const alignment = buildAlignment(facts);
      const table = rowsIn(facts.table);
      const last = Math.max(0, ...(table?.keys() ?? []));
      for (const { anilist, simkl, canonical } of alignment) {
        const [number] = anilist;
        if (facts.table === 'unverified') {
          expect([simkl, canonical]).toEqual([{ unknown: 'unverified' }, { unknown: 'unverified' }]);
        } else if (last > 0) {
          const row = table?.get(number);
          expect('episodes' in canonical && canonical.evidence === 'ani.zip').toBe(row != null);
          if (row == null && (number < last || number > last + 2))
            expect('unknown' in canonical).toBe(true);
        } else if (facts.dates == null) {
          expect(simkl).toEqual({ unknown: 'no-simkl-match' });
        }
      }
    }),
    { numRuns: 1000 },
  );
});

test('a log of a combined release saves it only with its last episode', () => {
  const at = Date.UTC(2026, 11, 31, 12);
  const alignment = buildAlignment({
    table: new Map(),
    aired: new Map([
      [1, { season: 5, number: 15 }],
      [2, { season: 5, number: 16 }],
    ]),
    dates: {
      simkl: [{ type: 'episode', episode: 1, date: new Date(at).toISOString() }],
      anilist: {
        episodes: 2,
        duration: 24,
        airing: [1, 2].map((episode) => ({ episode, airingAt: at / 1000 })),
      },
      soleMinutes: 48,
    },
  });
  expect(alignment).toEqual([
    {
      anilist: [1, 2],
      simkl: { episodes: [1], evidence: 'combined release' },
      canonical: {
        episodes: [
          { season: 5, number: 15 },
          { season: 5, number: 16 },
        ],
        evidence: 'air date',
      },
    },
  ]);
  expect(simklEpisodesOf(alignment, [1])).toEqual({ unfinished: alignment[0] });
  expect(simklEpisodesOf(alignment, [2])).toEqual({ episodes: [1] });
  expect(simklEpisodesOf(alignment, [1, 2])).toEqual({ episodes: [1] });
  expect(canonicalOf(alignment, 2)).toMatchObject({ episodes: [{ season: 5, number: 16 }] });
  for (const part of [1, 2]) {
    expect(watchedOnSimkl(alignment, part, new Set(['1-1']))).toBe(true);
    expect(watchedOnSimkl(alignment, part, new Set())).toBe(false);
  }
});

test('an episode watched on Simkl stays watched when the alignment cannot be read', () => {
  const watched = new Set(['1-1', '1-2']);
  const shifted = buildAlignment({
    table: new Map([
      [2, { season: 1, number: 1, anidb: 1 }],
      [3, { season: 1, number: 2, anidb: 2 }],
      [4, { season: 1, number: 3, anidb: 3 }],
    ]),
  });
  expect([2, 3, 4].map((n) => watchedOnSimkl(shifted, n, watched))).toEqual([true, true, false]);
  const unread = buildAlignment({ table: null, dates: null, through: 3 });
  for (const alignment of [unread, undefined])
    expect([1, 2, 3].map((n) => watchedOnSimkl(alignment, n, watched))).toEqual([
      true,
      true,
      false,
    ]);
});
