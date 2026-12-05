import { expect, test } from 'bun:test';

import {
  findAniListProgress,
  findProgressRow,
  firstRow,
  indexLibrary,
  mergeMediaProgress,
  rowsWith,
  sameProgressItem,
  type MediaProgress,
} from './media-progress';
import type { NormalizedMediaItem } from '@/types/media';

const film: NormalizedMediaItem = {
  id: 'letterboxd-vampire-hunter-d',
  title: 'Vampire Hunter D',
  year: 1985,
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: { letterboxd: 'vampire-hunter-d' },
};
const anime = {
  ...film,
  id: 'anilist-732',
  title: 'VAMPIRE HUNTER D',
  type: 'ANIME' as const,
  isFilm: true,
  externalIds: { anilist: 732 },
  totalEpisodes: 1,
};
const itemOf = (row: NormalizedMediaItem) => row;

test('completed AniList films match Letterboxd titles without a shared tracker ID', () => {
  const match = findAniListProgress(film, [{ item: anime, status: 'COMPLETED' }]);
  expect(match?.item.externalIds.anilist).toBe(732);
  expect(
    mergeMediaProgress(film, [
      {
        watched: true,
        completed: match?.status === 'COMPLETED',
        current: 0,
        total: 1,
        unit: 'episode',
      },
    ]).completed,
  ).toBe(true);
});

test('film matching accepts an exact alias but rejects ambiguous titles, wrong years and series', () => {
  const aliased = {
    ...anime,
    title: 'Different primary title',
    titles: { english: 'Vampire Hunter D' },
  };
  expect(findAniListProgress(film, [{ item: aliased, status: 'COMPLETED' }])?.item.id).toBe(
    anime.id,
  );
  for (const candidates of [
    [anime, { ...anime, id: 'anilist-2' }],
    [{ ...anime, year: 2000 }],
    [{ ...anime, isFilm: false }],
  ])
    expect(
      findAniListProgress(
        film,
        candidates.map((item) => ({ item, status: 'COMPLETED' })),
      ),
    ).toBeUndefined();
});

test('movie/TV ID collisions and sibling anime cours never share progress', () => {
  const tv = { ...film, type: 'TV' as const, externalIds: { tmdb: 9463 } };
  expect(sameProgressItem({ ...film, externalIds: { tmdb: 9463 } }, tv)).toBe(false);
  expect(
    sameProgressItem(
      { ...anime, isFilm: false, externalIds: { anilist: 1, tmdb: 42 } },
      { ...anime, isFilm: false, externalIds: { anilist: 2, tmdb: 42 } },
    ),
  ).toBe(false);
});

test('a snapshot is indexed once', () => {
  const a = [film];
  const b = [film];
  const index = indexLibrary(a, itemOf);
  expect(indexLibrary(a, itemOf)).toBe(index);
  expect(indexLibrary(b, itemOf)).not.toBe(index);
});

test('an indexed lookup returns the earliest matching row, as a scan would', () => {
  const byTrakt = { ...film, id: 'trakt-row', externalIds: { trakt: 2 } };
  const byTmdb = { ...film, id: 'tmdb-row', externalIds: { tmdb: 1 } };
  const tv = { ...film, id: 'tv-row', type: 'TV' as const, externalIds: { trakt: 2 } };
  const index = indexLibrary([tv, byTmdb, byTrakt], (row) => row);
  expect(findProgressRow(index, { ...film, externalIds: { tmdb: 1, trakt: 2 } })?.id).toBe(
    'tmdb-row',
  );
  expect(
    findProgressRow(
      indexLibrary([byTrakt, byTmdb], (row) => row),
      { ...film, externalIds: { tmdb: 1, trakt: 2 } },
    )?.id,
  ).toBe('trakt-row');
});

