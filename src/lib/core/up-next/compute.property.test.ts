import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import { localDayOffset } from '@/lib/time/relative-day';
import type { NormalizedMediaItem } from '@/types/media';

import { isNewEpisode } from './badges';
import { computeUpNext, identityKeys, UP_NEXT_WINDOW_DAYS } from './compute';
import { entryInstant } from './entry';
import type { UpNextData, UpNextInputs } from './types';

const NOW = new Date(2026, 6, 15, 12);
const at = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60_000).toISOString();
const hoursArb = fc.integer({ min: -24 * 20, max: 24 * 12 });

const media = (
  id: string,
  externalIds: NormalizedMediaItem['externalIds'],
  over: Partial<NormalizedMediaItem> = {},
): NormalizedMediaItem => ({
  id,
  title: id,
  coverImage: '',
  type: 'TV',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-01T00:00:00Z',
  externalIds,
  ...over,
});

const showArb = fc.record({
  show: fc.integer({ min: 1, max: 5 }),
  aired: fc.option(hoursArb, { nil: null }),
  airedByCount: fc.boolean(),
  touched: fc.integer({ min: 1, max: 28 }),
});
const touchedAt = (day: number) => `2026-06-${String(day).padStart(2, '0')}T00:00:00Z`;
const unique = <T extends { show: number }>(arb: fc.Arbitrary<T>) =>
  fc.uniqueArray(arb, { maxLength: 5, selector: ({ show }) => show });

const inputsArb: fc.Arbitrary<UpNextInputs> = fc
  .record({
    trakt: unique(showArb),
    simkl: unique(showArb),
    calendar: unique(showArb),
    releases: unique(showArb),
    anilist: unique(
      fc.record({
        show: fc.integer({ min: 1, max: 5 }),
        progress: fc.integer({ min: 0, max: 12 }),
        airing: fc.option(fc.tuple(fc.integer({ min: 1, max: 12 }), hoursArb), { nil: null }),
        planning: fc.boolean(),
        unfinishedPrequel: fc.boolean(),
        linked: fc.boolean(),
        premiered: fc.option(hoursArb, { nil: null }),
      }),
    ),
  })
  .map(({ trakt, simkl, calendar, releases, anilist }) => ({
    progress: [
      ...trakt.map((row) => ({ row, source: 'trakt' as const })),
      ...simkl.map((row) => ({ row, source: 'simkl' as const })),
    ].map(({ row, source }) => ({
      item: media(
        `${source}-${row.show}`,
        { tmdb: row.show },
        { lastUpdated: touchedAt(row.touched) },
      ),
      source,
      nextEpisode: {
        season: 1,
        number: 3,
        firstAired: row.aired == null ? null : at(row.aired),
      },
      nextEpisodeAiredByCount: row.airedByCount,
    })),
    calendar: calendar.flatMap(({ show, aired }) =>
      aired == null
        ? []
        : [
            {
              item: media(`trakt-${show}`, { tmdb: show }),
              source: 'trakt' as const,
              episode: { season: 1, number: 3, firstAired: at(aired) },
            },
          ],
    ),
    releases: releases.flatMap(({ show, aired }) =>
      aired == null
        ? []
        : [
            {
              item: media(`trakt-film-${show}`, { tmdb: show }, { type: 'MOVIE' as const }),
              kind: 'digital' as const,
              date: at(aired).slice(0, 10),
              source: 'trakt' as const,
            },
          ],
    ),
    anilist: anilist.map(
      ({ show, progress, airing, planning, unfinishedPrequel, linked, premiered }) => ({
        item: media(
          `anilist-${show}`,
          { anilist: 100 + show },
          { type: 'ANIME', currentProgress: progress },
        ),
        status: planning ? ('PLANNING' as const) : ('CURRENT' as const),
        totalEpisodes: 12,
        hasUnfinishedPrequel: unfinishedPrequel,
        nextAiring: airing == null ? null : { episode: airing[0], airingAt: at(airing[1]) },
        ...(premiered == null ? {} : { firstAired: at(premiered) }),
        ...(linked ? { tmdbId: show } : {}),
      }),
    ),
    errors: [],
  }));

