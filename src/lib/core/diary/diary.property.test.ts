import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';

import { groupDiaryEntries, mergeDiaryEntries, summarizeDay } from './merge';
import { diaryStates, nextDiaryCursor, type DiaryCursor, type DiaryPage } from './pages';

const PROVIDERS = ['trakt', 'simkl', 'serializd', 'anilist', 'letterboxd'] as const;
const ZONES = [
  { zone: 'UTC', hours: 0 },
  { zone: 'Etc/GMT+11', hours: -11 },
  { zone: 'Etc/GMT-14', hours: 14 },
];
const DAY_MS = 24 * 60 * 60_000;
const START = Date.UTC(2026, 2, 1);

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
  lastUpdated: '2026-01-01T00:00:00Z',
  externalIds,
  ...over,
});

const instantArb = fc
  .integer({ min: 0, max: 5 * 24 * 60 - 1 })
  .map((minute) => new Date(START + minute * 60_000).toISOString());

const logArb = fc
  .record({
    provider: fc.constantFrom<ProviderId>(...PROVIDERS),
    watchedAt: instantArb,
    dateOnly: fc.boolean(),
    film: fc.boolean(),
    tmdb: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
    anilist: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
    title: fc.constantFrom('Dune', 'Heat', 'Ran'),
    episode: fc.integer({ min: 1, max: 3 }),
  })
  .map(({ provider, watchedAt, dateOnly, film, tmdb, anilist, title, episode }) => ({
    provider,
    watchedAt: dateOnly ? watchedAt.slice(0, 10) : watchedAt,
    ...(dateOnly ? { dateOnly } : {}),
    item: media(
      `${provider}-${title}`,
      { ...(tmdb == null ? {} : { tmdb }), ...(anilist == null ? {} : { anilist }) },
      { title, year: 2020, type: film ? 'MOVIE' : 'TV' },
    ),
    ...(film ? {} : { episodes: [episode], season: 1 }),
  }));
const logsArb = fc
  .array(logArb, { maxLength: 14 })
  .map((logs) =>
    logs.map((log, index): NormalizedDiaryEntry => ({ ...log, id: `${log.provider}-${index}` })),
  );

describe('D1: each log is in one row, on the day the user picked (#443, #458)', () => {
  test('generated days', () => {
    fc.assert(
      fc.property(logsArb, fc.constantFrom(...ZONES), (logs, { zone, hours }) => {
        const dayOf = ({ dateOnly, watchedAt }: NormalizedDiaryEntry) =>
          dateOnly === true
            ? watchedAt
            : new Date(Date.parse(watchedAt) + hours * 60 * 60_000).toISOString().slice(0, 10);
        const days = groupDiaryEntries(logs, zone);
        const shown = days.flatMap(({ key, entries }) =>
          entries.flatMap((row) => row.logs.map((log) => `${log.id}@${key}`)),
        );
        expect(shown.toSorted()).toEqual(logs.map((log) => `${log.id}@${dayOf(log)}`).toSorted());
        const keys = days.map(({ key }) => key);
        expect(keys).toEqual([...new Set(keys)].toSorted().toReversed());
      }),
    );
  });
});

describe('D2: a row has one log per tracker and never joins films with different ids (#356, #443)', () => {
  test('generated days', () => {
    fc.assert(
      fc.property(logsArb, (logs) => {
        for (const row of groupDiaryEntries(logs, 'UTC').flatMap(({ entries }) => entries)) {
          expect(new Set(row.logs.map(({ provider }) => provider)).size).toBe(row.logs.length);
          expect(row.providers.toSorted()).toEqual(
            row.logs.map(({ provider }) => provider).toSorted(),
          );
        }
      }),
    );
  });

  const film = (
    provider: ProviderId,
    externalIds: NormalizedMediaItem['externalIds'],
  ): NormalizedDiaryEntry => ({
    id: `${provider}-1`,
    provider,
    watchedAt: '2026-03-01T20:00:00Z',
    item: media(`${provider}-dune`, externalIds, { title: 'Dune', year: 2020, type: 'MOVIE' }),
  });
  const rowsOf = (logs: readonly NormalizedDiaryEntry[]) =>
    groupDiaryEntries(logs, 'UTC').flatMap(({ entries }) =>
      entries.map(({ providers }) => providers.toSorted()),
    );

  test('two films with one name and year stay apart, also next to a log with no id', () => {
    const logs = [film('trakt', { tmdb: 1 }), film('letterboxd', { tmdb: 2 }), film('simkl', {})];
    fc.assert(
      fc.property(fc.shuffledSubarray(logs, { minLength: 2 }), (shown) => {
        expect(rowsOf(shown)).toHaveLength(
          shown.filter(({ item }) => item.externalIds.tmdb != null).length,
        );
      }),
    );
  });

  test('a shared id wins over a shared name', () => {
    const films = [film('trakt', { tmdb: 1 }), film('simkl', { tmdb: 2, mal: 3 })];
    fc.assert(
      fc.property(fc.shuffledSubarray(films, { minLength: 2 }), (shown) => {
        const rows = rowsOf([...shown, film('anilist', { mal: 3 })]);
        expect(rows).toHaveLength(2);
        expect(rows).toContainEqual(['anilist', 'simkl']);
      }),
    );
  });

  test('a log that shares an id with two rows joins them, in any arrival order', () => {
    const logs = [
      film('trakt', { tmdb: 1, imdb: 'tt1' }),
      film('letterboxd', { tmdb: 2 }),
      film('simkl', { tmdb: 2, imdb: 'tt1' }),
    ];
    fc.assert(
      fc.property(fc.shuffledSubarray(logs, { minLength: 3 }), (shown) => {
        expect(rowsOf(shown)).toHaveLength(1);
      }),
    );
  });
});

