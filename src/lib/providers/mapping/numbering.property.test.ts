import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import {
  simklCombinedRelease,
  simklNumberEvidence,
  type SimklEpisodeRow,
} from '@/lib/providers/simkl/reads';
import type { NormalizedSeason } from '@/types/media';

import { buildAlignment, placeEntryEpisodes } from './alignment';
import { entryNumberFor, placeByAirDate } from './episode-translation';
import { placeInLayout } from './season-layout';

const simklNumbersMatchSchedule = (
  rows: readonly SimklEpisodeRow[],
  dates: AniListEpisodeSchedule,
  numbers: readonly number[],
) => numbers.every((number) => simklNumberEvidence(rows, dates)(number) != null);

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const START = Date.UTC(2025, 3, 2, 15);
const iso = (ms: number) => new Date(ms).toISOString();
const range = (length: number) => Array.from({ length }, (_, index) => index + 1);

const schedule = (dates: readonly number[], duration = 24): AniListEpisodeSchedule => ({
  episodes: dates.length,
  duration,
  airing: dates.map((ms, index) => ({ episode: index + 1, airingAt: ms / 1000 })),
});
const simklRows = (dates: readonly number[]): SimklEpisodeRow[] =>
  dates.map((ms, index) => ({ type: 'episode', episode: index + 1, date: iso(ms) }));
const weekly = (length: number, from = START) =>
  range(length).map((n) => from + (n - 1) * 7 * DAY_MS);

const lengthArb = fc.integer({ min: 2, max: 26 });
const jitterArb = fc.integer({ min: -20, max: 20 }).map((hours) => hours * HOUR_MS);

describe('N1: Simkl gets a number only when it names the same episode (#660)', () => {
  test('equal numbering passes, with a date shift of less than a day', () => {
    fc.assert(
      fc.property(lengthArb, jitterArb, (length, jitter) => {
        const rows = simklRows(weekly(length).map((ms) => ms + jitter));
        expect(simklNumbersMatchSchedule(rows, schedule(weekly(length)), range(length))).toBe(true);
      }),
    );
  });

  test('numbering that is off by whole episodes never passes', () => {
    fc.assert(
      fc.property(lengthArb, fc.integer({ min: 1, max: 5 }), fc.nat(), (length, shift, pick) => {
        const rows = simklRows(weekly(length + shift, START - shift * 7 * DAY_MS));
        const number = (pick % length) + 1;
        expect(simklNumbersMatchSchedule(rows, schedule(weekly(length)), [number])).toBe(false);
      }),
    );
  });
});

describe('N2: a release is combined only when one Simkl episode holds all of it (#686, #687)', () => {
  const releaseArb = fc.record({
    parts: fc.integer({ min: 2, max: 13 }),
    duration: fc.integer({ min: 5, max: 60 }),
    jitter: jitterArb,
  });

  test('a same-day release gives its last episode', () => {
    fc.assert(
      fc.property(releaseArb, ({ parts, duration, jitter }) => {
        const dates = range(parts).map(() => START);
        const rows = simklRows([START + jitter]);
        const plan = schedule(dates, duration);
        expect(simklCombinedRelease(rows, plan, parts * duration)).toBe(parts);
        expect(simklCombinedRelease(rows, plan, duration)).toBeNull();
        expect(simklCombinedRelease(rows, plan, null)).toBeNull();
      }),
    );
  });

  test('a weekly release and a Simkl record with every episode are not combined', () => {
    fc.assert(
      fc.property(releaseArb, ({ parts, duration }) => {
        const minutes = parts * duration;
        expect(
          simklCombinedRelease(simklRows([START]), schedule(weekly(parts), duration), minutes),
        ).toBeNull();
        const sameDay = range(parts).map(() => START);
        expect(
          simklCombinedRelease(simklRows(sameDay), schedule(sameDay, duration), minutes),
        ).toBeNull();
      }),
    );
  });
});

