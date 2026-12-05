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

describe('enrichExternalIds — anime film AniList fallback', () => {
  beforeEach(() => {
    calls.length = 0;
    anizipAnilistId = null;
    anilistFilmId = null;
    anilistTitleId = null;
  });

  test('adopts the AniList id when ani.zip misses and the search matches', async () => {
    anilistFilmId = 5678;

    const enriched = await enrichExternalIds(client, chao(), ALL);

    expect(enriched.externalIds.anilist).toBe(5678);
    expect(calls).toContain('anizip:{"tmdbId":1234}');
    expect(calls).toContain('anilist-film:ChaO:2025');
  });

  test('ignores an ani.zip record whose TMDB id is a TV id', async () => {
    anizipBridge = { anilist: 16498, tvdb: 267440, tmdb: 1429 };

    const enriched = await enrichExternalIds(
      client,
      chao({ externalIds: { trakt: 1, tmdb: 1429 } }),
      ALL,
    );
    anizipBridge = null;

    expect(enriched.externalIds.anilist).toBeUndefined();
  });

  test('falls back to the title match for an anime AniList files as a series or ONA', async () => {
    anilistTitleId = 165933;

    const enriched = await enrichExternalIds(client, chao({ title: 'Undetectable Box' }), ALL);

    expect(enriched.externalIds.anilist).toBe(165933);
    expect(calls).toEqual([
      'anizip:{"tmdbId":1234}',
      'anilist-film:Undetectable Box:2025',
      'anilist-title:Undetectable Box',
    ]);
  });

  test('never runs the search when AniList is not connected', async () => {
    anilistFilmId = 5678;

    const enriched = await enrichExternalIds(client, chao(), ['trakt', 'letterboxd']);

    expect(calls.some((call) => call.startsWith('anilist-'))).toBe(false);
    expect(enriched.externalIds.anilist).toBeUndefined();
  });

  test('skips the search entirely when ani.zip already resolved the id', async () => {
    anizipAnilistId = 42;
    anilistFilmId = 5678;

    const enriched = await enrichExternalIds(client, chao(), ALL);

    expect(enriched.externalIds.anilist).toBe(42);
    expect(calls.some((call) => call.startsWith('anilist-film:'))).toBe(false);
  });

  test('skips the search for a yearless film — the year gate is the confidence', async () => {
    anilistFilmId = 5678;
    const yearless = chao();
    delete yearless.year;

    await enrichExternalIds(client, yearless, ALL);

    expect(calls.some((call) => call.startsWith('anilist-film:'))).toBe(false);
  });
});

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

describe('enrichExternalIds — Simkl needs the same bridges Trakt does', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  test('a Letterboxd TV relationship never searches for movie write identities', async () => {
    await enrichExternalIds(client, { ...idlessFilm(), tmdbTvVariant: 228880 }, [...ALL, 'simkl']);
    expect(calls).toEqual([]);
  });

  test('a Simkl-only user resolves an id-less film by text search', async () => {
    await enrichExternalIds(client, idlessFilm(), ['simkl', 'letterboxd']);
    expect(calls).toContain('trakt-search');
  });

  test('no movie tracker connected still skips the search', async () => {
    await enrichExternalIds(client, idlessFilm(), ['letterboxd']);
    expect(calls).not.toContain('trakt-search');
  });

  test('a Simkl-only user bridges an AniList anime to tmdb/tvdb/imdb', async () => {
    await enrichExternalIds(
      client,
      chao({ id: 'anilist-9', type: 'ANIME', externalIds: { anilist: 9 } }),
      ['simkl', 'anilist'],
    );
    expect(calls.some((call) => call.startsWith('anizip:'))).toBe(true);
  });

  test('a series anime takes its TMDB id from TVDB over ani.zip’s', async () => {
    anizipBridge = { tvdb: 384541, tmdb: 326788 };
    tmdbByTvdb = 105248;
    const enriched = await enrichExternalIds(
      client,
      chao({
        id: 'anilist-195539',
        type: 'ANIME',
        isFilm: false,
        externalIds: { anilist: 195539 },
      }),
      ['serializd'],
    );
    anizipBridge = null;
    tmdbByTvdb = null;
    expect(enriched.externalIds.tmdb).toBe(105248);
  });
});

