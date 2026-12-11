import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { ProviderId } from '@/lib/providers/types';
import type { AniZipIds } from '@/lib/providers/mapping/anizip';
import type { NormalizedMediaItem } from '@/types/media';

const calls: string[] = [];
let anizipAnilistId: number | null = null;
let anilistFilmId: number | null = null;
let anilistTitleId: number | null = null;
let anizipBridge: AniZipIds | null = null;
let tmdbByTvdb: number | null = null;
let simklIds: NormalizedMediaItem['externalIds'] | null = null;
let tmdbAnimeMatch: { tmdbId: number; isFilm: boolean } | null = null;
let traktLookupResult: Partial<NormalizedMediaItem> | null = null;
let traktSearchResult: Partial<NormalizedMediaItem> | null = null;
const traktLookups: unknown[] = [];
const simklLookups: unknown[] = [];
let matchCalls = 0;

mock.module('@/state/queries/mapping', () => ({
  cachedAniZipIds: (_client: unknown, lookup: unknown) => {
    calls.push(`anizip:${JSON.stringify(lookup)}`);
    return Promise.resolve(
      anizipBridge ?? (anizipAnilistId == null ? null : { anilist: anizipAnilistId }),
    );
  },
  cachedTmdbTvIdByTvdb: () => Promise.resolve(tmdbByTvdb),
  cachedSimklAnimeIds: (_client: unknown, lookup: unknown) => {
    simklLookups.push(lookup);
    return Promise.resolve(simklIds);
  },
  cachedTmdbAnimeMatch: () => {
    matchCalls += 1;
    return Promise.resolve(tmdbAnimeMatch);
  },
  cachedAniListFilmId: (_client: unknown, params: { title: string; year?: number }) => {
    calls.push(`anilist-film:${params.title}:${params.year ?? 'any'}`);
    return Promise.resolve(anilistFilmId);
  },
  cachedAniListIdByTitle: (_client: unknown, item: NormalizedMediaItem) => {
    calls.push(`anilist-title:${item.title}`);
    return Promise.resolve(anilistTitleId);
  },
  cachedTraktLookup: (_client: unknown, lookup: unknown) => {
    calls.push('trakt-lookup');
    traktLookups.push(lookup);
    return Promise.resolve(traktLookupResult);
  },
  cachedTraktTextSearch: () => {
    calls.push('trakt-search');
    return Promise.resolve(traktSearchResult);
  },
  // Unused here; bun's process-wide mock.module requires every export imported by other test files.
  cachedTmdbMovieIdByTitle: () => {
    calls.push('tmdb-movie-search');
    return Promise.resolve(null);
  },
  cachedAniZipEpisodeMap: () => {
    calls.push('anizip-episodes');
    return Promise.resolve(null);
  },
  cachedSeasonLayout: () => {
    calls.push('season-layout');
    return Promise.resolve(null);
  },
}));

let letterboxdFilm: Partial<NormalizedMediaItem> | null = null;

mock.module('@/state/queries/letterboxd', () => ({
  cachedLetterboxdFilm: () => {
    calls.push('letterboxd-film');
    return Promise.resolve(letterboxdFilm);
  },
}));

let readingBridge: { anilistId: number; volume: number | null } | null = null;

mock.module('@/state/queries/reading-bridge', () => ({
  cachedReadingBridge: () => {
    calls.push('reading-bridge');
    return Promise.resolve(readingBridge);
  },
}));

const { enrichExternalIds } = await import('./enrich');

function chao(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'trakt-1',
    title: 'ChaO',
    coverImage: '',
    type: 'MOVIE',
    year: 2025,
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-25T00:00:00.000Z',
    externalIds: { trakt: 1, tmdb: 1234 },
    ...overrides,
  };
}

const ALL: readonly ProviderId[] = ['trakt', 'anilist', 'letterboxd', 'serializd'];
const client = new QueryClient();

function reset() {
  calls.length = 0;
  traktLookups.length = 0;
  simklLookups.length = 0;
  matchCalls = 0;
  anizipAnilistId = null;
  anilistFilmId = null;
  anilistTitleId = null;
  anizipBridge = null;
  tmdbByTvdb = null;
  simklIds = null;
  tmdbAnimeMatch = null;
  traktLookupResult = null;
  traktSearchResult = null;
  letterboxdFilm = null;
  readingBridge = null;
}