describe('N3: an unmapped special goes to the episodes with its dates, or nowhere (#662)', () => {
  const worldArb = fc.record({
    season: fc.integer({ min: 1, max: 4 }),
    before: fc.integer({ min: 1, max: 24 }),
    run: fc.integer({ min: 1, max: 4 }),
    gapDays: fc.integer({ min: 0, max: 200 }),
    jitter: jitterArb,
  });
  const seasons = (number: number, dates: readonly number[]): NormalizedSeason[] => [
    {
      number: 0,
      episodes: [{ id: 's0', number: 1, firstAired: iso(START - 2000 * DAY_MS) }],
    } as unknown as NormalizedSeason,
    {
      number,
      episodes: dates.map((ms, index) => ({
        id: `e${index + 1}`,
        number: index + 1,
        firstAired: iso(ms),
      })),
    } as unknown as NormalizedSeason,
  ];

  test('a run far from the rest of its season keeps its place', () => {
    fc.assert(
      fc.property(worldArb, ({ season, before, run, gapDays, jitter }) => {
        const gap = (gapDays + 50) * DAY_MS;
        const earlier = weekly(before, START - gap - before * 7 * DAY_MS);
        const placed = placeByAirDate(
          schedule(weekly(run).map((ms) => ms + jitter)),
          seasons(season, [...earlier, ...weekly(run)]),
        );
        expect([...(placed ?? [])]).toEqual(
          range(run).map((n) => [n, { season, number: before + n }]),
        );
      }),
    );
  });

  test('a run next to the rest of its season has no place', () => {
    fc.assert(
      fc.property(worldArb, ({ season, before, run }) => {
        const dates = weekly(before + run);
        const placed = placeByAirDate(schedule(dates.slice(before)), seasons(season, dates));
        expect(placed).toBeNull();
      }),
    );
  });
});

describe('N4: an entry episode translates to a place that leads back to it (#35, #283, #585, #589)', () => {
  const showArb = fc.record({
    earlier: fc.array(fc.integer({ min: 1, max: 26 }), { maxLength: 3 }),
    length: fc.integer({ min: 1, max: 26 }),
    split: fc.boolean(),
  });

  test('split and single-season trackers', () => {
    fc.assert(
      fc.property(showArb, fc.nat(), ({ earlier, length, split }, pick) => {
        const offset = earlier.reduce((sum, count) => sum + count, 0);
        const season = earlier.length + 1;
        const map = new Map(
          range(length).map((n) => [n, { season, number: n, absolute: offset + n }]),
        );
        const layout = split
          ? [...earlier, length].map((episodeCount, index) => ({ season: index + 1, episodeCount }))
          : [{ season: 1, episodeCount: offset + length }];
        const number = (pick % length) + 1;
        const result = placeEntryEpisodes(buildAlignment({ table: map }), [number], layout);
        const place = split ? { season, number } : { season: 1, number: offset + number };
        expect(result).toEqual({ ok: true, episodes: [place] });
        expect(entryNumberFor(map, place)).toBe(number);
      }),
    );
  });

  test('a translated episode always exists on the tracker', () => {
    const rowArb = fc.record({
      season: fc.integer({ min: 0, max: 4 }),
      number: fc.integer({ min: 1, max: 30 }),
      absolute: fc.option(fc.integer({ min: 1, max: 90 }), { nil: undefined }),
    });
    const layoutArb = fc.uniqueArray(
      fc.record({
        season: fc.integer({ min: 0, max: 4 }),
        episodeCount: fc.integer({ min: 0, max: 30 }),
      }),
      { selector: ({ season }) => season },
    );
    fc.assert(
      fc.property(rowArb, layoutArb, (row, layout) => {
        const place = placeInLayout(layout, row);
        if (place == null) return;
        const slot = layout.find(({ season }) => season === place.season);
        expect(place.season).toBeGreaterThan(0);
        expect(place.number).toBeGreaterThan(0);
        expect(place.number).toBeLessThanOrEqual(slot?.episodeCount ?? 0);
      }),
      { numRuns: 500 },
    );
  });

  test('a number past the table goes at most two episodes further', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 24 }),
        fc.integer({ min: 1, max: 9 }),
        (known, past) => {
          const map = new Map(range(known).map((n) => [n, { season: 1, number: n, absolute: n }]));
          const result = placeEntryEpisodes(
            buildAlignment({ table: map, through: known + past, lastCour: {} }),
            [known + past],
            [{ season: 1, episodeCount: 100 }],
          );
          expect(result.ok).toBe(past <= 2);
        },
      ),
    );
  });
});