const slugOnly = (): NormalizedMediaItem => ({
  ...idlessFilm(),
  externalIds: { letterboxd: 'hokum' },
});

describe('enrichExternalIds — a Letterboxd film asks its own page first', () => {
  beforeEach(() => {
    calls.length = 0;
    letterboxdFilm = null;
  });

  test('takes the page’s TMDB id and skips the text search', async () => {
    letterboxdFilm = { externalIds: { letterboxd: 'hokum', tmdb: 4242 } };
    const enriched = await enrichExternalIds(client, slugOnly(), ['simkl', 'letterboxd']);
    expect(enriched.externalIds.tmdb).toBe(4242);
    expect(calls).not.toContain('trakt-search');
  });

  test('a page that is a TV series keeps the log on Letterboxd', async () => {
    letterboxdFilm = { externalIds: { letterboxd: 'hokum' }, tmdbTvVariant: 228880 };
    const enriched = await enrichExternalIds(client, slugOnly(), ['simkl', 'letterboxd']);
    expect(enriched.tmdbTvVariant).toBe(228880);
    expect(calls).toEqual(['letterboxd-film']);
  });

  test('falls back to the text search when the page read fails', async () => {
    await enrichExternalIds(client, slugOnly(), ['simkl', 'letterboxd']);
    expect(calls.slice(0, 2)).toEqual(['letterboxd-film', 'trakt-search']);
  });
});

describe('enrichExternalIds — a new release ani.zip has not mapped yet', () => {
  beforeEach(() => {
    simklIds = { simkl: 2953770, anilist: 203275, tvdb: 471128, tmdb: 328010 };
  });

  test('an AniList anime takes its TV ids from Simkl', async () => {
    const enriched = await enrichExternalIds(
      client,
      chao({ id: 'anilist-203275', type: 'ANIME', externalIds: { anilist: 203275 } }),
      ['serializd'],
    );
    expect(enriched.externalIds).toMatchObject({ tvdb: 471128, tmdb: 328010 });
  });

  test('a series keeps the TMDB id Simkl links before its TVDB id', async () => {
    simklIds = { simkl: 2953770, anilist: 203275, tmdb: 328010 };
    const enriched = await enrichExternalIds(
      client,
      chao({ id: 'anilist-203275', type: 'ANIME', externalIds: { anilist: 203275 } }),
      ['serializd'],
    );
    expect(enriched.externalIds.tmdb).toBe(328010);
  });

  test('a one-episode work never takes a Simkl TMDB id as a movie id', async () => {
    simklIds = { simkl: 2953770, anilist: 203275, tmdb: 328010 };
    const enriched = await enrichExternalIds(
      client,
      chao({
        id: 'anilist-203275',
        type: 'ANIME',
        totalEpisodes: 1,
        externalIds: { anilist: 203275 },
      }),
      ['letterboxd'],
    );
    expect(enriched.isFilm).toBeUndefined();
  });
});

describe('enrichExternalIds — an anime film no bridge maps', () => {
  beforeEach(() => {
    simklIds = null;
    tmdbAnimeMatch = { tmdbId: 1294972, isFilm: true };
  });

  test('takes the TMDB title match', async () => {
    const enriched = await enrichExternalIds(
      client,
      chao({ id: 'anilist-177686', type: 'ANIME', isFilm: true, externalIds: { anilist: 177686 } }),
      ['letterboxd'],
    );
    expect(enriched.externalIds.tmdb).toBe(1294972);
  });

  test('a series ignores it', async () => {
    const enriched = await enrichExternalIds(
      client,
      chao({ id: 'anilist-177686', type: 'ANIME', externalIds: { anilist: 177686 } }),
      ['serializd'],
    );
    expect(enriched.externalIds.tmdb).toBeUndefined();
  });
});

const film = () =>
  chao({ id: 'anilist-405', type: 'ANIME', isFilm: true, externalIds: { anilist: 405 } });

