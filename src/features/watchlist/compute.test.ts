import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import { computeWatchlist, watchlistMergeKeys } from './compute';
import type { WatchlistInput } from './types';

function item(
  overrides: Partial<NormalizedMediaItem> & Pick<NormalizedMediaItem, 'id'>,
): NormalizedMediaItem {
  return {
    title: 'Heat',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: {},
    ...overrides,
  };
}

function traktRow(
  overrides: Partial<NormalizedMediaItem> & Pick<NormalizedMediaItem, 'id'>,
  addedAt = '2026-07-20T00:00:00.000Z',
): WatchlistInput {
  return { item: item(overrides), source: 'trakt', addedAt };
}

function letterboxdRow(
  overrides: Partial<NormalizedMediaItem> & Pick<NormalizedMediaItem, 'id'>,
): WatchlistInput {
  return { item: item(overrides), source: 'letterboxd' };
}

describe('computeWatchlist', () => {
  test('backfills only valid, unit-compatible metadata the preferred row lacks, in either order, keeping its identity', () => {
    const preferred: WatchlistInput = {
      source: 'simkl',
      simklWatchedCount: 3,
      item: Object.freeze(
        item({ id: 'simkl-1', runtime: 0, currentProgress: 3, externalIds: { tmdb: 1, simkl: 1 } }),
      ),
    };
    const fallback = traktRow({
      id: 'trakt-1',
      runtime: 90,
      year: 2001,
      externalIds: { tmdb: 1, trakt: 1 },
    });
    for (const inputs of [
      [preferred, fallback],
      [fallback, preferred],
    ]) {
      const [merged] = computeWatchlist(inputs);
      expect(merged.item).toEqual({ ...preferred.item, runtime: 90, year: 2001 });
      expect(merged.sources).toEqual(['trakt', 'simkl']);
      expect(merged.sourceIds.slice().sort()).toEqual(['simkl-1', 'trakt-1']);
      expect(merged.simklWatchedCount).toBe(3);
    }

    const anilist: WatchlistInput = {
      source: 'anilist',
      item: item({
        id: 'anilist-1',
        type: 'ANIME',
        runtime: 24,
        year: 2024,
        externalIds: { imdb: 'same' },
      }),
    };
    const traktFallback = traktRow({
      id: 'trakt-1',
      runtime: 100,
      year: 2001,
      externalIds: { imdb: 'same' },
    });
    expect(computeWatchlist([anilist, traktFallback])[0].item).toEqual(anilist.item);
    const missing = {
      ...anilist,
      item: { ...anilist.item, runtime: undefined, year: undefined },
    };
    expect(computeWatchlist([missing, traktFallback])[0].item).toEqual(missing.item);
    const invalid = {
      ...traktFallback,
      item: { ...traktFallback.item, type: 'TV' as const, runtime: NaN, year: -1 },
    };
    expect(computeWatchlist([missing, invalid])[0].item).toEqual(missing.item);
    const manga = { ...missing, item: { ...missing.item, type: 'MANGA' as const } };
    expect(
      computeWatchlist([manga, { ...invalid, item: { ...invalid.item, runtime: 24 } }])[0].item
        .runtime,
    ).toBeUndefined();
  });

  test('a want-to-read volume and its planned AniList entry merge under the book; a second volume keeps its own card (plan 0117 B6)', () => {
    const planned: WatchlistInput = {
      source: 'anilist',
      anilistStatus: 'PLANNING',
      item: item({
        id: 'anilist-143703',
        title: 'Nisemonogatari',
        type: 'MANGA',
        externalIds: { anilist: 143703 },
        readingCredits: { people: ['NISIOISIN'], format: 'NOVEL', volumes: 2 },
      }),
    };
    const volume: WatchlistInput = {
      source: 'hardcover',
      item: item({
        id: 'hardcover-61',
        title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
        type: 'BOOK',
        externalIds: { hardcover: 61 },
        readingCredits: { people: ['NISIOISIN'] },
      }),
    };
    const second: WatchlistInput = {
      source: 'hardcover',
      item: item({
        id: 'hardcover-62',
        title: 'NISEMONOGATARI, Part 2: Fake Tale (Light Novel)',
        type: 'BOOK',
        externalIds: { hardcover: 62 },
        readingCredits: { people: ['NISIOISIN'] },
      }),
    };
    const [entry, own] = computeWatchlist([planned, volume, second], [planned.item]);
    expect(
      computeWatchlist([planned, second, volume], [planned.item]).map((card) => card.id),
    ).toEqual(['hardcover-61', 'hardcover-62']);
    expect(entry).toMatchObject({
      id: 'hardcover-61',
      sources: ['anilist', 'hardcover'],
      sourceIds: ['anilist-143703', 'hardcover-61'],
      anilistStatus: 'PLANNING',
    });
    expect(entry.item).toMatchObject({
      externalIds: { hardcover: 61 },
      bridgedAniList: { id: 143703, title: 'Nisemonogatari' },
    });
    expect(own).toMatchObject({ id: 'hardcover-62', sources: ['hardcover'] });
  });

  test('a film merges across providers by TMDB id, IMDb id, or a normalised title and exact year', () => {
    const entries = computeWatchlist([
      traktRow({ id: 'trakt-1', title: 'Heat', year: 1995, externalIds: { tmdb: 949 } }),
      letterboxdRow({ id: 'letterboxd-heat', title: 'Heat', year: 1995 }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].sources).toEqual(['trakt', 'letterboxd']);
    expect(entries[0].sourceIds).toEqual(['trakt-1', 'letterboxd-heat']);
    expect(entries[0].id).toBe('trakt-1');
    expect(entries[0].item.externalIds.tmdb).toBe(949);

    const byImdb = computeWatchlist([
      traktRow({ id: 'trakt-1', externalIds: { imdb: 'tt0113277' } }),
      letterboxdRow({
        id: 'letterboxd-heat',
        title: 'Other title',
        externalIds: { imdb: 'tt0113277' },
      }),
    ]);
    expect(byImdb).toHaveLength(1);
    expect(byImdb[0].sources).toEqual(['trakt', 'letterboxd']);

    expect(
      computeWatchlist([
        traktRow({ id: 'trakt-1', title: 'WALL·E', year: 2008 }),
        letterboxdRow({ id: 'letterboxd-wall-e', title: 'Wall-E', year: 2008 }),
      ]),
    ).toHaveLength(1);
  });

  test('rows stay apart across media kinds, on a year off by one, for shows by title, and when unmatchable', () => {
    expect(
      computeWatchlist([
        traktRow({ id: 'trakt-1', title: 'Film', externalIds: { tmdb: 1399 } }),
        traktRow({ id: 'trakt-2', title: 'Series', type: 'TV', externalIds: { tmdb: 1399 } }),
      ]),
    ).toHaveLength(2);

    const unmatched = computeWatchlist([
      traktRow({ id: 'trakt-1', title: 'Heat', year: 1995, externalIds: { tmdb: 949 } }),
      letterboxdRow({ id: 'letterboxd-drive', title: 'Drive', year: 2011 }),
    ]);
    expect(unmatched).toHaveLength(2);
    expect(unmatched.map((entry) => entry.sources)).toEqual([['trakt'], ['letterboxd']]);

    expect(
      computeWatchlist([
        traktRow({ id: 'trakt-1', title: 'Heat', year: 1995 }),
        letterboxdRow({ id: 'letterboxd-heat', title: 'Heat', year: 1996 }),
      ]),
    ).toHaveLength(2);

    expect(
      computeWatchlist([
        traktRow({ id: 'trakt-1', title: 'The Office', type: 'TV', year: 2005 }),
        traktRow({ id: 'trakt-2', title: 'The Office', type: 'TV', year: 2005 }),
      ]),
    ).toHaveLength(2);

    expect(
      computeWatchlist([
        {
          item: item({ id: 'anilist-1', type: 'ANIME', isFilm: true, externalIds: { tmdb: 500 } }),
          source: 'anilist',
        },
        traktRow({ id: 'trakt-1', type: 'TV', externalIds: { tmdb: 500 } }),
      ]),
    ).toHaveLength(2);
  });

  test('a merged anime keeps the AniList item, the latest add-time and the Simkl watch-history hint', () => {
    const entries = computeWatchlist([
      traktRow({
        id: 'trakt-9',
        title: 'Frieren',
        type: 'TV',
        externalIds: { tmdb: 209867 },
      }),
      {
        item: item({
          id: 'anilist-154587',
          title: 'Sousou no Frieren',
          type: 'ANIME',
          externalIds: { anilist: 154587, tmdb: 209867 },
        }),
        source: 'anilist',
        entryId: 42,
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe('anilist-154587');
    expect(entries[0].sources).toEqual(['trakt', 'anilist']);
    expect(entries[0].sourceIds).toEqual(['trakt-9', 'anilist-154587']);

    const dated = computeWatchlist([
      traktRow({ id: 'trakt-1', externalIds: { tmdb: 949 } }, '2026-01-01T00:00:00.000Z'),
      {
        item: item({ id: 'anilist-1', type: 'ANIME', externalIds: { tmdb: 949 } }),
        source: 'anilist',
        addedAt: '2026-07-01T00:00:00.000Z',
      },
    ]);
    expect(dated[0].addedAt).toBe('2026-07-01T00:00:00.000Z');

    const [hinted] = computeWatchlist([
      {
        item: item({ id: 'anilist-1', type: 'ANIME', externalIds: { tmdb: 949 } }),
        source: 'anilist',
      },
      {
        item: item({ id: 'simkl-1', type: 'ANIME', externalIds: { simkl: 1, tmdb: 949 } }),
        source: 'simkl',
        simklWatchedCount: 7,
      },
    ]);
    expect(hinted.item.id).toBe('anilist-1');
    expect(hinted.sources).toEqual(['anilist', 'simkl']);
    expect(hinted.simklWatchedCount).toBe(7);
  });

  test('sorts by add-time descending and files undated rows last, stably', () => {
    const entries = computeWatchlist([
      letterboxdRow({ id: 'letterboxd-a', title: 'A', year: 2001 }),
      traktRow({ id: 'trakt-old', title: 'Old', year: 1997 }, '2026-01-01T00:00:00.000Z'),
      letterboxdRow({ id: 'letterboxd-b', title: 'B', year: 2002 }),
      traktRow({ id: 'trakt-new', title: 'New', year: 1998 }, '2026-07-01T00:00:00.000Z'),
    ]);

    expect(entries.map((entry) => entry.id)).toEqual([
      'trakt-new',
      'trakt-old',
      'letterboxd-a',
      'letterboxd-b',
    ]);
  });
});

describe('watchlistMergeKeys', () => {
  test('emits TMDB, then IMDb, then title+year keys, and none for a bare yearless film', () => {
    expect(
      watchlistMergeKeys(
        item({ id: 'trakt-1', year: 1995, externalIds: { tmdb: 949, imdb: 'tt0113277' } }),
      ),
    ).toEqual(['tmdb:MOVIE:949', 'imdb:tt0113277', 'title:heat|1995']);
    expect(watchlistMergeKeys(item({ id: 'letterboxd-heat' }))).toEqual([]);
  });
});