const all = ({ continueWatching, calendar }: UpNextData) => [...continueWatching, ...calendar];
const check = (law: (inputs: UpNextInputs, data: UpNextData) => void) =>
  fc.assert(
    fc.property(inputsArb, (inputs) => law(inputs, computeUpNext(inputs, NOW))),
    { numRuns: 300 },
  );

describe('U1: an episode is offered only after it airs (#103, #145, #146)', () => {
  test('generated libraries', () =>
    check((inputs, { continueWatching, calendar }) => {
      const proven = new Set(
        inputs.progress.filter((row) => row.nextEpisodeAiredByCount).map(({ item }) => item.id),
      );
      for (const entry of continueWatching) {
        const instant = entryInstant(entry);
        if (instant != null) expect(Date.parse(instant)).toBeLessThanOrEqual(NOW.getTime());
        else if (entry.source !== 'anilist') expect(proven.has(entry.item.id)).toBe(true);
        else if (entry.kind === 'episode') {
          const row = inputs.anilist.find(({ item }) => item.id === entry.item.id);
          expect(entry.episode.number).toBeLessThan(row?.nextAiring?.episode ?? Infinity);
        }
      }
      for (const entry of calendar) {
        const offset = localDayOffset(entryInstant(entry), NOW);
        expect(offset).toBeGreaterThanOrEqual(0);
        expect(offset).toBeLessThan(UP_NEXT_WINDOW_DAYS);
        if (entry.kind === 'episode') {
          expect(Date.parse(entry.episode.firstAired ?? '')).toBeGreaterThan(NOW.getTime());
        }
      }
    }));
});

describe('U2: one show has one card per section (#105, #315)', () => {
  test('generated libraries', () =>
    check((inputs, data) => {
      const tmdbOf = new Map(inputs.anilist.map(({ item, tmdbId }) => [item.id, tmdbId]));
      for (const section of [data.continueWatching, data.calendar]) {
        const keys = section
          .filter(({ kind }) => kind === 'episode')
          .flatMap(({ item }) =>
            identityKeys({ tmdb: tmdbOf.get(item.id), ...item.externalIds }).filter((key) =>
              key.startsWith('tmdb:'),
            ),
          );
        expect(new Set(keys).size).toBe(keys.length);
      }
    }));
});

describe('U3: a folded copy stays named on the card that replaced it (#491)', () => {
  test('generated libraries', () =>
    check((inputs, data) => {
      const visible = new Set(
        all(data).flatMap(({ item, twinIds }) => [item.id, ...(twinIds ?? [])]),
      );
      const empty = { calendar: [], releases: [], anilist: [], errors: [] };
      for (const row of inputs.progress) {
        const twin = inputs.anilist.find(({ tmdbId }) => tmdbId === row.item.externalIds.tmdb);
        if (twin != null && !visible.has(twin.item.id)) continue;
        const alone = computeUpNext({ ...empty, progress: [row] }, NOW);
        if (all(alone).length > 0) expect(visible).toContain(row.item.id);
      }
    }));
});

describe('U4: a planned sequel waits for its prequel (#181)', () => {
  test('generated libraries', () =>
    check((inputs, { continueWatching }) => {
      const waiting = new Set(
        inputs.anilist
          .filter((row) => row.status === 'PLANNING' && row.hasUnfinishedPrequel === true)
          .map(({ item }) => item.id),
      );
      expect(continueWatching.filter(({ item }) => waiting.has(item.id))).toEqual([]);
    }));
});

describe('U5: new episodes come first, newest first (#359)', () => {
  test('generated libraries', () =>
    check((_, { continueWatching }) => {
      const fresh = continueWatching.map((entry) => isNewEpisode(entry, NOW));
      const count = fresh.filter(Boolean).length;
      expect(fresh.slice(0, count).every(Boolean)).toBe(true);
      const dates = continueWatching.slice(0, count).map((entry) => entryInstant(entry) ?? '');
      expect(dates).toEqual(dates.toSorted().toReversed());
    }));
});