test('provider progress takes the furthest count, not the sum, and a begun series is incomplete', () => {
  const tv = { ...film, type: 'TV' as const, totalEpisodes: 12 };
  const sources: MediaProgress[] = [3, 5].map((current) => ({
    current,
    total: 12,
    watched: true,
    completed: false,
    unit: 'episode',
  }));
  expect(mergeMediaProgress(tv, sources)).toMatchObject({
    current: 5,
    watched: true,
    completed: false,
    total: 12,
  });
  expect(mergeMediaProgress(tv, [{ ...sources[0], current: 12 }]).completed).toBe(true);
});

test('Serializd season counts never masquerade as episode progress and unknown totals stay unknown', () => {
  const tv = { ...film, type: 'TV' as const, totalEpisodes: 50 };
  const seasons: MediaProgress = {
    current: 1,
    total: 5,
    watched: true,
    completed: false,
    unit: 'season',
  };
  expect(mergeMediaProgress(tv, [seasons])).toMatchObject({
    current: 1,
    total: 5,
    unit: 'season',
    completed: false,
  });
  expect(mergeMediaProgress(tv, [{ ...seasons, total: undefined }])).toMatchObject({
    total: undefined,
    completed: false,
  });
});

const tv = (externalIds: NormalizedMediaItem['externalIds']): NormalizedMediaItem => ({
  ...film,
  type: 'TV',
  externalIds,
});
const series = (externalIds: NormalizedMediaItem['externalIds']): NormalizedMediaItem => ({
  ...anime,
  isFilm: false,
  externalIds,
});

test('progress matches need a shared id and the same film, manga and series kind', () => {
  expect(sameProgressItem(tv({ tmdb: 1 }), tv({ tmdb: 1 }))).toBe(true);
  expect(sameProgressItem(tv({ tmdb: 1 }), tv({ tmdb: 2 }))).toBe(false);
  expect(sameProgressItem(tv({ tmdb: 1 }), tv({ trakt: 1 }))).toBe(false);
  expect(
    sameProgressItem({ ...anime, externalIds: { tmdb: 1 } }, { ...film, externalIds: { tmdb: 1 } }),
  ).toBe(true);
  expect(
    sameProgressItem({ ...film, externalIds: { tmdb: 1 } }, { ...anime, externalIds: { tmdb: 1 } }),
  ).toBe(true);
  const manga = { ...series({ anilist: 7 }), type: 'MANGA' as const };
  expect(sameProgressItem(manga, manga)).toBe(true);
  expect(sameProgressItem(manga, series({ anilist: 7 }))).toBe(false);
  expect(sameProgressItem(series({ anilist: 7 }), manga)).toBe(false);
});

test('anime series match only on their AniList or Simkl entry', () => {
  expect(sameProgressItem(series({ anilist: 1 }), series({ anilist: 1 }))).toBe(true);
  expect(sameProgressItem(series({ simkl: 5 }), series({ simkl: 5 }))).toBe(true);
  expect(sameProgressItem(series({ simkl: 5 }), series({ simkl: 6 }))).toBe(false);
  expect(sameProgressItem(series({ mal: 3 }), series({ mal: 3 }))).toBe(false);
});

test('an index finds every row holding a value, in list order', () => {
  const years = [2001, 1999, 2001, 2000, undefined, 2001];
  const index = indexLibrary(
    years.map((year, at) => ({ ...film, id: `${at}`, year })),
    itemOf,
  );
  expect([...rowsWith(index, 'year', 2001)]).toEqual([0, 2, 5]);
  expect([...rowsWith(index, 'year', 1999)]).toEqual([1]);
  expect([...rowsWith(index, 'year', 2000)]).toEqual([3]);
  expect([...rowsWith(index, 'year', 1998)]).toEqual([]);
  expect([...rowsWith(index, 'year', 2002)]).toEqual([]);
  const slugs = indexLibrary(
    ['b', 'a', 'c', 'a'].map((letterboxd) => tv({ letterboxd })),
    itemOf,
  );
  expect([...rowsWith(slugs, 'letterboxd', 'a')]).toEqual([1, 3]);
  expect([...rowsWith(slugs, 'letterboxd', 'c')]).toEqual([2]);
});