const ova = (totalEpisodes: number) =>
  chao({
    id: 'anilist-256',
    type: 'ANIME',
    isFilm: false,
    totalEpisodes,
    externalIds: { anilist: 256 },
  });

describe('enrichExternalIds — a bridge id of the other kind', () => {
  beforeEach(() => {
    simklIds = null;
    tmdbAnimeMatch = null;
    tmdbByTvdb = null;
  });

  test('a film tied to a TVDB show takes the title match, not the show’s id', async () => {
    anizipBridge = { anilist: 405, tvdb: 78960, tmdb: 19849, imdb: 'tt0283998' };
    tmdbAnimeMatch = { tmdbId: 919, isFilm: true };
    const enriched = await enrichExternalIds(client, film(), ['letterboxd']);
    anizipBridge = null;
    tmdbAnimeMatch = null;
    expect(enriched.externalIds).toEqual({ anilist: 405, tmdb: 919 });
  });

  test('with no title match it takes no TMDB id', async () => {
    anizipBridge = { anilist: 405, tvdb: 78960, tmdb: 19849 };
    const enriched = await enrichExternalIds(client, film(), ['letterboxd']);
    anizipBridge = null;
    expect(enriched.externalIds.tmdb).toBeUndefined();
  });

  test('an OVA with no TVDB id never uses a movie id as a show id', async () => {
    anizipBridge = { anilist: 256, tmdb: 37910, imdb: 'tt0370754' };
    const enriched = await enrichExternalIds(
      client,
      chao({ id: 'anilist-256', type: 'ANIME', isFilm: false, externalIds: { anilist: 256 } }),
      ['trakt', 'serializd'],
    );
    anizipBridge = null;
    expect(enriched.externalIds).toEqual({ anilist: 256 });
  });

  test('a one-episode OVA bridged to a movie becomes a film', async () => {
    anizipBridge = { anilist: 256, tmdb: 37910, imdb: 'tt0370754' };
    const enriched = await enrichExternalIds(client, ova(1), ['letterboxd']);
    anizipBridge = null;
    expect(enriched.isFilm).toBe(true);
    expect(enriched.externalIds).toEqual({ anilist: 256, tmdb: 37910, imdb: 'tt0370754' });
  });

  test('an unmapped one-episode ONA takes a TMDB movie match, never a show match', async () => {
    tmdbAnimeMatch = { tmdbId: 901323, isFilm: true };
    const asFilm = await enrichExternalIds(client, ova(1), ['letterboxd']);
    tmdbAnimeMatch = { tmdbId: 5, isFilm: false };
    const asShow = await enrichExternalIds(client, ova(1), ['letterboxd']);
    tmdbAnimeMatch = null;
    expect(asFilm).toMatchObject({ isFilm: true, externalIds: { tmdb: 901323 } });
    expect(asShow.isFilm).toBe(false);
    expect(asShow.externalIds.tmdb).toBeUndefined();
  });
});

describe('enrichExternalIds — a Hardcover book bridged to AniList', () => {
  const book: NormalizedMediaItem = {
    id: 'hardcover-61',
    title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
    coverImage: '',
    type: 'BOOK',
    currentProgress: 0,
    progressUnit: 'page',
    lastUpdated: '',
    externalIds: { hardcover: 61 },
  };

  beforeEach(() => {
    calls.length = 0;
    readingBridge = null;
  });

  test('a match adds the AniList id and the volume', async () => {
    readingBridge = { anilistId: 143703, volume: 1 };
    expect(await enrichExternalIds(client, book, ['hardcover', 'anilist'])).toMatchObject({
      externalIds: { hardcover: 61, anilist: 143703 },
      anilistVolume: 1,
    });
  });

  test('never looks without AniList connected', async () => {
    expect(await enrichExternalIds(client, book, ['hardcover'])).toEqual(book);
    expect(calls).toEqual([]);
  });
});