const enrich = (item: NormalizedMediaItem, connected: readonly ProviderId[]) =>
  enrichExternalIds(client, item, connected);

const idlessFilm = (): NormalizedMediaItem => ({
  id: 'letterboxd-hokum',
  title: 'Hokum',
  coverImage: '',
  type: 'MOVIE',
  year: 2026,
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-25T00:00:00.000Z',
  externalIds: {},
});

const slugged = (externalIds: NormalizedMediaItem['externalIds'] = {}) =>
  chao({
    title: 'Hokum',
    externalIds: { letterboxd: 'hokum', ...externalIds },
  });

const anime = (externalIds: NormalizedMediaItem['externalIds'], extra = {}) =>
  chao({ id: 'anilist-9', type: 'ANIME', externalIds, ...extra });

const tv = (externalIds: NormalizedMediaItem['externalIds']) =>
  chao({ id: 'tmdb-tv-1', type: 'TV', externalIds });

const film = () =>
  chao({
    id: 'anilist-405',
    type: 'ANIME',
    isFilm: true,
    externalIds: { anilist: 405 },
  });

const ova = (totalEpisodes: number) =>
  chao({
    id: 'anilist-256',
    type: 'ANIME',
    isFilm: false,
    totalEpisodes,
    externalIds: { anilist: 256 },
  });

const book = (): NormalizedMediaItem => ({
  id: 'hardcover-61',
  title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
  coverImage: '',
  type: 'BOOK',
  currentProgress: 0,
  progressUnit: 'page',
  lastUpdated: '',
  externalIds: { hardcover: 61 },
});

const newRelease = () =>
  chao({
    id: 'anilist-203275',
    type: 'ANIME',
    externalIds: { anilist: 203275 },
  });