describe('D3: one log sent to several trackers counts once (#356, #450, #558)', () => {
  const cast = fc.record({
    episodes: fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 6 }),
    trackers: fc.uniqueArray(fc.constantFrom(...PROVIDERS), { minLength: 1 }),
  });

  const batch = cast.chain(({ episodes, trackers }) => {
    const logs = episodes.flatMap((episode) =>
      trackers.map((provider): NormalizedDiaryEntry => ({
        id: `${provider}-${episode}`,
        provider,
        watchedAt: '2026-03-01T20:00:00Z',
        episodes: [episode],
        ...(provider === 'anilist' ? {} : { season: 1 }),
        item: media(`${provider}-show`, {
          tmdb: 7,
          ...(provider === 'anilist' ? { anilist: 70 } : {}),
        }),
      })),
    );
    return fc.record({
      count: fc.constant(episodes.length),
      logs: fc.shuffledSubarray(logs, { minLength: logs.length }),
    });
  });

  test('generated batches, in any arrival order', () => {
    fc.assert(
      fc.property(batch, ({ count, logs }) => {
        const [day] = groupDiaryEntries(logs, 'UTC');
        expect(day.entries).toHaveLength(count);
        expect(summarizeDay(day.entries).episodes).toBe(count);
      }),
    );
  });

  test('a later cour that AniList numbers from one', () => {
    fc.assert(
      fc.property(cast, fc.integer({ min: 41, max: 60 }), ({ episodes }, offset) => {
        const logs = episodes.flatMap((episode): NormalizedDiaryEntry[] => [
          {
            id: `serializd-${episode}`,
            provider: 'serializd',
            watchedAt: '2026-03-01T20:00:00Z',
            season: 1,
            episodes: [offset + episode],
            item: media('serializd-show', { tmdb: 7 }),
          },
          {
            id: `anilist-${episode}`,
            provider: 'anilist',
            watchedAt: '2026-03-01T20:00:00Z',
            episodes: [episode],
            item: media('anilist-show', { tmdb: 7, anilist: 70 }, { type: 'ANIME' }),
          },
        ]);
        const [day] = groupDiaryEntries(logs, 'UTC');
        expect(summarizeDay(day.entries).episodes).toBe(episodes.length);
      }),
    );
  });
});