test('firstRow takes the earliest row that shares any key', () => {
  const rows = [tv({ trakt: 2 }), tv({ tmdb: 1 })];
  const index = indexLibrary(rows, itemOf);
  expect(firstRow(index, tv({ tmdb: 1, trakt: 2 }), ['tmdb', 'trakt'])).toBe(rows[0]);
  expect(firstRow(index, tv({ tmdb: 3 }), ['tmdb', 'trakt'])).toBeUndefined();
});

test('an exact AniList id wins, and only films fall back to titles', () => {
  const show = series({ anilist: 9 });
  const library = [
    { item: { ...anime, id: 'film-row' }, status: 'COMPLETED' },
    { item: show, status: 'CURRENT' },
  ];
  const index = indexLibrary(library, (entry) => entry.item);
  expect(findAniListProgress(series({ anilist: 9 }), index)?.status).toBe('CURRENT');
  expect(findAniListProgress({ ...film, type: 'TV' }, library)).toBeUndefined();
  expect(findAniListProgress({ ...anime, externalIds: {} }, library)?.item.id).toBe('film-row');
  expect(
    findAniListProgress(film, [
      {
        item: {
          ...anime,
          title: 'Other',
          titles: { romaji: undefined, english: 'Vampire Hunter D' },
        },
        status: 'COMPLETED',
      },
      {
        item: { ...anime, id: 'other', title: 'Another film' },
        status: 'COMPLETED',
      },
    ])?.item.title,
  ).toBe('Other');
});

const source = (overrides: Partial<MediaProgress>): MediaProgress => ({
  watched: false,
  completed: false,
  current: 0,
  unit: 'episode',
  ...overrides,
});

test('a watched film is one of one, complete', () => {
  for (const item of [film, { ...anime, totalEpisodes: undefined }])
    expect(
      mergeMediaProgress(item, [source({ watched: true }), source({ unit: 'season', current: 2 })]),
    ).toEqual({
      watched: true,
      completed: true,
      current: 1,
      total: 1,
      unit: 'episode',
    });
  expect(mergeMediaProgress(film, [])).toEqual({
    watched: false,
    completed: false,
    current: 0,
    total: 1,
    unit: 'episode',
  });
});

test('seasons count only when nothing counts episodes', () => {
  const show = { ...film, type: 'TV' as const };
  expect(
    mergeMediaProgress(show, [
      source({ unit: 'season', current: 5, total: 4 }),
      source({ current: 3, total: 12 }),
    ]),
  ).toMatchObject({ unit: 'episode', current: 3, total: 12 });
  expect(
    mergeMediaProgress(show, [source({ current: 0 }), source({ unit: 'season', current: 1 })]),
  ).toMatchObject({ unit: 'season', current: 1 });
  expect(
    mergeMediaProgress({ ...show, currentProgress: 2 }, [source({ unit: 'season', current: 1 })]),
  ).toMatchObject({ unit: 'episode', current: 2 });
  expect(mergeMediaProgress(show, [source({})])).toMatchObject({
    unit: 'episode',
  });
});

test('totals prefer the item, then the first positive source total', () => {
  const show = { ...film, type: 'TV' as const };
  expect(mergeMediaProgress({ ...show, totalEpisodes: 24 }, [source({ total: 12 })]).total).toBe(
    24,
  );
  expect(
    mergeMediaProgress(show, [source({}), source({ total: 0 }), source({ total: 12 })]).total,
  ).toBe(12);
  expect(mergeMediaProgress({ ...show, totalEpisodes: 0 }, []).completed).toBe(false);
});

test('any source marks a show watched or completed', () => {
  const show = { ...film, type: 'TV' as const };
  expect(mergeMediaProgress(show, []).watched).toBe(false);
  expect(mergeMediaProgress({ ...show, currentProgress: 3 }, []).watched).toBe(true);
  expect(
    mergeMediaProgress(show, [source({}), source({ watched: true, completed: true })]),
  ).toMatchObject({ watched: true, completed: true });
});