describe('enrichExternalIds — which lookups each item takes', () => {
  beforeEach(() => {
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
  });

  const anime = (externalIds: NormalizedMediaItem['externalIds'], extra = {}) =>
    chao({ id: 'anilist-9', type: 'ANIME', externalIds, ...extra });
  const tv = (externalIds: NormalizedMediaItem['externalIds']) =>
    chao({ id: 'tmdb-tv-1', type: 'TV', externalIds });

  describe('a book', () => {
    const book = chao({ id: 'hardcover-61', type: 'BOOK', externalIds: { hardcover: 61 } });

    test('already on AniList, or not on Hardcover, is left as it is', async () => {
      const onAniList = { ...book, externalIds: { hardcover: 61, anilist: 5 } };
      const offHardcover = { ...book, externalIds: {} };
      expect(await enrichExternalIds(client, onAniList, ['anilist'])).toBe(onAniList);
      expect(await enrichExternalIds(client, offHardcover, ['anilist'])).toBe(offHardcover);
      expect(calls).toEqual([]);
    });

    test('a match with no volume adds only the AniList id', async () => {
      readingBridge = { anilistId: 143703, volume: null };
      expect(await enrichExternalIds(client, book, ['anilist'])).toStrictEqual({
        ...book,
        externalIds: { hardcover: 61, anilist: 143703 },
      });
    });
  });

  describe('a film’s Letterboxd page', () => {
    const slugged = (externalIds: NormalizedMediaItem['externalIds'] = {}) =>
      chao({ title: 'Hokum', externalIds: { letterboxd: 'hokum', ...externalIds } });

    test('is read for a Simkl-only user', async () => {
      await enrichExternalIds(client, slugged(), ['simkl']);
      expect(calls).toContain('letterboxd-film');
    });

    test('is never read with Letterboxd alone connected', async () => {
      await enrichExternalIds(client, slugged(), ['letterboxd']);
      expect(calls).toEqual([]);
    });

    test.each([
      ['a Trakt id', slugged({ trakt: 1 })],
      ['a TMDB id', slugged({ tmdb: 1 })],
      ['an IMDb id', slugged({ imdb: 'tt1' })],
      ['no slug', chao({ title: 'Hokum', externalIds: {} })],
      ['a show', { ...slugged(), type: 'TV' as const }],
    ])('is never read for a film with %s', async (_, item) => {
      await enrichExternalIds(client, item, ['simkl']);
      expect(calls).not.toContain('letterboxd-film');
    });
  });

  describe('the Trakt text search', () => {
    test('takes every id the match has, and only those', async () => {
      traktSearchResult = { externalIds: { trakt: 7, tmdb: 8, imdb: 'tt9' } };
      const full = await enrichExternalIds(client, chao({ externalIds: {} }), ['trakt']);
      traktSearchResult = { externalIds: { trakt: 7 } };
      const traktOnly = await enrichExternalIds(client, chao({ externalIds: {} }), ['trakt']);

      expect(full.externalIds).toStrictEqual({ trakt: 7, tmdb: 8, imdb: 'tt9' });
      expect(traktOnly.externalIds).toStrictEqual({ trakt: 7 });
    });

    test.each([
      ['a Trakt id', chao({ externalIds: { trakt: 1 } })],
      ['a TMDB id', chao({ externalIds: { tmdb: 1 } })],
      ['an IMDb id', chao({ externalIds: { imdb: 'tt1' } })],
      ['no title', chao({ title: '', externalIds: {} })],
      ['a show', tv({})],
    ])('never runs for a film with %s', async (_, item) => {
      await enrichExternalIds(client, item, ['trakt']);
      expect(calls).not.toContain('trakt-search');
    });
  });

  describe('the anime bridge', () => {
    test.each<[string, ProviderId[], Partial<NormalizedMediaItem>, boolean]>([
      ['Trakt', ['trakt'], {}, true],
      ['Serializd', ['serializd'], {}, true],
      ['Simkl', ['simkl'], {}, true],
      ['Letterboxd for a series', ['letterboxd'], {}, false],
      ['Letterboxd for a film', ['letterboxd'], { isFilm: true }, true],
      ['Letterboxd for a one-episode work', ['letterboxd'], { totalEpisodes: 1 }, true],
      ['AniList for a film', ['anilist'], { isFilm: true }, false],
    ])('runs with %s connected: %#', async (_, connected, extra, runs) => {
      await enrichExternalIds(client, anime({ anilist: 9 }, extra), connected);
      expect(calls.some((call) => call.startsWith('anizip:'))).toBe(runs);
    });

    test.each([
      ['no AniList id', { tvdb: undefined }],
      ['a Trakt id', { anilist: 9, trakt: 1 }],
      ['a TMDB id', { anilist: 9, tmdb: 1 }],
      ['a TVDB id', { anilist: 9, tvdb: 1 }],
    ])('never runs for an anime with %s', async (_, externalIds) => {
      await enrichExternalIds(client, anime(externalIds), ['serializd']);
      expect(calls).toEqual([]);
    });

    test('asks Simkl only when ani.zip has neither a TVDB nor a TMDB id', async () => {
      simklIds = { tvdb: 1, tmdb: 2 };
      anizipBridge = { tvdb: 7 };
      const tvdbOnly = await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);
      anizipBridge = { tmdb: 50 };
      const tmdbOnly = await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);
      anizipBridge = { tvdb: 7, tmdb: 50 };
      const both = await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);

      expect(simklLookups).toEqual([]);
      expect(tvdbOnly.externalIds).toStrictEqual({ anilist: 9, tvdb: 7 });
      expect(tmdbOnly.externalIds).toStrictEqual({ anilist: 9 });
      expect(both.externalIds).toStrictEqual({ anilist: 9, tvdb: 7, tmdb: 50 });

      anizipBridge = null;
      simklIds = { tvdb: 471128 };
      const fromSimkl = await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);
      expect(simklLookups).toEqual([{ anilist: 9 }]);
      expect(fromSimkl.externalIds).toStrictEqual({ anilist: 9, tvdb: 471128 });
    });

    test('a series takes its TVDB show’s IMDb id', async () => {
      anizipBridge = { tvdb: 7, tmdb: 50, imdb: 'tt2' };
      const enriched = await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);
      expect(enriched.externalIds).toStrictEqual({ anilist: 9, tvdb: 7, tmdb: 50, imdb: 'tt2' });
    });

    test('a series with no TVDB id takes no other id', async () => {
      anizipBridge = { anilist: 9, imdb: 'tt0' };
      const enriched = await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);
      expect(enriched.externalIds).toStrictEqual({ anilist: 9 });
    });

    test('a film takes ani.zip’s movie id over a title match, and its IMDb id', async () => {
      anizipBridge = { tmdb: 60, imdb: 'tt1' };
      tmdbAnimeMatch = { tmdbId: 919, isFilm: true };
      tmdbByTvdb = 999;
      const enriched = await enrichExternalIds(client, film(), ['letterboxd']);
      expect(enriched.externalIds).toStrictEqual({ anilist: 405, tmdb: 60, imdb: 'tt1' });
      expect(matchCalls).toBe(0);
    });

    test('a one-episode work ani.zip knows without ids takes a TMDB movie match', async () => {
      anizipBridge = { anilist: 256 };
      tmdbAnimeMatch = { tmdbId: 901, isFilm: true };
      const enriched = await enrichExternalIds(client, ova(1), ['letterboxd']);
      expect(enriched).toMatchObject({ isFilm: true, externalIds: { tmdb: 901 } });
    });

    test('a one-episode work with no match at all stays a series', async () => {
      const enriched = await enrichExternalIds(client, ova(1), ['letterboxd']);
      expect(enriched.isFilm).toBe(false);
      expect(enriched.externalIds).toStrictEqual({ anilist: 256 });
    });

    test.each<[string, AniZipIds | null, NormalizedMediaItem['externalIds'] | null]>([
      ['ani.zip ties to a TVDB show', { tvdb: 7, tmdb: 9 }, null],
      ['ani.zip has only a TVDB id', { tvdb: 7 }, null],
      ['only Simkl has a TMDB id', null, { tmdb: 328010 }],
    ])('a one-episode work stays a series when %s', async (_, bridge, simkl) => {
      anizipBridge = bridge;
      simklIds = simkl;
      tmdbAnimeMatch = { tmdbId: 901, isFilm: true };
      const enriched = await enrichExternalIds(client, ova(1), ['letterboxd']);
      expect(enriched.isFilm).toBe(false);
      expect(enriched.externalIds.tmdb).not.toBe(901);
    });
  });

  describe('the Trakt id lookup for an anime', () => {
    test.each<[string, NormalizedMediaItem, () => void, unknown]>([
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
    ])('looks up %s', async (_, item, arrange, lookup) => {
      arrange();
      traktLookupResult = { externalIds: { trakt: 70 } };
      const enriched = await enrichExternalIds(client, item, ['trakt']);
      expect(traktLookups).toEqual([lookup]);
      expect(enriched.externalIds.trakt).toBe(70);
    });

    test.each([
      ['it has no id to look up by', anime({ anilist: 9 })],
      ['it already has a Trakt id', anime({ anilist: 9, trakt: 1 })],
      ['a film has only its show’s TVDB id', film().externalIds && anime({ anilist: 405, tvdb: 1 }, { isFilm: true })],
    ])('never looks up when %s', async (_, item) => {
      await enrichExternalIds(client, item, ['trakt']);
      expect(traktLookups).toEqual([]);
    });

    test('never looks up without Trakt connected, or for a film that is not anime', async () => {
      anizipBridge = { tvdb: 7 };
      await enrichExternalIds(client, anime({ anilist: 9 }), ['serializd']);
      await enrichExternalIds(client, chao({ externalIds: { tmdb: 5 } }), ['trakt']);
      expect(traktLookups).toEqual([]);
    });

    test('a lookup with no Trakt id adds none', async () => {
      anizipBridge = { tvdb: 7 };
      traktLookupResult = { externalIds: {} };
      const enriched = await enrichExternalIds(client, anime({ anilist: 9 }), ['trakt']);
      expect(enriched.externalIds).toStrictEqual({ anilist: 9, tvdb: 7 });
    });
  });

  describe('the AniList lookups for a film or show', () => {
    test('a show asks ani.zip by its TVDB id, and takes a TV record', async () => {
      anizipBridge = { anilist: 77, tvdb: 5 };
      const enriched = await enrichExternalIds(client, tv({ tvdb: 5 }), ['anilist']);
      expect(calls).toEqual(['anizip:{"tvdbId":5}']);
      expect(enriched.externalIds.anilist).toBe(77);
    });

    test('a show with no TVDB id, and a film with no TMDB id, skip ani.zip', async () => {
      await enrichExternalIds(client, tv({}), ['anilist']);
      await enrichExternalIds(client, tv({ tmdb: 3 }), ['anilist']);
      await enrichExternalIds(client, chao({ externalIds: { tvdb: 5 } }), ['anilist']);
      expect(calls.filter((call) => call.startsWith('anizip:'))).toEqual([]);
      expect(calls.filter((call) => call.startsWith('anilist-film:'))).toEqual([
        'anilist-film:ChaO:2025',
      ]);
    });

    test('a film with no title skips the film search', async () => {
      await enrichExternalIds(client, chao({ title: '' }), ['anilist']);
      expect(calls).toEqual(['anizip:{"tmdbId":1234}', 'anilist-title:']);
    });

    test.each<[string, NormalizedMediaItem, ProviderId[]]>([
      ['a film already on AniList', chao({ externalIds: { tmdb: 1, anilist: 5 } }), ['anilist']],
      ['a show without AniList or Simkl', tv({ tvdb: 5 }), ['trakt']],
      ['an anime with no AniList id', anime({ tvdb: 1 }), ['anilist']],
    ])('none run for %s', async (_, item, connected) => {
      await enrichExternalIds(client, item, connected);
      expect(calls).toEqual([]);
    });

    test('a film that is not anime takes no Trakt lookup', async () => {
      await enrichExternalIds(client, chao({ externalIds: { tmdb: 5 } }), ['trakt']);
      expect(calls).toEqual([]);
    });
  });
});