describe('enrichExternalIds', () => {
  beforeEach(reset);

  test('a film or show finds its AniList id by ani.zip, then the film search, then the title', async () => {
    anilistFilmId = 5678;
    const bySearch = await enrich(chao(), ALL);
    expect(bySearch.externalIds.anilist).toBe(5678);
    expect(calls).toContain('anizip:{"tmdbId":1234}');
    expect(calls).toContain('anilist-film:ChaO:2025');

    reset();
    anilistTitleId = 165933;
    const byTitle = await enrich(chao({ title: 'Undetectable Box' }), ALL);
    expect(byTitle.externalIds.anilist).toBe(165933);
    expect(calls).toEqual([
      'anizip:{"tmdbId":1234}',
      'anilist-film:Undetectable Box:2025',
      'anilist-title:Undetectable Box',
    ]);

    reset();
    anizipAnilistId = 42;
    anilistFilmId = 5678;
    const byAniZip = await enrich(chao(), ALL);
    expect(byAniZip.externalIds.anilist).toBe(42);
    expect(calls.some((call) => call.startsWith('anilist-film:'))).toBe(false);

    reset();
    anizipBridge = { anilist: 77, tvdb: 5 };
    const show = await enrich(tv({ tvdb: 5 }), ['anilist']);
    expect(calls).toEqual(['anizip:{"tvdbId":5}']);
    expect(show.externalIds.anilist).toBe(77);

    reset();
    anizipBridge = { anilist: 16498, tvdb: 267440, tmdb: 1429 };
    const tvRecord = await enrich(chao({ externalIds: { trakt: 1, tmdb: 1429 } }), ALL);
    expect(tvRecord.externalIds.anilist).toBeUndefined();
  });

  test('the AniList lookups skip what they cannot match with confidence', async () => {
    anilistFilmId = 5678;
    const notConnected = await enrich(chao(), ['trakt', 'letterboxd']);
    expect(calls.some((call) => call.startsWith('anilist-'))).toBe(false);
    expect(notConnected.externalIds.anilist).toBeUndefined();

    reset();
    anilistFilmId = 5678;
    const yearless = chao();
    delete yearless.year;
    await enrich(yearless, ALL);
    expect(calls.some((call) => call.startsWith('anilist-film:'))).toBe(false);

    reset();
    await enrich(tv({}), ['anilist']);
    await enrich(tv({ tmdb: 3 }), ['anilist']);
    await enrich(chao({ externalIds: { tvdb: 5 } }), ['anilist']);
    expect(calls.filter((call) => call.startsWith('anizip:'))).toEqual([]);
    expect(calls.filter((call) => call.startsWith('anilist-film:'))).toEqual([
      'anilist-film:ChaO:2025',
    ]);

    reset();
    await enrich(chao({ title: '' }), ['anilist']);
    expect(calls).toEqual(['anizip:{"tmdbId":1234}', 'anilist-title:']);
  });

  test('runs no lookup for an item that needs none', async () => {
    const cases: [string, NormalizedMediaItem, ProviderId[]][] = [
      [
        'a Letterboxd TV relationship',
        { ...idlessFilm(), tmdbTvVariant: 228880 },
        [...ALL, 'simkl'],
      ],
      ['a slugged film with Letterboxd alone', slugged(), ['letterboxd']],
      ['an anime with no AniList id', anime({ tvdb: undefined }), ['serializd']],
      ['an anime with a Trakt id', anime({ anilist: 9, trakt: 1 }), ['serializd']],
      ['an anime with a TMDB id', anime({ anilist: 9, tmdb: 1 }), ['serializd']],
      ['an anime with a TVDB id', anime({ anilist: 9, tvdb: 1 }), ['serializd']],
      ['a film already on AniList', chao({ externalIds: { tmdb: 1, anilist: 5 } }), ['anilist']],
      ['a show without AniList or Simkl', tv({ tvdb: 5 }), ['trakt']],
      ['an anime with no AniList id on AniList', anime({ tvdb: 1 }), ['anilist']],
      ['a non-anime film with Trakt', chao({ externalIds: { tmdb: 5 } }), ['trakt']],
    ];
    for (const [label, item, connected] of cases) {
      reset();
      await enrich(item, connected);
      expect({ label, calls }).toEqual({ label, calls: [] });
    }
  });

  test('a book bridges to AniList only when AniList is connected and it lacks the id', async () => {
    readingBridge = { anilistId: 143703, volume: 1 };
    expect(await enrich(book(), ['hardcover', 'anilist'])).toMatchObject({
      externalIds: { hardcover: 61, anilist: 143703 },
      anilistVolume: 1,
    });

    reset();
    readingBridge = { anilistId: 143703, volume: null };
    expect(await enrich(book(), ['anilist'])).toStrictEqual({
      ...book(),
      externalIds: { hardcover: 61, anilist: 143703 },
    });

    reset();
    const notConnected = book();
    expect(await enrich(notConnected, ['hardcover'])).toEqual(notConnected);
    const onAniList = { ...book(), externalIds: { hardcover: 61, anilist: 5 } };
    const offHardcover = { ...book(), externalIds: {} };
    expect(await enrich(onAniList, ['anilist'])).toBe(onAniList);
    expect(await enrich(offHardcover, ['anilist'])).toBe(offHardcover);
    expect(calls).toEqual([]);
  });

  test('an id-less film runs the text search when Trakt or Simkl is connected, and takes only the match ids', async () => {
    await enrich(idlessFilm(), ['simkl', 'letterboxd']);
    expect(calls).toContain('trakt-search');

    reset();
    await enrich(idlessFilm(), ['letterboxd']);
    expect(calls).not.toContain('trakt-search');

    reset();
    traktSearchResult = { externalIds: { trakt: 7, tmdb: 8, imdb: 'tt9' } };
    const full = await enrich(chao({ externalIds: {} }), ['trakt']);
    traktSearchResult = { externalIds: { trakt: 7 } };
    const traktOnly = await enrich(chao({ externalIds: {} }), ['trakt']);
    expect(full.externalIds).toStrictEqual({ trakt: 7, tmdb: 8, imdb: 'tt9' });
    expect(traktOnly.externalIds).toStrictEqual({ trakt: 7 });

    const skips: [string, NormalizedMediaItem][] = [
      ['a Trakt id', chao({ externalIds: { trakt: 1 } })],
      ['a TMDB id', chao({ externalIds: { tmdb: 1 } })],
      ['an IMDb id', chao({ externalIds: { imdb: 'tt1' } })],
      ['no title', chao({ title: '', externalIds: {} })],
      ['a show', tv({})],
    ];
    for (const [label, item] of skips) {
      reset();
      await enrich(item, ['trakt']);
      expect({ label, searched: calls.includes('trakt-search') }).toEqual({
        label,
        searched: false,
      });
    }
  });

  test('a slugged film reads its Letterboxd page before the text search', async () => {
    letterboxdFilm = { externalIds: { letterboxd: 'hokum', tmdb: 4242 } };
    const fromPage = await enrich(slugged({}), ['simkl', 'letterboxd']);
    expect(fromPage.externalIds.tmdb).toBe(4242);
    expect(calls).not.toContain('trakt-search');

    reset();
    letterboxdFilm = {
      externalIds: { letterboxd: 'hokum' },
      tmdbTvVariant: 228880,
    };
    const series = await enrich(slugged({}), ['simkl', 'letterboxd']);
    expect(series.tmdbTvVariant).toBe(228880);
    expect(calls).toEqual(['letterboxd-film']);

    reset();
    await enrich(slugged({}), ['simkl', 'letterboxd']);
    expect(calls.slice(0, 2)).toEqual(['letterboxd-film', 'trakt-search']);

    reset();
    await enrich(slugged(), ['simkl']);
    expect(calls).toContain('letterboxd-film');

    const skips: [string, NormalizedMediaItem][] = [
      ['a Trakt id', slugged({ trakt: 1 })],
      ['a TMDB id', slugged({ tmdb: 1 })],
      ['an IMDb id', slugged({ imdb: 'tt1' })],
      ['no slug', chao({ title: 'Hokum', externalIds: {} })],
      ['a show', { ...slugged(), type: 'TV' as const }],
    ];
    for (const [label, item] of skips) {
      reset();
      await enrich(item, ['simkl']);
      expect({ label, read: calls.includes('letterboxd-film') }).toEqual({
        label,
        read: false,
      });
    }
  });

  test('the anime bridge runs for the providers that need a TV or movie id', async () => {
    const cases: [string, ProviderId[], Partial<NormalizedMediaItem>, boolean][] = [
      ['Trakt', ['trakt'], {}, true],
      ['Serializd', ['serializd'], {}, true],
      ['Simkl', ['simkl'], {}, true],
      ['Simkl with AniList', ['simkl', 'anilist'], {}, true],
      ['Letterboxd for a series', ['letterboxd'], {}, false],
      ['Letterboxd for a film', ['letterboxd'], { isFilm: true }, true],
      ['Letterboxd for a one-episode work', ['letterboxd'], { totalEpisodes: 1 }, true],
      ['AniList for a film', ['anilist'], { isFilm: true }, false],
    ];
    for (const [label, connected, extra, runs] of cases) {
      reset();
      await enrich(anime({ anilist: 9 }, extra), connected);
      expect({ label, runs: calls.some((call) => call.startsWith('anizip:')) }).toEqual({
        label,
        runs,
      });
    }
  });

  test('a series takes its TV ids from ani.zip’s TVDB show, never a movie id', async () => {
    anizipBridge = { tvdb: 384541, tmdb: 326788 };
    tmdbByTvdb = 105248;
    const viaTvdb = await enrich(
      chao({
        id: 'anilist-195539',
        type: 'ANIME',
        isFilm: false,
        externalIds: { anilist: 195539 },
      }),
      ['serializd'],
    );
    expect(viaTvdb.externalIds.tmdb).toBe(105248);

    reset();
    anizipBridge = { tvdb: 7, tmdb: 50, imdb: 'tt2' };
    expect((await enrich(anime({ anilist: 9 }), ['serializd'])).externalIds).toStrictEqual({
      anilist: 9,
      tvdb: 7,
      tmdb: 50,
      imdb: 'tt2',
    });

    reset();
    anizipBridge = { anilist: 9, imdb: 'tt0' };
    expect((await enrich(anime({ anilist: 9 }), ['serializd'])).externalIds).toStrictEqual({
      anilist: 9,
    });

    reset();
    anizipBridge = { anilist: 256, tmdb: 37910, imdb: 'tt0370754' };
    const ovaShow = await enrich(
      chao({
        id: 'anilist-256',
        type: 'ANIME',
        isFilm: false,
        externalIds: { anilist: 256 },
      }),
      ['trakt', 'serializd'],
    );
    expect(ovaShow.externalIds).toEqual({ anilist: 256 });

    reset();
    simklIds = null;
    tmdbAnimeMatch = { tmdbId: 1294972, isFilm: true };
    const series = await enrich(
      chao({
        id: 'anilist-177686',
        type: 'ANIME',
        externalIds: { anilist: 177686 },
      }),
      ['serializd'],
    );
    expect(series.externalIds.tmdb).toBeUndefined();
  });

  test('a series asks Simkl only when ani.zip has neither a TVDB nor a TMDB id', async () => {
    simklIds = { tvdb: 1, tmdb: 2 };
    anizipBridge = { tvdb: 7 };
    const tvdbOnly = await enrich(anime({ anilist: 9 }), ['serializd']);
    anizipBridge = { tmdb: 50 };
    const tmdbOnly = await enrich(anime({ anilist: 9 }), ['serializd']);
    anizipBridge = { tvdb: 7, tmdb: 50 };
    const both = await enrich(anime({ anilist: 9 }), ['serializd']);

    expect(simklLookups).toEqual([]);
    expect(tvdbOnly.externalIds).toStrictEqual({ anilist: 9, tvdb: 7 });
    expect(tmdbOnly.externalIds).toStrictEqual({ anilist: 9 });
    expect(both.externalIds).toStrictEqual({ anilist: 9, tvdb: 7, tmdb: 50 });

    anizipBridge = null;
    simklIds = { tvdb: 471128 };
    const fromSimkl = await enrich(anime({ anilist: 9 }), ['serializd']);
    expect(simklLookups).toEqual([{ anilist: 9 }]);
    expect(fromSimkl.externalIds).toStrictEqual({ anilist: 9, tvdb: 471128 });

    reset();
    simklIds = { simkl: 2953770, anilist: 203275, tvdb: 471128, tmdb: 328010 };
    expect((await enrich(newRelease(), ['serializd'])).externalIds).toMatchObject({
      tvdb: 471128,
      tmdb: 328010,
    });

    reset();
    simklIds = { simkl: 2953770, anilist: 203275, tmdb: 328010 };
    expect((await enrich(newRelease(), ['serializd'])).externalIds.tmdb).toBe(328010);
  });

  test('a film takes ani.zip’s movie id, else a TMDB title match, never its show’s id', async () => {
    anizipBridge = { tmdb: 60, imdb: 'tt1' };
    tmdbAnimeMatch = { tmdbId: 919, isFilm: true };
    tmdbByTvdb = 999;
    expect((await enrich(film(), ['letterboxd'])).externalIds).toStrictEqual({
      anilist: 405,
      tmdb: 60,
      imdb: 'tt1',
    });
    expect(matchCalls).toBe(0);

    reset();
    tmdbAnimeMatch = { tmdbId: 1294972, isFilm: true };
    const unmapped = await enrich(
      chao({
        id: 'anilist-177686',
        type: 'ANIME',
        isFilm: true,
        externalIds: { anilist: 177686 },
      }),
      ['letterboxd'],
    );
    expect(unmapped.externalIds.tmdb).toBe(1294972);

    reset();
    anizipBridge = {
      anilist: 405,
      tvdb: 78960,
      tmdb: 19849,
      imdb: 'tt0283998',
    };
    tmdbAnimeMatch = { tmdbId: 919, isFilm: true };
    expect((await enrich(film(), ['letterboxd'])).externalIds).toEqual({
      anilist: 405,
      tmdb: 919,
    });

    reset();
    anizipBridge = { anilist: 405, tvdb: 78960, tmdb: 19849 };
    expect((await enrich(film(), ['letterboxd'])).externalIds.tmdb).toBeUndefined();
  });

  test('a one-episode work becomes a film only on a movie id', async () => {
    anizipBridge = { anilist: 256, tmdb: 37910, imdb: 'tt0370754' };
    const bridged = await enrich(ova(1), ['letterboxd']);
    expect(bridged.isFilm).toBe(true);
    expect(bridged.externalIds).toEqual({
      anilist: 256,
      tmdb: 37910,
      imdb: 'tt0370754',
    });

    reset();
    anizipBridge = { anilist: 256 };
    tmdbAnimeMatch = { tmdbId: 901, isFilm: true };
    expect(await enrich(ova(1), ['letterboxd'])).toMatchObject({
      isFilm: true,
      externalIds: { tmdb: 901 },
    });

    reset();
    tmdbAnimeMatch = { tmdbId: 901323, isFilm: true };
    const asFilm = await enrich(ova(1), ['letterboxd']);
    tmdbAnimeMatch = { tmdbId: 5, isFilm: false };
    const asShow = await enrich(ova(1), ['letterboxd']);
    expect(asFilm).toMatchObject({
      isFilm: true,
      externalIds: { tmdb: 901323 },
    });
    expect(asShow.isFilm).toBe(false);
    expect(asShow.externalIds.tmdb).toBeUndefined();

    reset();
    const noMatch = await enrich(ova(1), ['letterboxd']);
    expect(noMatch.isFilm).toBe(false);
    expect(noMatch.externalIds).toStrictEqual({ anilist: 256 });

    reset();
    simklIds = { simkl: 2953770, anilist: 203275, tmdb: 328010 };
    const simklOnly = await enrich(
      chao({
        id: 'anilist-203275',
        type: 'ANIME',
        totalEpisodes: 1,
        externalIds: { anilist: 203275 },
      }),
      ['letterboxd'],
    );
    expect(simklOnly.isFilm).toBeUndefined();

    const staysSeries: [string, AniZipIds | null, NormalizedMediaItem['externalIds'] | null][] = [
      ['ani.zip ties to a TVDB show', { tvdb: 7, tmdb: 9 }, null],
      ['ani.zip has only a TVDB id', { tvdb: 7 }, null],
      ['only Simkl has a TMDB id', null, { tmdb: 328010 }],
    ];
    for (const [label, bridge, simkl] of staysSeries) {
      reset();
      anizipBridge = bridge;
      simklIds = simkl;
      tmdbAnimeMatch = { tmdbId: 901, isFilm: true };
      const enriched = await enrich(ova(1), ['letterboxd']);
      expect({ label, isFilm: enriched.isFilm }).toEqual({
        label,
        isFilm: false,
      });
      expect(enriched.externalIds.tmdb).not.toBe(901);
    }
  });

  test('an anime looks up its Trakt id by its best bridge id', async () => {
    const cases: [string, NormalizedMediaItem, () => void, unknown][] = [
      [
        'a series by its TVDB id',
        anime({ anilist: 9 }, { isFilm: false }),
        () => {
          anizipBridge = { tvdb: 7, tmdb: 50 };
        },
        { source: 'tvdb', id: 7, kind: 'show' },
      ],
      [
        'a series with no TVDB id by its TMDB id',
        anime({ anilist: 9 }),
        () => {
          simklIds = { tmdb: 328010 };
        },
        { source: 'tmdb', id: 328010, kind: 'show' },
      ],
      [
        'a series with only an IMDb id by that',
        anime({ anilist: 9, imdb: 'tt5' }),
        () => {},
        { source: 'imdb', id: 'tt5', kind: 'show' },
      ],
      [
        'a film by its TMDB id',
        film(),
        () => {
          anizipBridge = { tmdb: 60 };
        },
        { source: 'tmdb', id: 60, kind: 'movie' },
      ],
      [
        'a one-episode work filed as a film as a movie',
        ova(1),
        () => {
          anizipBridge = { tmdb: 37910 };
        },
        { source: 'tmdb', id: 37910, kind: 'movie' },
      ],
    ];
    for (const [label, item, arrange, lookup] of cases) {
      reset();
      arrange();
      traktLookupResult = { externalIds: { trakt: 70 } };
      const enriched = await enrich(item, ['trakt']);
      expect({ label, lookups: traktLookups }).toEqual({
        label,
        lookups: [lookup],
      });
      expect(enriched.externalIds.trakt).toBe(70);
    }
  });

  test('an anime skips the Trakt id lookup when it cannot or need not look', async () => {
    const cases: [string, NormalizedMediaItem, ProviderId[]][] = [
      ['it has no id to look up by', anime({ anilist: 9 }), ['trakt']],
      ['it already has a Trakt id', anime({ anilist: 9, trakt: 1 }), ['trakt']],
      [
        'a film has only its show’s TVDB id',
        anime({ anilist: 405, tvdb: 1 }, { isFilm: true }),
        ['trakt'],
      ],
      ['Trakt is not connected', anime({ anilist: 9 }), ['serializd']],
      ['a film is not anime', chao({ externalIds: { tmdb: 5 } }), ['trakt']],
    ];
    for (const [label, item, connected] of cases) {
      reset();
      anizipBridge = label === 'Trakt is not connected' ? { tvdb: 7 } : null;
      await enrich(item, connected);
      expect({ label, lookups: traktLookups }).toEqual({ label, lookups: [] });
    }

    reset();
    anizipBridge = { tvdb: 7 };
    traktLookupResult = { externalIds: {} };
    expect((await enrich(anime({ anilist: 9 }), ['trakt'])).externalIds).toStrictEqual({
      anilist: 9,
      tvdb: 7,
    });
  });
});