describe('D4: paging shows every log, with no gap on the way (#332, #677)', () => {
  const PAGE = 3;
  const historyArb = fc
    .uniqueArray(fc.integer({ min: 0, max: 400 }), { maxLength: 12 })
    .map((days) => days.toSorted((a, b) => a - b));
  const worldArb = fc.record({
    histories: fc.record({ trakt: historyArb, serializd: historyArb, anilist: historyArb }),
    failures: fc.uniqueArray(fc.integer({ min: 1, max: 20 }), { maxLength: 6 }),
  });
  type World = typeof worldArb extends fc.Arbitrary<infer T> ? T : never;

  const history = (world: World, provider: keyof World['histories']) =>
    world.histories[provider].map((day): NormalizedDiaryEntry => ({
      id: `${provider}-${day}`,
      provider,
      watchedAt: new Date(START - day * DAY_MS).toISOString(),
      item: media(`${provider}-${day}`, {}),
    }));
  const ids = (entries: readonly NormalizedDiaryEntry[]) => entries.map(({ id }) => id);

  function drain(world: World, onStep: (pages: readonly DiaryPage[]) => void): DiaryPage[] {
    const pages: DiaryPage[] = [];
    let cursor: DiaryCursor | undefined = { trakt: 1, serializd: 1, anilist: 1 };
    for (let step = 0; cursor != null; step++) {
      expect(step).toBeLessThan(60);
      pages.push({
        slices: Object.fromEntries(
          Object.entries(cursor).map(([key, page]) => {
            if (world.failures.includes(step)) {
              return [key, { entries: [], next: page, error: 'down' }];
            }
            const all = history(world, key as keyof World['histories']);
            return [
              key,
              {
                entries: all.slice((page - 1) * PAGE, page * PAGE),
                next: all.length > page * PAGE ? page + 1 : undefined,
              },
            ];
          }),
        ),
      });
      onStep(pages);
      cursor = nextDiaryCursor(pages);
    }
    return pages;
  }

  test('generated histories with failed pages', () => {
    fc.assert(
      fc.property(worldArb, (world) => {
        const all = Object.keys(world.histories).flatMap((key) =>
          history(world, key as keyof World['histories']),
        );
        let previous: string[] = [];
        const pages = drain(world, (loaded) => {
          const shown = mergeDiaryEntries(diaryStates(loaded));
          const oldest = shown.at(-1)?.watchedAt;
          const due = all.filter(({ watchedAt }) => oldest != null && watchedAt > oldest);
          expect(ids(shown)).toEqual(expect.arrayContaining(ids(due)));
          expect(ids(shown)).toEqual(expect.arrayContaining(previous));
          previous = ids(shown);
        });
        expect(ids(mergeDiaryEntries(diaryStates(pages))).toSorted()).toEqual(ids(all).toSorted());
      }),
    );
  });
});

describe('D5: arrival order does not change the rows', () => {
  const content = ({ provider, watchedAt, dateOnly, item, episodes }: NormalizedDiaryEntry) =>
    JSON.stringify([provider, watchedAt, dateOnly, item, episodes]);
  const rowsOf = (logs: readonly NormalizedDiaryEntry[]) =>
    groupDiaryEntries(logs, 'UTC')
      .map(({ key, entries }) => [
        key,
        entries.map((row) => row.logs.map(content).toSorted().join()).toSorted(),
      ])
      .map((day) => JSON.stringify(day));

  test('tied rewatches with different AniList bridges', () => {
    const watch = (id: number): NormalizedDiaryEntry => ({
      id: `trakt-${id}`,
      provider: 'trakt',
      watchedAt: '2026-03-01T12:00:00Z',
      item: media('dune', { tmdb: 1 }, { bridgedAniList: { id, title: 'Dune' } }),
    });
    const a = watch(1);
    const b = watch(2);
    const c: NormalizedDiaryEntry = {
      ...a,
      id: 'simkl-1',
      provider: 'simkl',
      item: media('dune', { tmdb: 1 }),
    };
    expect(rowsOf([a, b, c])).toEqual(rowsOf([b, a, c]));
  });

  test('generated days', () => {
    fc.assert(
      fc.property(
        logsArb.chain((logs) =>
          fc.tuple(fc.constant(logs), fc.shuffledSubarray(logs, { minLength: logs.length })),
        ),
        ([logs, shuffled]) => {
          expect(rowsOf(shuffled)).toEqual(rowsOf(logs));
        },
      ),
      { numRuns: 1000 },
    );
  });

  test('films with one name and year stay apart next to a log with only an AniList or MAL id', () => {
    const film = (
      provider: ProviderId,
      hour: number,
      externalIds: NormalizedMediaItem['externalIds'],
    ): NormalizedDiaryEntry => ({
      id: `${provider}-1`,
      provider,
      watchedAt: new Date(START + hour * 60 * 60_000).toISOString(),
      item: media(`${provider}-dune`, externalIds, { title: 'Dune', year: 2020, type: 'MOVIE' }),
    });
    const hours = fc.tuple(...[0, 1, 2].map(() => fc.integer({ min: 0, max: 23 })));
    fc.assert(
      fc.property(
        fc.constantFrom({ anilist: 9 }, { mal: 9 }),
        hours,
        fc.shuffledSubarray([0, 1, 2], { minLength: 3 }),
        (shared, [a, b, c], order) => {
          const logs = [
            film('trakt', a, { tmdb: 1 }),
            film('anilist', b, shared),
            film('simkl', c, { tmdb: 2, ...shared }),
          ];
          const rows = groupDiaryEntries(
            order.map((index) => logs[index]),
            'UTC',
          ).flatMap(({ entries }) => entries.map(({ providers }) => providers.toSorted().join()));
          expect(rows.toSorted()).toEqual(['anilist,simkl', 'trakt']);
        },
      ),
    );
  });
});
